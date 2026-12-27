import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { telegramTokenPattern } from '../shared/personal-agent-im'
import {
  BACKOFF_JITTER_MS,
  isGroupChat,
  MAX_BACKOFF_MS,
  MIN_BACKOFF_MS,
  POLL_HTTP_TIMEOUT_MS,
  POLL_TIMEOUT_SECONDS,
  sleep,
  splitForTelegram,
  TELEGRAM_API_BASE,
  telegramFetch,
  type TelegramApiResponse,
  type TelegramBotInfo,
  type TelegramUpdate
} from './telegram-runtime-support'

const BOT_USERNAME_PATTERN = /^[A-Za-z0-9_]{3,64}$/
const START_COMMAND_PATTERN = /^\/start(?:@([A-Za-z0-9_]+))?\s+([A-Za-z0-9_-]{1,64})$/
const PAIRING_ECHO_PATTERN = /^\/start(?:@[A-Za-z0-9_]+)?\s+kun_[A-Za-z0-9_-]+$/

export type TelegramPairingStart = {
  botId: string
  botUsername: string
  url: string
  nonce: string
  offset: number
}

export type TelegramPairingPoll =
  | { done: false; offset: number }
  | { done: true; ownerId: string; chatId: string; offset: number }

export type PersonalTelegramInboundMessage = {
  chatId: string
  senderId: string
  messageId: string
  text: string
  updateId: number
}

export type PersonalTelegramChannelConfig = {
  id: string
  botToken: string
  ownerId: string
  initialOffset?: number
}

export type PersonalTelegramTransportOptions = {
  onMessage: (connectionId: string, message: PersonalTelegramInboundMessage) => Promise<void> | void
  onError: (connectionId?: string) => void
  onRecovered?: (connectionId: string) => void
  fetcher?: typeof telegramFetch
}

type ApiResult<T> =
  | { ok: true; result?: T }
  | { ok: false; status?: number; retryAfterMs?: number; fatal: boolean }

export function telegramBotIdFromToken(botToken: string): string {
  const index = botToken.indexOf(':')
  return index > 0 ? botToken.slice(0, index) : ''
}

function matchesNonce(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function combineSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function callTelegramApi<T>(
  botToken: string,
  method: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  fetcher: typeof telegramFetch = telegramFetch
): Promise<ApiResult<T>> {
  try {
    const res = await fetcher(`${TELEGRAM_API_BASE}/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
    const data = (await res.json().catch(() => null)) as TelegramApiResponse<T> | null
    if (!data || !data.ok) {
      const status = data?.error_code ?? res.status
      const retryAfter = data?.parameters?.retry_after
      return {
        ok: false,
        status,
        retryAfterMs: typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter * 1000 : undefined,
        fatal: status === 401 || status === 403 || status === 404 || status === 409
      }
    }
    return { ok: true, result: data.result }
  } catch {
    return { ok: false, fatal: false }
  }
}

export async function startTelegramPairing(
  botToken: string,
  signal?: AbortSignal,
  fetcher: typeof telegramFetch = telegramFetch
): Promise<TelegramPairingStart> {
  const token = botToken.trim()
  if (!telegramTokenPattern.test(token)) throw new Error('Invalid Telegram bot token')
  const me = await callTelegramApi<TelegramBotInfo>(token, 'getMe', {}, combineSignal(15_000, signal), fetcher)
  if (!me.ok || !me.result || !Number.isSafeInteger(me.result.id) || me.result.id <= 0) {
    throw new Error('Telegram bot verification failed')
  }
  const botUsername = typeof me.result.username === 'string' ? me.result.username.trim() : ''
  if (!BOT_USERNAME_PATTERN.test(botUsername)) {
    throw new Error('Telegram bot username is unavailable')
  }
  const updates = await callTelegramApi<TelegramUpdate[]>(
    token,
    'getUpdates',
    { offset: -1, timeout: 0, allowed_updates: ['message'] },
    combineSignal(10_000, signal),
    fetcher
  )
  if (!updates.ok) {
    throw new Error('Telegram polling is unavailable for this bot')
  }
  const list = Array.isArray(updates.result) ? updates.result : []
  const last = list.at(-1)
  const offset = typeof last?.update_id === 'number' && Number.isSafeInteger(last.update_id) && last.update_id >= 0
    ? last.update_id + 1
    : 0
  const nonce = 'kun_' + randomBytes(18).toString('base64url')
  return {
    botId: String(me.result.id),
    botUsername,
    url: `https://t.me/${botUsername}?start=${nonce}`,
    nonce,
    offset
  }
}

export async function pollTelegramPairing(
  input: { botToken: string; botUsername: string; nonce: string; offset: number },
  signal?: AbortSignal,
  fetcher: typeof telegramFetch = telegramFetch
): Promise<TelegramPairingPoll> {
  const res = await callTelegramApi<TelegramUpdate[]>(
    input.botToken,
    'getUpdates',
    { ...(input.offset > 0 ? { offset: input.offset } : {}), timeout: 0, allowed_updates: ['message'] },
    combineSignal(10_000, signal),
    fetcher
  )
  if (!res.ok) throw new Error('Telegram pairing poll failed')
  let nextOffset = input.offset
  const updates = Array.isArray(res.result) ? res.result : []
  for (const update of updates) {
    if (typeof update.update_id === 'number' && Number.isSafeInteger(update.update_id) && update.update_id >= 0) {
      nextOffset = Math.max(nextOffset, update.update_id + 1)
    }
    const msg = update.message
    if (!msg?.chat || msg.chat.type !== 'private' || isGroupChat(msg.chat)) continue
    if (!Number.isSafeInteger(msg.chat.id) || msg.chat.id <= 0) continue
    if (!msg.from || msg.from.is_bot || !Number.isSafeInteger(msg.from.id) || msg.from.id !== msg.chat.id) continue
    const match = START_COMMAND_PATTERN.exec((msg.text ?? '').trim())
    if (!match) continue
    const mention = match[1]
    if (mention && mention.toLowerCase() !== input.botUsername.toLowerCase()) continue
    if (!matchesNonce(match[2], input.nonce)) continue
    return {
      done: true,
      ownerId: String(msg.from.id),
      chatId: String(msg.chat.id),
      offset: typeof update.update_id === 'number' && Number.isSafeInteger(update.update_id) && update.update_id >= 0
        ? update.update_id + 1
        : nextOffset
    }
  }
  return { done: false, offset: nextOffset }
}

type ActiveChannel = {
  id: string
  key: string
  token: string
  ownerId: string
  offset: number
  abort: AbortController
  task: Promise<void>
  inbound: Set<Promise<void>>
  consecutiveErrors: number
}

/** Dedicated owner-only Telegram transport for private Agent connections; never logs tokens or payloads. */
export class PersonalTelegramTransport {
  private readonly channels = new Map<string, ActiveChannel>()
  private readonly fetcher: typeof telegramFetch
  private stopped = false
  private syncQueue: Promise<void> = Promise.resolve()

  constructor(private readonly options: PersonalTelegramTransportOptions) {
    this.fetcher = options.fetcher ?? telegramFetch
  }

  sync(configs: readonly PersonalTelegramChannelConfig[]): Promise<void> {
    const next = this.syncQueue.catch(() => undefined).then(() => this.reconcile(configs))
    this.syncQueue = next
    return next
  }

  private async reconcile(configs: readonly PersonalTelegramChannelConfig[]): Promise<void> {
    if (this.stopped) return
    const desired = new Map<string, { config: PersonalTelegramChannelConfig; key: string }>()
    for (const config of configs) {
      const token = config.botToken.trim()
      if (!token || !config.ownerId.trim()) continue
      const key = createHash('sha256').update(token).update('\0').update(config.ownerId).digest('hex')
      desired.set(config.id, { config: { ...config, botToken: token }, key })
    }

    const toStop: ActiveChannel[] = []
    for (const [id, active] of this.channels) {
      const target = desired.get(id)
      if (!target || target.key !== active.key) {
        this.channels.delete(id)
        toStop.push(active)
      }
    }
    await Promise.allSettled(toStop.map((channel) => this.stopChannel(channel)))
    if (this.stopped) return

    for (const [id, { config, key }] of desired) {
      if (this.channels.has(id)) continue
      const abort = new AbortController()
      const active: ActiveChannel = {
        id,
        key,
        token: config.botToken,
        ownerId: config.ownerId,
        offset: Math.max(0, config.initialOffset ?? 0),
        abort,
        task: Promise.resolve(),
        inbound: new Set(),
        consecutiveErrors: 0
      }
      active.task = this.pollLoop(active)
      this.channels.set(id, active)
    }
  }

  private async stopChannel(channel: ActiveChannel): Promise<void> {
    channel.abort.abort()
    await Promise.allSettled([channel.task])
    while (channel.inbound.size > 0) {
      await Promise.allSettled([...channel.inbound])
    }
  }

  private async pollLoop(channel: ActiveChannel): Promise<void> {
    while (!this.stopped && !channel.abort.signal.aborted) {
      const res = await callTelegramApi<TelegramUpdate[]>(
        channel.token,
        'getUpdates',
        {
          ...(channel.offset > 0 ? { offset: channel.offset } : {}),
          timeout: POLL_TIMEOUT_SECONDS,
          allowed_updates: ['message']
        },
        combineSignal(POLL_HTTP_TIMEOUT_MS, channel.abort.signal),
        this.fetcher
      )
      if (this.stopped || channel.abort.signal.aborted) break
      if (!res.ok) {
        channel.consecutiveErrors += 1
        this.options.onError(channel.id)
        const exponent = Math.min(channel.consecutiveErrors, 6)
        const base = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** exponent)
        const wait = res.retryAfterMs
          ? Math.min(MAX_BACKOFF_MS, res.retryAfterMs)
          : Math.max(MIN_BACKOFF_MS, base - Math.floor(Math.random() * BACKOFF_JITTER_MS))
        await sleep(wait, channel.abort.signal)
        continue
      }
      if (channel.consecutiveErrors > 0) {
        channel.consecutiveErrors = 0
        this.options.onRecovered?.(channel.id)
      }
      const updates = Array.isArray(res.result) ? res.result : []
      for (const update of updates) {
        if (this.stopped || channel.abort.signal.aborted) break
        if (typeof update.update_id === 'number' && Number.isSafeInteger(update.update_id) && update.update_id >= 0) {
          channel.offset = Math.max(channel.offset, update.update_id + 1)
        }
        this.dispatch(channel, update)
      }
    }
  }

  private dispatch(channel: ActiveChannel, update: TelegramUpdate): void {
    const msg = update.message
    if (!msg?.chat || msg.chat.type !== 'private' || isGroupChat(msg.chat)) return
    if (!Number.isSafeInteger(msg.chat.id) || msg.chat.id <= 0) return
    if (!msg.from || msg.from.is_bot || !Number.isSafeInteger(msg.from.id) || msg.from.id !== msg.chat.id) return
    if (String(msg.from.id) !== channel.ownerId) return
    if (!Number.isSafeInteger(msg.message_id) || msg.message_id < 0) return
    const text = (msg.text ?? msg.caption ?? '').trim()
    if (!text || PAIRING_ECHO_PATTERN.test(text)) return
    const task = Promise.resolve(this.options.onMessage(channel.id, {
      chatId: String(msg.chat.id),
      senderId: String(msg.from.id),
      messageId: String(msg.message_id),
      text,
      updateId: update.update_id
    })).catch(() => {
      this.options.onError(channel.id)
    })
    channel.inbound.add(task)
    void task.finally(() => channel.inbound.delete(task))
  }

  async sendText(connectionId: string, chatId: string, text: string): Promise<{ ok: true } | { ok: false }> {
    const channel = this.channels.get(connectionId)
    if (!channel || this.stopped || channel.abort.signal.aborted) return { ok: false }
    const trimmed = text.trim()
    if (!trimmed) return { ok: true }
    for (const chunk of splitForTelegram(trimmed)) {
      const res = await callTelegramApi<{ message_id: number }>(
        channel.token,
        'sendMessage',
        { chat_id: chatId, text: chunk, disable_web_page_preview: true },
        combineSignal(15_000, channel.abort.signal),
        this.fetcher
      )
      if (!res.ok) return { ok: false }
    }
    return { ok: true }
  }

  async stop(): Promise<void> {
    this.stopped = true
    const active = [...this.channels.values()]
    this.channels.clear()
    await Promise.allSettled(active.map((channel) => this.stopChannel(channel)))
    await this.syncQueue.catch(() => undefined)
    const late = [...this.channels.values()]
    this.channels.clear()
    await Promise.allSettled(late.map((channel) => this.stopChannel(channel)))
  }
}
