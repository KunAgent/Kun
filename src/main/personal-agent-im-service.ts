import { controlIm, routeIm } from './personal-im-commands'
import { randomUUID } from 'node:crypto'
import type { NormalizedMessage } from '@larksuiteoapi/node-sdk'
import {
  directImCard,
  telegramTokenPattern,
  type PersonalAgentImProvider,
  type PersonalAgentImRequest,
  type PersonalAgentImResult
} from '../shared/personal-agent-im'
import type { AppSettingsV1, ClawImChannelV1 } from '../shared/app-settings'
import type { ClawRuntimeDeps } from './claw-runtime-types'
import type { PersonalImConnection, PersonalImStore } from './personal-agent-im-store'
import { FeishuTransportAdapter } from './feishu-transport-adapter'
import { startFeishuInstallQrcode, pollFeishuInstall } from './claw-platform-install'
import { dropWeixinInbound, setPrivateAgentWeixinHandler } from './personal-agent-weixin-boundary'
import { startWeixinLogin, waitForWeixinLogin, startAccountMonitor, stopWeixinChannels,
  textFromItemList } from './weixin-bridge-channel'
import { activeLogins, type WeixinMessage } from './weixin-bridge-state'
import {
  PersonalTelegramTransport,
  pollTelegramPairing,
  startTelegramPairing,
  telegramBotIdFromToken,
  type PersonalTelegramInboundMessage
} from './personal-agent-im-telegram'

type Attempt = { id: string; roomId: string; cardId: string; agentId: string; provider: PersonalAgentImProvider;
  deviceCode: string; expiresAt: number; cancelled: boolean; abort: AbortController; connectionId?: string;
  polling?: Promise<PersonalAgentImResult>; botToken?: string; botId?: string; botUsername?: string;
  pairingNonce?: string; telegramOffset?: number }
type Delivery = { messages: Array<{ id: string; text: string; hasAttachments: boolean; seq: number; phase?: 'start' | 'progress' | 'final'; reminder?: boolean }>;
  cursor: number; hasMore: boolean; attention: string[]; projectNotice?: { id: string; text: string } }
export type PersonalImServiceDeps = Pick<ClawRuntimeDeps, 'store' | 'runtimeRequest' | 'sendWeixinBridgeMessage'> & {
  workflow?: import('./workflow-runtime').WorkflowRuntime
  secureStore: PersonalImStore
  logError: ClawRuntimeDeps['logError']
  feishu?: Pick<FeishuTransportAdapter, 'sync' | 'stop' | 'sendText' | 'has'>
  telegram?: Pick<PersonalTelegramTransport, 'sync' | 'stop' | 'sendText'>
  startFeishu?: typeof startFeishuInstallQrcode
  pollFeishu?: typeof pollFeishuInstall
  startWeixin?: typeof startWeixinLogin
  pollWeixin?: typeof waitForWeixinLogin
  startWeixinMonitor?: typeof startAccountMonitor
  startTelegram?: typeof startTelegramPairing
  pollTelegram?: typeof pollTelegramPairing
}

/** Desktop-owned transports for a user's existing private Agent, separate from legacy Connect phone channels. */
export class PersonalAgentImService {
  private readonly attempts = new Map<string, Attempt>()
  private connections: PersonalImConnection[] = []
  private readonly transport: NonNullable<PersonalImServiceDeps['feishu']>
  private readonly telegram: Pick<PersonalTelegramTransport, 'sync' | 'stop' | 'sendText'>
  private ready?: Promise<void>
  private writes: Promise<unknown> = Promise.resolve()
  private readonly jobs = new Map<string, Promise<void>>()
  private readonly stopping = new AbortController()
  private timer?: ReturnType<typeof setTimeout>
  private settings?: AppSettingsV1
  private globalError = ''
  private readonly retry = new Map<string, { count: number; after: number }>()
  private transportReady = false
  private telegramReady = false

  constructor(private readonly deps: PersonalImServiceDeps) {
    this.transport = deps.feishu ?? new FeishuTransportAdapter({
      allowedFileDirs: () => [], suppressSdkLogs: true,
      // Never forward provider bodies/SDK error payloads to logs: they may include credentials.
      logError: (_category, message) => {
        if (message === 'Feishu channel reconnected') this.globalError = ''
        else this.reportError()
      },
      onMessage: (id, message) => { void this.feishuInbound(id, message).catch(() => this.reportError(this.connections.find(c => c.id === id))) }
    })
    this.telegram = deps.telegram ?? new PersonalTelegramTransport({
      onError: (id) => this.reportError(id ? this.connections.find(c => c.id === id) : undefined),
      onRecovered: (id) => {
        const connection = this.connections.find(c => c.id === id)
        if (connection) delete connection.errorAt
      },
      onMessage: (id, message) => this.telegramInbound(id, message)
    })
  }
  private reportError(connection?: PersonalImConnection): void {
    if (connection) {
      connection.errorAt = Date.now()
      const count = Math.min(5, (this.retry.get(connection.id)?.count ?? 0) + 1)
      this.retry.set(connection.id, { count, after: Date.now() + 1000 * 2 ** count })
      return
    }
    const alreadyReported = Boolean(this.globalError)
    this.globalError = 'The IM connection needs attention. Check connectivity or reconnect from Kun.'
    if (!alreadyReported) this.deps.logError('personal-agent-im', 'IM operation did not complete; credentials and message content omitted')
  }
  private async initialize(): Promise<void> {
    this.ready ??= this.deps.secureStore.load().then(async (connections) => {
      this.connections = connections
      // Header retries mint a new card. Interrupted scans must neither reserve
      // the account forever nor silently finish authorizing it on restart.
      const interrupted = connections.filter(c => c.pendingPairing && directImCard.test(c.cardId))
      if (interrupted.length) {
        for (const connection of interrupted) this.disable(connection)
        await this.persist()
        for (const connection of interrupted) {
          await this.api(this.connectionPath(connection) + '/disconnect', {}).catch(() => undefined)
        }
      }
    })
      .catch((error) => { this.ready = undefined; throw error })
    return this.ready
  }
  private async api<T>(path: string, body?: unknown): Promise<T> {
    if (this.stopping.signal.aborted) throw new Error('IM service is stopping')
    const result = await this.deps.runtimeRequest(await this.deps.store.load(), path,
      { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: this.stopping.signal })
    if (!result.ok) throw new Error('The Agent conversation changed or the local runtime is unavailable')
    return JSON.parse(result.body) as T
  }
  private cardPath(roomId: string, cardId: string): string {
    return `/v1/rooms/${encodeURIComponent(roomId)}/im-cards/${encodeURIComponent(cardId)}`
  }
  private connectionPath(connection: PersonalImConnection): string {
    return `/v1/rooms/${encodeURIComponent(connection.roomId)}/im-connections/${encodeURIComponent(connection.id)}`
  }
  private persist(): Promise<void> {
    const save = this.writes.catch(() => undefined).then(() => this.deps.secureStore.save(structuredClone(this.connections)))
    this.writes = save
    return save
  }
  async sync(settings: AppSettingsV1): Promise<void> {
    if (this.stopping.signal.aborted) return
    this.settings = settings
    await this.initialize()
    if (this.stopping.signal.aborted) return
    setPrivateAgentWeixinHandler((message, accountId) => this.weixinInbound(message, accountId))
    const channels: ClawImChannelV1[] = this.connections.filter((item) => item.enabled && item.provider === 'feishu')
      .map((item) => ({ id: item.id, provider: 'feishu', label: 'Personal Agent', enabled: true,
        model: '', threadId: '', workspaceRoot: '', conversations: [],
        agentProfile: { name: '', identity: '', description: '', personality: '', userContext: '', replyRules: '' },
        platformCredential: { kind: 'feishu', appId: item.appId!, appSecret: item.appSecret!, domain: item.domain!, createdAt: '' },
        createdAt: '', updatedAt: '' }))
    this.transportReady = false
    await this.transport.sync({ ...settings, claw: { ...settings.claw, enabled: true, channels } })
    this.transportReady = true
    if (this.stopping.signal.aborted) return
    const telegramChannels = this.connections
      .filter((item) => item.enabled && item.provider === 'telegram' && item.botToken)
      .map((item) => ({ id: item.id, botToken: item.botToken!, ownerId: item.ownerId, initialOffset: item.telegramOffset }))
    this.telegramReady = false
    await this.telegram.sync(telegramChannels)
    this.telegramReady = true
    if (this.stopping.signal.aborted) return
    for (const connection of this.connections.filter((item) => item.enabled && item.provider === 'weixin')) {
      await (this.deps.startWeixinMonitor ?? startAccountMonitor)(connection.accountId!)
    }
    this.wakeDeliveries()
  }
  private async hasTelegramBotConflict(botId: string, ignoreAttemptId?: string): Promise<'duplicate' | 'attempt' | null> {
    const legacy = (await this.deps.store.load()).claw.channels.some((item) => item.enabled &&
      item.provider === 'telegram' && item.platformCredential?.kind === 'telegram' &&
      telegramBotIdFromToken(item.platformCredential.botToken.trim()) === botId)
    if (legacy) return 'duplicate'
    const duplicate = this.connections.some((item) => (item.enabled || item.pendingPairing) && item.provider === 'telegram' &&
      (item.botId === botId || (item.botToken ? telegramBotIdFromToken(item.botToken) === botId : false)))
    if (duplicate) return 'duplicate'
    const activeAttempt = [...this.attempts.values()].some((entry) =>
      entry.id !== ignoreAttemptId && !entry.cancelled && entry.provider === 'telegram' && entry.botId === botId)
    return activeAttempt ? 'attempt' : null
  }
  private commandHost(connection: PersonalImConnection) {
    return { connections: this.connections, save: () => this.persist(), runtime: this.deps.workflow,
      settings: () => this.deps.store.load(),
      active: () => connection.enabled && this.connections.includes(connection) && !this.stopping.signal.aborted,
      api: <T>(suffix: string, data?: unknown) => this.api<T>(this.connectionPath(connection) + suffix, data),
      send: (text: string, current?: () => boolean) => this.send(connection, connection.delivery!.chatId, text, current) }
  }
  async handle(input: PersonalAgentImRequest): Promise<PersonalAgentImResult> {
    try {
      for (const entry of this.attempts.values()) {
        if (entry.cancelled || Date.now() >= entry.expiresAt) this.cancelAttempt(entry.id, entry.roomId, entry.cardId)
      }
      await this.initialize()
      if (this.stopping.signal.aborted) throw new Error('Keep Kun open to use IM')
      if (input.action === 'targets') return { status: 'targets', targets: this.connections.filter(c => c.enabled)
        .map(({ id, roomId, cardId, provider }) => ({ connectionId: id, roomId, cardId, provider })) }
      const connection = this.connections.find((item) => item.roomId === input.roomId && item.cardId === input.cardId)
      if (input.action === 'citation' || input.action === 'options' || input.action === 'configure' || input.action === 'simulate') {
        if (!connection) throw new Error('Disconnected')
        return await controlIm(connection, input, this.commandHost(connection))
      }
      if (input.action === 'progress') {
        if (!connection?.enabled || connection.id !== input.connectionId || typeof input.progress !== 'boolean') throw new Error('Disconnected')
        connection.progress = input.progress
        await this.persist()
      }
      if (input.action === 'status' || input.action === 'progress') {
        if (connection?.enabled) return { status: 'connected', connectionId: connection.id, progress: connection.progress !== false,
          receivedAt: connection.receivedAt, sentAt: connection.sentAt, errorAt: connection.errorAt,
          uncertain: connection.delivery?.uncertainIds.length, globalWarning: Boolean(this.globalError) }
        return { status: connection && !connection.pendingPairing ? 'disconnected' : 'requested' }
      }
      if (input.action === 'disconnect') {
        for (const attempt of this.attempts.values()) {
          if (attempt.roomId === input.roomId && attempt.cardId === input.cardId) this.cancelAttempt(attempt.id, input.roomId, input.cardId)
        }
        if (!connection) return { status: 'disconnected' }
        // Close admission before awaiting any network operation.
        this.disable(connection)
        try {
          await this.persist()
          await this.api(this.connectionPath(connection) + '/disconnect', {})
        } finally {
          await this.stopDisconnectedTransport(connection)
        }
        return { status: 'disconnected' }
      }
      if (input.action === 'cancel') {
        const attempt = input.attemptId ? this.attempts.get(input.attemptId) : undefined
        this.cancelAttempt(input.attemptId, input.roomId, input.cardId)
        if (attempt?.roomId === input.roomId && attempt.cardId === input.cardId) await this.abortPairedAttempt(attempt)
        return { status: 'cancelled' }
      }
      if (input.action === 'poll') {
        const attempt = input.attemptId ? this.attempts.get(input.attemptId) : undefined
        if (!attempt || attempt.roomId !== input.roomId || attempt.cardId !== input.cardId || attempt.cancelled || Date.now() >= attempt.expiresAt) {
          throw new Error('This QR code expired or was cancelled. Start again.')
        }
        attempt.polling ??= this.poll(attempt).catch(async (error) => {
          this.cancelAttempt(attempt.id, attempt.roomId, attempt.cardId)
          if (directImCard.test(attempt.cardId)) await this.abortPairedAttempt(attempt)
          throw error
        }).finally(() => { attempt.polling = undefined })
        return await attempt.polling
      }
      if (connection?.enabled) return { status: 'connected', connectionId: connection.id }
      await this.deps.secureStore.assertAvailable()
      if (connection?.pendingPairing) {
        await this.api(this.cardPath(connection.roomId, connection.cardId) + '/complete', { connectionId: connection.id, ownerId: connection.ownerId })
        if (!connection.pendingPairing || this.stopping.signal.aborted) {
          if (!connection.enabled && !this.stopping.signal.aborted) await this.api(this.connectionPath(connection) + '/disconnect', {})
          return { status: 'cancelled' }
        }
        connection.enabled = true; connection.pendingPairing = false
        try { await this.persist() } catch (error) { connection.enabled = false; connection.pendingPairing = true; throw error }
        await this.sync(this.settings ?? await this.deps.store.load())
        return { status: 'connected', connectionId: connection.id }
      }
      if (input.action === 'startTelegram') {
        if (directImCard.exec(input.cardId)?.[1] !== 'telegram' || !telegramTokenPattern.test(input.botToken.trim())) {
          throw new Error('Invalid Telegram pairing request')
        }
      } else if (directImCard.exec(input.cardId)?.[1] === 'telegram') {
        throw new Error('Telegram requires a bot token')
      }
      const card = await this.api<{ agentId: string; provider: Attempt['provider']; status: string }>(this.cardPath(input.roomId, input.cardId))
      if (card.status !== 'requested') throw new Error('Ask your Agent for a new connection card')
      if (input.action === 'startTelegram' ? card.provider !== 'telegram' : card.provider === 'telegram') {
        throw new Error('Provider does not match the connection request')
      }
      // Only a trusted desktop IPC click reaches this method. The model cannot initiate registration.
      for (const old of this.attempts.values()) {
        if (old.roomId === input.roomId && old.cardId === input.cardId) this.cancelAttempt(old.id, old.roomId, old.cardId)
      }
      if (this.attempts.size >= 8) throw new Error('Close the other connection attempts and try again')
      const attempt: Attempt = { id: randomUUID(), roomId: input.roomId, cardId: input.cardId, agentId: card.agentId,
        provider: card.provider, deviceCode: '', expiresAt: Date.now() + 300_000, cancelled: false, abort: new AbortController() }
      this.attempts.set(attempt.id, attempt)
      let url: string, interval = 3
      if (card.provider === 'feishu') {
        const qr = await (this.deps.startFeishu ?? startFeishuInstallQrcode)(input.action === 'start' && input.isLark === true)
        if (!qr.ok) throw new Error('Official Feishu registration is unavailable. Try again later.')
        attempt.deviceCode = qr.deviceCode
        attempt.expiresAt = Date.now() + Math.min(qr.expireIn, 300) * 1000
        url = qr.url; interval = qr.interval
      } else if (card.provider === 'telegram') {
        if (input.action !== 'startTelegram') throw new Error('Telegram requires a bot token')
        const botToken = input.botToken.trim()
        const candidateBotId = telegramBotIdFromToken(botToken)
        const preConflict = await this.hasTelegramBotConflict(candidateBotId, attempt.id)
        if (preConflict === 'duplicate') throw new Error('This account is already connected. Disconnect its existing channel before pairing this Agent.')
        if (preConflict === 'attempt') throw new Error('Close the other connection attempts and try again')
        attempt.botId = candidateBotId
        const started = await (this.deps.startTelegram ?? startTelegramPairing)(
          botToken,
          AbortSignal.any([this.stopping.signal, attempt.abort.signal])
        )
        const conflict = await this.hasTelegramBotConflict(started.botId, attempt.id)
        if (conflict === 'duplicate') throw new Error('This account is already connected. Disconnect its existing channel before pairing this Agent.')
        if (conflict === 'attempt') throw new Error('Close the other connection attempts and try again')
        attempt.botToken = botToken
        attempt.botId = started.botId
        attempt.botUsername = started.botUsername
        attempt.pairingNonce = started.nonce
        attempt.telegramOffset = started.offset
        attempt.deviceCode = started.nonce
        url = started.url; interval = 3
      } else {
        const qr = await (this.deps.startWeixin ?? startWeixinLogin)({ force: true, protectCredentials: true })
        attempt.deviceCode = String(qr.sessionKey ?? '')
        url = String(qr.qrUrl ?? '')
      }
      if (!url || !attempt.deviceCode || attempt.cancelled || this.stopping.signal.aborted) throw new Error('Connection attempt was cancelled')
      return { status: 'qr', attemptId: attempt.id, url, expiresAt: attempt.expiresAt, interval }
    } catch (error) {
      for (const entry of this.attempts.values()) {
        if (entry.roomId === input.roomId && entry.cardId === input.cardId) this.cancelAttempt(entry.id, entry.roomId, entry.cardId)
      }
      // Deliberately keep SDK/provider errors out of the renderer and conversation history.
      const safe = error instanceof Error && /^(Unlock |This QR |This account |Ask your |Close the |Keep Kun |Official |Connection attempt)/.test(error.message)
        ? error.message : 'Could not connect securely. Check the official app and try again.'
      return { status: 'error', message: safe }
    }
  }
  private cancelAttempt(id: string | undefined, roomId: string, cardId: string): void {
    const attempt = id ? this.attempts.get(id) : undefined
    if (!attempt || attempt.roomId !== roomId || attempt.cardId !== cardId) return
    attempt.cancelled = true
    attempt.abort.abort()
    const connection = this.connections.find((item) => item.id === attempt.connectionId)
    if (connection) connection.enabled = false
    if (attempt.provider === 'weixin') activeLogins.delete(attempt.deviceCode)
    this.attempts.delete(attempt.id)
  }
  private disable(connection: PersonalImConnection): void {
    connection.enabled = false
    connection.pendingPairing = false
    delete connection.botToken
    delete connection.appSecret
  }
  private async stopDisconnectedTransport(connection: PersonalImConnection): Promise<void> {
    if (connection.provider === 'weixin') await stopWeixinChannels({ accountId: connection.accountId })
    if (this.settings) await this.sync(this.settings)
  }
  private async abortPairedAttempt(attempt: Attempt): Promise<void> {
    const connection = this.connections.find((item) => item.id === attempt.connectionId)
    if (!connection) return
    this.disable(connection)
    try {
      await this.persist()
    } finally {
      if (!this.stopping.signal.aborted) {
        // The runtime may not have committed yet; local admission remains closed in either case.
        await this.api(this.connectionPath(connection) + '/disconnect', {}).catch(() => undefined)
        await this.stopDisconnectedTransport(connection)
      }
    }
  }
  private async poll(attempt: Attempt): Promise<PersonalAgentImResult> {
    let connection: PersonalImConnection
    if (attempt.provider === 'feishu') {
      const result = await (this.deps.pollFeishu ?? pollFeishuInstall)(attempt.deviceCode)
      if (!result.done) {
        if (result.error) throw new Error('Official Feishu authorization did not complete. Start again.')
        return { status: 'pending' }
      }
      if (result.kind !== 'feishu' || !result.ownerId) throw new Error('Provider did not verify the scanning account')
      connection = { id: randomUUID(), roomId: attempt.roomId, cardId: attempt.cardId, agentId: attempt.agentId,
        provider: 'feishu', ownerId: result.ownerId, appId: result.appId, appSecret: result.appSecret,
        domain: result.domain, enabled: false, pendingPairing: true }
    } else if (attempt.provider === 'telegram') {
      const result = await (this.deps.pollTelegram ?? pollTelegramPairing)(
        {
          botToken: attempt.botToken!,
          botUsername: attempt.botUsername!,
          nonce: attempt.pairingNonce!,
          offset: attempt.telegramOffset ?? 0
        },
        AbortSignal.any([this.stopping.signal, attempt.abort.signal])
      )
      attempt.telegramOffset = result.offset
      if (!result.done) return { status: 'pending' }
      if (!result.ownerId || !result.chatId) throw new Error('Provider did not verify the scanning account')
      connection = { id: randomUUID(), roomId: attempt.roomId, cardId: attempt.cardId, agentId: attempt.agentId,
        provider: 'telegram', ownerId: result.ownerId, botToken: attempt.botToken!, botId: attempt.botId!,
        botUsername: attempt.botUsername!, telegramOffset: result.offset, enabled: false, pendingPairing: true }
    } else {
      const result = await (this.deps.pollWeixin ?? waitForWeixinLogin)({ accountId: attempt.deviceCode, timeoutMs: 35_000 })
      if (result.pending === true) return { status: 'pending' }
      if (result.connected !== true || !result.userId || !result.accountId) throw new Error('Official WeChat authorization did not verify the owner. Start again.')
      connection = { id: randomUUID(), roomId: attempt.roomId, cardId: attempt.cardId, agentId: attempt.agentId,
        provider: 'weixin', ownerId: String(result.userId), accountId: String(result.accountId), enabled: false, pendingPairing: true }
    }
    if (attempt.cancelled || Date.now() >= attempt.expiresAt || this.stopping.signal.aborted) return { status: 'cancelled' }
    const legacy = (await this.deps.store.load()).claw.channels.some((item) => item.enabled &&
      (connection.provider === 'feishu' ? item.platformCredential?.kind === 'feishu' && item.platformCredential.appId === connection.appId
        : connection.provider === 'telegram' ? item.provider === 'telegram' && item.platformCredential?.kind === 'telegram' &&
          telegramBotIdFromToken(item.platformCredential.botToken.trim()) === connection.botId
        : item.platformCredential?.kind === 'weixin' && item.platformCredential.accountId === connection.accountId))
    if (attempt.cancelled || Date.now() >= attempt.expiresAt || this.stopping.signal.aborted) return { status: 'cancelled' }
    const duplicate = this.connections.some(item => (item.enabled || item.pendingPairing) && item.provider === connection.provider &&
      (connection.provider === 'feishu' ? item.appId === connection.appId
        : connection.provider === 'telegram' ? item.botId === connection.botId || (item.botToken ? telegramBotIdFromToken(item.botToken) === connection.botId : false)
        : item.accountId === connection.accountId))
    if (duplicate || legacy) throw new Error('This account is already connected. Disconnect its existing channel before pairing this Agent.')
    // First persist secrets securely, then bind the verified account, and only then enable transport.
    attempt.connectionId = connection.id
    this.connections.push(connection)
    await this.persist()
    if (attempt.cancelled || this.stopping.signal.aborted) return { status: 'cancelled' }
    await this.api(this.cardPath(attempt.roomId, attempt.cardId) + '/complete', {
      connectionId: connection.id, ownerId: connection.ownerId,
      ...(directImCard.test(attempt.cardId) ? { agentId: attempt.agentId } : {})
    })
    if (attempt.cancelled || this.stopping.signal.aborted || !connection.pendingPairing) {
      await this.abortPairedAttempt(attempt)
      return { status: 'cancelled' }
    }
    connection.enabled = true; connection.pendingPairing = false
    try { await this.persist() } catch (error) { connection.enabled = false; connection.pendingPairing = true; throw error }
    if (attempt.cancelled || this.stopping.signal.aborted) {
      connection.enabled = false
      await this.persist()
      if (!this.stopping.signal.aborted) await this.api(this.connectionPath(connection) + '/disconnect', {})
      return { status: 'cancelled' }
    }
    await this.sync(this.settings ?? await this.deps.store.load())
    if (attempt.cancelled || this.stopping.signal.aborted) { await this.abortPairedAttempt(attempt); return { status: 'cancelled' } }
    // The adapter reports individual channel failures through its logger, not by
    // rejecting sync(). Only finalize a header pairing if this bridge opened.
    if (connection.provider === 'feishu' && directImCard.test(attempt.cardId) && !this.transport.has(connection.id)) {
      throw new Error('Official Feishu channel could not start. Check the network and try again.')
    }
    this.attempts.delete(attempt.id)
    return { status: 'connected', connectionId: connection.id }
  }
  async feishuInbound(id: string, message: NormalizedMessage): Promise<void> {
    await this.initialize()
    const connection = this.connections.find((item) => item.id === id && item.enabled)
    if (!connection || connection.provider !== 'feishu' || !message.chatId?.trim() || !message.senderId?.trim() || message.chatType !== 'p2p' || message.senderId !== connection.ownerId || !message.messageId) return
    await this.admit(connection, message.senderId, message.chatId, message.messageId, message.content)
  }
  async telegramInbound(id: string, message: PersonalTelegramInboundMessage): Promise<void> {
    await this.initialize()
    const connection = this.connections.find((item) => item.id === id && item.enabled)
    if (!connection || connection.provider !== 'telegram' || !message.chatId?.trim() || !message.senderId?.trim() ||
        message.senderId !== connection.ownerId || message.chatId !== connection.ownerId || !message.messageId?.trim()) return
    if (typeof message.updateId === 'number' && Number.isSafeInteger(message.updateId) && message.updateId >= 0) {
      connection.telegramOffset = Math.max(connection.telegramOffset ?? 0, message.updateId + 1)
    }
    await this.admit(connection, message.senderId, message.chatId, message.messageId, message.text)
  }
  async weixinInbound(message: WeixinMessage, accountId: string): Promise<boolean> {
    await this.initialize()
    const connection = this.connections.find(item => item.enabled && item.accountId === accountId && item.provider === 'weixin')
      ?? this.connections.find(item => item.accountId === accountId && item.provider === 'weixin')
    if (!connection) return false
    if (!connection.enabled) return dropWeixinInbound('connection_disabled')
    const sender = message.from_user_id
    if (typeof sender !== 'string' || !sender.trim()) return dropWeixinInbound('missing_sender')
    if (message.group_id) return dropWeixinInbound('group_message')
    if (sender !== connection.ownerId) return dropWeixinInbound('owner_mismatch')
    if (message.message_type !== 1) return dropWeixinInbound('not_user_message')

    const id = message.message_id
    if (id == null || (typeof id === 'string' && !id.trim())) return dropWeixinInbound('missing_message_id')
    // A large ID is valid only as a string preserved from the wire. A rounded number cannot be recovered here.
    if (typeof id === 'number' && id > Number.MAX_SAFE_INTEGER) return dropWeixinInbound('unsafe_numeric_message_id')
    const messageId = typeof id === 'string' ? id.trim() : Number.isSafeInteger(id) && id >= 0 ? String(id) : ''
    if (!messageId || messageId.length > 256) return dropWeixinInbound('invalid_message_id')
    const text = textFromItemList(message.item_list)
    if (!text) return dropWeixinInbound('empty_or_unsupported_text')
    await this.admit(connection, sender, sender, messageId, text)
    return true
  }
  private async admit(connection: PersonalImConnection, senderId: string, chatId: string, messageId: string, text: string): Promise<void> {
    if (this.stopping.signal.aborted || !connection.enabled || !text.trim()) return
    // Persist the return route before admission, so a crash after acceptance still recovers delivery.
    if (!connection.delivery) {
      connection.delivery = { chatId, cursor: 0, sentIds: [], attentionIds: [], uncertainIds: [] }
      await this.persist()
    }
    if (!connection.enabled) return
    if (connection.delivery.chatId !== chatId) {
      if (connection.provider === 'weixin') dropWeixinInbound('chat_mismatch')
      return
    }
    connection.receivedAt = Date.now()
    if (await routeIm(connection, messageId, text, this.commandHost(connection)) || !connection.enabled) return
    await this.api<{ requestId: string }>(this.connectionPath(connection) + '/messages', { senderId, chatId, messageId, text })
    this.wakeDeliveries()
  }
  private wakeDeliveries(): void {
    if (this.stopping.signal.aborted) return
    for (const connection of this.connections.filter((item) => item.enabled && item.delivery)) {
      const key = connection.id
      if (this.jobs.has(key) || (this.retry.get(key)?.after ?? 0) > Date.now()) continue
      const job = this.deliver(connection).catch(() => this.reportError(connection)).finally(() => this.jobs.delete(key))
      this.jobs.set(key, job)
    }
    if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.wakeDeliveries() }, 2000)
  }
  private async deliver(connection: PersonalImConnection): Promise<void> {
    if (connection.provider === 'feishu' && (!this.transportReady || !this.transport.has(connection.id))) return
    if (connection.provider === 'telegram' && !this.telegramReady) return
    const delivery = connection.delivery!
    const projectProgress = connection.agentId === 'agent-default-kun' && connection.progress !== false &&
      (connection.provider === 'weixin' || connection.provider === 'feishu')
    const result = await this.api<Delivery>(this.connectionPath(connection) + '/delivery?cursor=' + delivery.cursor +
      (projectProgress ? '&projectProgress=1' : ''))
    if (!connection.enabled || this.stopping.signal.aborted) return
    this.retry.delete(connection.id)
    const notice = projectProgress && connection.progress !== false ? result.projectNotice : undefined
    if (notice && delivery.lastProjectNotice !== notice.id) {
      delivery.lastProjectNotice = notice.id
      result.messages.unshift({ ...notice, hasAttachments: false, seq: delivery.cursor, phase: 'progress' })
    }
    for (const message of result.messages) {
      if (!message.reminder && connection.progress === false && (message.phase === 'start' || message.phase === 'progress')) continue
      if (delivery.sentIds.includes(message.id)) continue
      // Reserve before the external send. An ambiguous result is shown in Kun, never automatically replayed.
      delivery.sentIds.push(message.id)
      delivery.uncertainIds = [...delivery.uncertainIds, message.id].slice(-1000)
      await this.persist()
      if (!connection.enabled || this.stopping.signal.aborted) return
      await this.send(connection, delivery.chatId, message.text + (message.hasAttachments ? '\n\nOpen Kun to view the attached files and task cards.' : ''))
      delivery.uncertainIds = delivery.uncertainIds.filter((id) => id !== message.id)
      await this.persist()
    }
    delivery.cursor = result.cursor
    delivery.sentIds = delivery.sentIds.slice(-1000)
    const freshAttention = result.attention.filter((id) => !delivery.attentionIds.includes(id))
    if (freshAttention.length) {
      delivery.attentionIds = [...delivery.attentionIds, ...freshAttention].slice(-1000)
      await this.persist()
      await this.send(connection, delivery.chatId, 'This task needs your approval or input. Open this Agent in Kun to review it; replying here does not approve it.')
    }
    await this.persist()
  }
  private async send(connection: PersonalImConnection, chatId: string, text: string, current?: () => boolean): Promise<void> {
    if (!text.trim() || !connection.enabled || this.stopping.signal.aborted) return
    const result = connection.provider === 'feishu'
      ? await this.transport.sendText(connection.id, chatId, text)
      : connection.provider === 'telegram'
        ? await this.telegram.sendText(connection.id, chatId, text)
      : await this.deps.sendWeixinBridgeMessage?.({ accountId: connection.accountId!, to: connection.ownerId, text,
          stillAuthorized: () => connection.enabled && !this.stopping.signal.aborted && (!current || current()) })
    if (!result?.ok) throw new Error('IM delivery was not confirmed')
    connection.sentAt = Date.now()
    delete connection.errorAt
  }
  async stop(): Promise<void> {
    this.stopping.abort()
    if (this.timer) clearTimeout(this.timer)
    for (const attempt of this.attempts.values()) this.cancelAttempt(attempt.id, attempt.roomId, attempt.cardId)
    setPrivateAgentWeixinHandler(undefined)
    await Promise.allSettled([this.transport.stop(), this.telegram.stop()])
    await Promise.allSettled([...this.jobs.values(), this.writes])
  }
}
