import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedMessage } from '@larksuiteoapi/node-sdk'
import { defaultClawSettings, type AppSettingsV1 } from '../shared/app-settings'
import type { PersonalImConnection, PersonalImStore } from './personal-agent-im-store'
import { PersonalAgentImService } from './personal-agent-im-service'
import * as logger from './logger'
import { getUpdates, postToDeepSeekGuiWebhook } from './weixin-bridge-channel'
import type { WeixinMessage } from './weixin-bridge-state'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0-test' } }))
vi.mock('./claw-platform-install', () => ({ startFeishuInstallQrcode: vi.fn(), pollFeishuInstall: vi.fn() }))
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); vi.useRealTimers() })

function fixture(options: { agentId?: string; unavailable?: boolean; initial?: PersonalImConnection[]; provider?: 'feishu' | 'weixin' | 'telegram' } = {}) {
  const settings = { claw: defaultClawSettings() } as AppSettingsV1
  let saved = structuredClone(options.initial ?? [])
  const secureStore: PersonalImStore = { assertAvailable: vi.fn(() => { if (options.unavailable) throw new Error('Unlock your operating system credential store') }),
    load: vi.fn(async () => structuredClone(saved)), save: vi.fn(async (value) => { saved = structuredClone(value) }) }
  const feishu = { has: vi.fn((_id: string) => true), sync: vi.fn(async () => {}), stop: vi.fn(async () => {}), sendText: vi.fn(async () => ({ ok: true as const })) }
  const telegram = { sync: vi.fn(async () => {}), stop: vi.fn(async () => {}), sendText: vi.fn(async () => ({ ok: true as const })) }
  const runtimeRequest = vi.fn(async (_settings, path: string) => ({ ok: true, status: 200,
    body: JSON.stringify(path.endsWith('/messages') ? { requestId: 'request-1' } : path.includes('/delivery?')
      ? { messages: [{ id: 'result-1', text: 'Done', seq: 12 }], cursor: 12, hasMore: false, attention: [] }
      : { agentId: options.agentId ?? 'agent-1', provider: options.provider ?? 'feishu', status: 'requested' }) }))
  const startFeishu = vi.fn(async () => ({ ok: true as const, url: 'https://open.feishu.cn/official', deviceCode: 'SECRET-DEVICE', userCode: '', expireIn: 300, interval: 3 }))
  const pollFeishu = vi.fn(async () => ({ done: true as const, kind: 'feishu' as const, appId: 'app1', appSecret: 'SECRET-APP', domain: 'feishu', ownerId: 'owner' }))
  const startTelegram = vi.fn(async () => ({ botId: '123456', botUsername: 'kun_bot', url: 'https://t.me/kun_bot?start=kun_nonce123', nonce: 'kun_nonce123', offset: 10 }))
  const pollTelegram = vi.fn(async () => ({ done: true as const, ownerId: '9001', chatId: '9001', offset: 11 }))
  const logError = vi.fn()
  const service = new PersonalAgentImService({ store: { load: async () => settings } as never,
    secureStore, runtimeRequest, feishu, telegram, startFeishu, pollFeishu, startTelegram, pollTelegram, logError,
    startWeixin: vi.fn(async () => ({ sessionKey: 'weixin-session', qrUrl: 'https://weixin.qq.com/official' })),
    pollWeixin: vi.fn(async () => ({ connected: true, userId: 'owner', accountId: 'account1' })), startWeixinMonitor: vi.fn(async () => {}) })
  cleanup.push(() => service.stop())
  const request = { roomId: 'room', cardId: 'card' }
  const connect = async () => {
    const qr = await service.handle({ ...request, action: 'start' })
    if (qr.status !== 'qr') throw new Error(JSON.stringify(qr))
    const result = await service.handle({ ...request, action: 'poll', attemptId: qr.attemptId })
    if (result.status !== 'connected') throw new Error(JSON.stringify(result))
    return result.connectionId
  }
  const message = (changes: Partial<NormalizedMessage> = {}) => ({ chatType: 'p2p', senderId: 'owner', chatId: 'chat', messageId: 'message-1', content: 'Do the task', ...changes }) as NormalizedMessage
  return { service, settings, connect, request, message, runtimeRequest, startFeishu, pollFeishu, startTelegram, pollTelegram, feishu, telegram, secureStore, logError, saved: () => saved }
}

describe('private Agent IM consent and sender boundary', () => {
  it('does not register or expose credentials before a desktop start action', async () => {
    const f = fixture()
    expect(await f.service.handle({ ...f.request, action: 'status' })).toEqual({ status: 'requested' })
    expect(f.startFeishu).not.toHaveBeenCalled()
    const qr = await f.service.handle({ ...f.request, action: 'start' })
    expect(qr.status).toBe('qr')
    expect(JSON.stringify(qr)).not.toContain('SECRET-DEVICE')
    expect(f.runtimeRequest.mock.calls.some(([, path]) => path.endsWith('/complete'))).toBe(false)
  })
  it('fails closed before requesting credentials if protected storage is unavailable', async () => {
    const f = fixture({ unavailable: true })
    expect((await f.service.handle({ ...f.request, action: 'start' })).status).toBe('error')
    expect(f.startFeishu).not.toHaveBeenCalled()
  })
  it('waits for asynchronous OS protection and does not request a QR after shutdown', async () => {
    const f = fixture()
    let release!: () => void
    vi.mocked(f.secureStore.assertAvailable).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve }))
    const starting = f.service.handle({ ...f.request, action: 'start' })
    await vi.waitFor(() => expect(f.secureStore.assertAvailable).toHaveBeenCalled())
    expect(f.startFeishu).not.toHaveBeenCalled()
    await f.service.stop()
    release()
    expect((await starting).status).toBe('error')
    expect(f.startFeishu).not.toHaveBeenCalled()
  })
  it('rejects a provider response without a verified scanning identity', async () => {
    const f = fixture()
    f.pollFeishu.mockResolvedValueOnce({ done: true, kind: 'feishu', appId: 'app1', appSecret: 'SECRET-APP', domain: 'feishu', ownerId: '' })
    const qr = await f.service.handle({ ...f.request, action: 'start' })
    expect(qr.status).toBe('qr')
    const result = await f.service.handle({ ...f.request, action: 'poll', attemptId: qr.status === 'qr' ? qr.attemptId : '' })
    expect(result.status).toBe('error')
    expect(JSON.stringify(result)).not.toContain('SECRET')
    expect(f.saved()).toHaveLength(0)
  })
  it('ignores unknown senders, groups and unknown chat types before any runtime request', async () => {
    const f = fixture(), id = await f.connect()
    f.runtimeRequest.mockClear()
    await f.service.feishuInbound(id, f.message({ senderId: 'stranger' }))
    await f.service.feishuInbound(id, f.message({ chatType: 'group' }))
    await f.service.feishuInbound(id, f.message({ chatType: undefined }))
    expect(f.runtimeRequest).not.toHaveBeenCalled()
  })
  it('uses the same room, delivers once, and deduplicates a replay after completion', async () => {
    const f = fixture(), id = await f.connect()
    await f.service.feishuInbound(id, f.message())
    await vi.waitFor(() => expect(f.feishu.sendText).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(f.saved()[0].delivery?.cursor).toBe(12))
    await f.service.feishuInbound(id, f.message())
    expect(f.feishu.sendText).toHaveBeenCalledTimes(1)
    expect(f.runtimeRequest).toHaveBeenCalledWith(expect.anything(), `/v1/rooms/room/im-connections/${id}/messages`, expect.objectContaining({ body: expect.stringContaining('"senderId":"owner"') }))
  })
  it('cancels a successful late provider poll without binding or enabling', async () => {
    const f = fixture()
    let release!: (value: Awaited<ReturnType<typeof f.pollFeishu>>) => void
    f.pollFeishu.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    const qr = await f.service.handle({ ...f.request, action: 'start' })
    if (qr.status !== 'qr') throw new Error('no QR')
    const polling = f.service.handle({ ...f.request, action: 'poll', attemptId: qr.attemptId })
    await vi.waitFor(() => expect(f.pollFeishu).toHaveBeenCalled())
    await f.service.handle({ ...f.request, action: 'cancel', attemptId: qr.attemptId })
    release({ done: true, kind: 'feishu', appId: 'app1', appSecret: 'SECRET-APP', domain: 'feishu', ownerId: 'owner' })
    expect(await polling).toEqual({ status: 'cancelled' })
    expect(f.saved()).toHaveLength(0)
  })
  it('cancels during the final credential commit before opening the transport', async () => {
    const f = fixture()
    let release!: () => void, saves = 0
    vi.mocked(f.secureStore.save).mockImplementation(async () => {
      if (++saves === 2) await new Promise<void>((resolve) => { release = resolve })
    })
    const qr = await f.service.handle({ ...f.request, action: 'start' })
    if (qr.status !== 'qr') throw new Error('no QR')
    const polling = f.service.handle({ ...f.request, action: 'poll', attemptId: qr.attemptId })
    await vi.waitFor(() => expect(release).toBeDefined())
    const cancelling = f.service.handle({ ...f.request, action: 'cancel', attemptId: qr.attemptId })
    release()
    await cancelling
    expect(await polling).toEqual({ status: 'cancelled' })
    expect(f.feishu.sync).not.toHaveBeenCalled()
    expect(f.runtimeRequest.mock.calls.some(([, path]) => path.endsWith('/disconnect'))).toBe(true)
  })

  it('cancels while transport connection is still starting and closes inbound admission immediately', async () => {
    const f = fixture()
    let release!: () => void
    f.feishu.sync.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve }))
    const qr = await f.service.handle({ ...f.request, action: 'start' })
    if (qr.status !== 'qr') throw new Error('no QR')
    const polling = f.service.handle({ ...f.request, action: 'poll', attemptId: qr.attemptId })
    await vi.waitFor(() => expect(release).toBeDefined())
    await f.service.handle({ ...f.request, action: 'cancel', attemptId: qr.attemptId })
    expect(f.saved()[0].enabled).toBe(false)
    f.runtimeRequest.mockClear()
    await f.service.feishuInbound(f.saved()[0].id, f.message())
    expect(f.runtimeRequest).not.toHaveBeenCalled()
    release()
    expect(await polling).toEqual({ status: 'cancelled' })
  })
  it('rolls back a header scan if Feishu sync resolves without opening the channel, then permits a new scan', async () => {
    const f = fixture()
    const pair = async (cardId: string) => {
      const request = { roomId: 'room', cardId }
      const qr = await f.service.handle({ ...request, action: 'start', isLark: true })
      if (qr.status !== 'qr') throw new Error('Missing QR')
      return f.service.handle({ ...request, action: 'poll', attemptId: qr.attemptId })
    }
    f.feishu.has.mockReturnValueOnce(false)
    expect(await pair('direct_feishu_11111111-2222-3333-4444-555555555555')).toMatchObject({ status: 'error' })
    const failed = f.saved()[0]
    expect(f.feishu.has).toHaveBeenCalledWith(failed.id)
    expect(failed).toMatchObject({ enabled: false, pendingPairing: false })
    expect(failed.appSecret).toBeUndefined()
    expect(f.runtimeRequest.mock.calls.some(([, path]) => path.endsWith(`/${failed.id}/disconnect`))).toBe(true)
    expect(await f.service.handle({ action: 'targets' })).toEqual({ status: 'targets', targets: [] })
    expect(await pair('direct_feishu_11111111-2222-3333-4444-555555555556')).toMatchObject({ status: 'connected' })
  })

  it('does not share an official account with a legacy open channel', async () => {
    const f = fixture()
    f.settings.claw.channels.push({ id: 'old', enabled: true, platformCredential: { kind: 'feishu', appId: 'app1' } } as never)
    const qr = await f.service.handle({ ...f.request, action: 'start' })
    if (qr.status !== 'qr') throw new Error('no QR')
    expect(await f.service.handle({ ...f.request, action: 'poll', attemptId: qr.attemptId })).toMatchObject({ status: 'error', message: expect.stringContaining('already connected') })
    expect(f.saved()).toHaveLength(0)
  })

  it('cleans failed starts instead of exhausting the attempt limit', async () => {
    const f = fixture()
    f.startFeishu.mockRejectedValue(new Error('private-secret-in-provider-error'))
    for (let i = 0; i < 12; i++) expect((await f.service.handle({ ...f.request, cardId: 'card-' + i, action: 'start' })).status).toBe('error')
    expect(f.startFeishu).toHaveBeenCalledTimes(12)
    expect(f.logError).not.toHaveBeenCalled()
  })
  it('allows retry after the OS store is unlocked', async () => {
    const f = fixture()
    vi.mocked(f.secureStore.load).mockRejectedValueOnce(new Error('locked'))
    expect((await f.service.handle({ ...f.request, action: 'status' })).status).toBe('error')
    expect((await f.service.handle({ ...f.request, action: 'start' })).status).toBe('qr')
  })
  it('retains a terminal delivery while more scanned pages remain', async () => {
    const f = fixture(), id = await f.connect()
    f.runtimeRequest.mockImplementation(async (_s, path) => ({ ok: true, status: 200, body: JSON.stringify(path.endsWith('/messages') ? { requestId: 'request-1' } :
      { messages: [], cursor: 100, hasMore: true, attention: [] }) }))
    await f.service.feishuInbound(id, f.message())
    await vi.waitFor(() => expect(f.saved()[0].delivery?.cursor).toBe(100))
    expect(f.saved()[0].delivery).toBeDefined()
  })
  it('recovers a durable cursor on restart and delivers later background replies without a new command', async () => {
    const f = fixture(), id = await f.connect()
    await f.service.feishuInbound(id, f.message())
    await vi.waitFor(() => expect(f.saved()[0].delivery?.cursor).toBe(12))
    await f.service.stop()
    const restarted = fixture({ initial: f.saved() })
    restarted.runtimeRequest.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({
      messages: [{ id: 'background-result', text: 'Worker finished', seq: 20 }], cursor: 20, hasMore: false, attention: [] }) })
    await restarted.service.sync(restarted.settings)
    await vi.waitFor(() => expect(restarted.feishu.sendText).toHaveBeenCalledWith(id, 'chat', 'Worker finished'))
    expect(restarted.runtimeRequest.mock.calls[0][1]).toContain('cursor=12')
  })
  it('disconnects admission and drops delivery fetched before disconnect', async () => {
    const f = fixture(), id = await f.connect()
    let release!: (value: { ok: boolean; status: number; body: string }) => void
    f.runtimeRequest.mockImplementation(async (_s, path) => path.includes('/delivery?')
      ? new Promise((resolve) => { release = resolve }) : { ok: true, status: 200, body: JSON.stringify({ requestId: 'request-1' }) })
    await f.service.feishuInbound(id, f.message())
    await vi.waitFor(() => expect(release).toBeDefined())
    await f.service.handle({ ...f.request, action: 'disconnect' })
    release({ ok: true, status: 200, body: JSON.stringify({ messages: [{ id: 'late', text: 'late', seq: 99 }], cursor: 99, hasMore: false, attention: [] }) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(f.feishu.sendText).not.toHaveBeenCalled()
  })

  it('routes adjacent unquoted WeChat IDs without rounding or changing text, small IDs or string IDs', async () => {
    const f = fixture({ provider: 'weixin' })
    await f.connect(); f.runtimeRequest.mockClear()
    // Start with wire JSON: constructing JS numbers first would already lose the distinction.
    const body = String.raw`{"ret":0,"longpolling_timeout_ms":30000,"msgs":[
      {"message_id":1234567890123456789,"item_list":[{"type":1,"text_item":{"text":"\"message_id\":1234567890123456789"}}]},
      {"message_id":1234567890123456790}, {"message_id":9007199254740991}, {"message_id":9007199254740992},
      {"message_id":18446744073709551615}, {"message_id":1024}, {"message_id":"000123"}
    ]}`
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body))
    try {
      const updates = await getUpdates({ accountId: 'account1', configured: true, baseUrl: 'https://example.invalid', cdnBaseUrl: '' }, '', 1000)
      const messages = updates.msgs as WeixinMessage[]
      const ids = ['1234567890123456789', '1234567890123456790', Number.MAX_SAFE_INTEGER, '9007199254740992',
        '18446744073709551615', 1024, '000123']
      expect(messages.map(m => m.message_id)).toEqual(ids)
      expect(updates.longpolling_timeout_ms).toBe(30000)
      expect(messages[0].item_list?.[0].text_item?.text).toBe('"message_id":1234567890123456789')
      for (const message of messages) {
        await postToDeepSeekGuiWebhook({ message_type: 1, from_user_id: 'owner',
          item_list: [{ type: 1, text_item: { text: 'Hello' } }], ...message }, 'account1')
      }
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(f.runtimeRequest.mock.calls.filter(([, path]) => path.endsWith('/messages'))).toHaveLength(ids.length)
      for (const id of ids) expect(f.runtimeRequest).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('/messages'),
        expect.objectContaining({ body: expect.stringContaining(`"messageId":"${id}"`) }))
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('accepts official numeric WeChat message IDs, while rejecting groups, bot events and unsafe numeric identities', async () => {
    const f = fixture({ provider: 'weixin' })
    const item_list = [{ type: 1, text_item: { text: 'Hello from WeChat' } }]
    await f.connect(); f.runtimeRequest.mockClear()
    for (const message of [
      { message_id: 1024, message_type: 1, group_id: 'group-1' },
      { message_id: 1024, message_type: 2 },
      { message_id: Number.MAX_SAFE_INTEGER + 1, message_type: 1 }
    ]) await f.service.weixinInbound({ ...message, from_user_id: 'owner', item_list }, 'account1')
    expect(f.runtimeRequest).not.toHaveBeenCalled()
    await f.service.weixinInbound({ message_id: 1024, message_type: 1, from_user_id: 'owner', item_list }, 'account1')
    expect(f.runtimeRequest).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('/messages'),
      expect.objectContaining({ body: expect.stringContaining('"messageId":"1024"') }))
  })

  it('logs only fixed reasons for filtered WeChat messages without forwarding private data', async () => {
    const f = fixture({ provider: 'weixin' })
    await f.connect(); f.runtimeRequest.mockClear()
    const warning = vi.spyOn(logger, 'logWarn').mockImplementation(() => {})
    const message: WeixinMessage = { from_user_id: 'owner', message_id: 'private-id', message_type: 1,
      context_token: 'private-token', item_list: [{ type: 1, text_item: { text: 'private-text' } }] }
    const cases: [string, Partial<WeixinMessage>][] = [
      ['missing_sender', { from_user_id: ' ' }],
      ['owner_mismatch', { from_user_id: 'private-sender' }],
      ['group_message', { group_id: 'private-group' }],
      ['not_user_message', { message_type: 0 }],
      ['missing_message_id', { message_id: ' ' }],
      ['unsafe_numeric_message_id', { message_id: Number.MAX_SAFE_INTEGER + 1 }],
      ['invalid_message_id', { message_id: -1 }],
      ['invalid_message_id', { message_id: 1.5 }],
      ['invalid_message_id', { message_id: 'x'.repeat(257) }],
      ['empty_or_unsupported_text', { item_list: [{ type: 2 }] }]
    ]
    try {
      for (const [, patch] of cases) {
        expect(await f.service.weixinInbound({ ...message, ...patch }, 'account1')).toBe(true)
      }
      expect(f.runtimeRequest).not.toHaveBeenCalled()
      expect(f.saved()[0].delivery).toBeUndefined()
      expect(warning.mock.calls).toEqual(cases.map(([reason]) => ['weixin-bridge', `WeChat inbound filtered: ${reason}`]))
    } finally {
      warning.mockRestore()
    }
  })

  it('binds official WeChat owner and never falls through a disconnected known account', async () => {
    const f = fixture({ provider: 'weixin' })
    await f.connect()
    expect(await f.service.weixinInbound({ from_user_id: 'stranger', message_id: '1' }, 'account1')).toBe(true)
    await f.service.handle({ ...f.request, action: 'disconnect' })
    f.runtimeRequest.mockClear()
    expect(await f.service.weixinInbound({ from_user_id: 'owner', message_id: '1' }, 'account1')).toBe(true)
    expect(f.runtimeRequest).not.toHaveBeenCalled()
  })
})

it('delivers a daily project summary just once on a paired Kun connection with progress enabled', async () => {
  const f = fixture({ agentId: 'agent-default-kun' }), id = await f.connect()
  f.runtimeRequest.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({ messages: [], cursor: 1, attention: [],
    projectNotice: { id: 'daily-one', text: '2 running' } }) })
  await f.service.feishuInbound(id, f.message())
  await vi.waitFor(() => expect(f.saved()[0].delivery?.lastProjectNotice).toBe('daily-one'))
  expect(f.feishu.sendText).toHaveBeenCalledWith(id, 'chat', '2 running')
  await f.service.feishuInbound(id, f.message({ messageId: 'message-2' }))
  await vi.waitFor(() => expect(f.runtimeRequest.mock.calls.filter(([, path]) => path.includes('&projectProgress=1')).length).toBeGreaterThan(1))
  expect(f.feishu.sendText).toHaveBeenCalledTimes(1)
})

it('never forwards an unsolicited project notice to another Agent', async () => {
  const f = fixture(), id = await f.connect()
  f.runtimeRequest.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({ messages: [], cursor: 2, attention: [],
    projectNotice: { id: 'not-this-connection', text: 'do not send' } }) })
  await f.service.feishuInbound(id, f.message())
  await vi.waitFor(() => expect(f.saved()[0].delivery?.cursor).toBe(2))
  expect(f.runtimeRequest.mock.calls.some(([, path]) => path.includes('projectProgress'))).toBe(false)
  expect(f.feishu.sendText).not.toHaveBeenCalled()
})

it('keeps attention and final delivery when this connection disables progress', async () => {
  const f = fixture({ agentId: 'agent-default-kun' }), id = await f.connect()
  await f.service.handle({ ...f.request, action: 'progress', connectionId: id, progress: false })
  f.runtimeRequest.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({ messages: [
    { id: '1', phase: 'progress', text: 'skip' }, { id: '2', phase: 'final', text: 'done' }], cursor: 2, projectNotice: { id: 'skip', text: 'skip' }, attention: ['approval'] }) })
  await f.service.feishuInbound(id, f.message())
  await vi.waitFor(() => expect(f.feishu.sendText).toHaveBeenCalledTimes(2))
  expect(f.feishu.sendText).toHaveBeenCalledWith(id, 'chat', 'done')
  expect(f.feishu.sendText).toHaveBeenCalledWith(id, 'chat', expect.stringContaining('approval'))
})

describe('direct top-bar Telegram pairing and transport', () => {
  const cardId = 'direct_telegram_11111111-2222-3333-4444-555555555555'
  const botToken = '123456:' + 'x'.repeat(35)
  const retryCard = 'direct_telegram_11111111-2222-3333-4444-555555555556'

  it.each(['storage', 'runtime', 'transport'])('releases the account for a new QR after a %s failure', async failure => {
    const f = fixture({ provider: 'telegram' })
    const pair = async (cardId: string, fail = false) => {
      const request = { roomId: 'room', cardId }
      const qr = await f.service.handle({ ...request, action: 'startTelegram', botToken })
      if (qr.status !== 'qr') throw new Error('Missing QR')
      if (fail) {
        const error = new Error('unavailable')
        if (failure === 'storage') vi.mocked(f.secureStore.save).mockRejectedValueOnce(error)
        if (failure === 'runtime') f.runtimeRequest.mockRejectedValueOnce(error)
        if (failure === 'transport') f.telegram.sync.mockRejectedValueOnce(error)
      }
      return f.service.handle({ ...request, action: 'poll', attemptId: qr.attemptId })
    }
    expect(await pair(cardId, true)).toMatchObject({ status: 'error' })
    expect(await f.service.handle({ action: 'targets' })).toEqual({ status: 'targets', targets: [] })
    expect(JSON.stringify(f.saved())).not.toContain(botToken)
    expect(await pair(retryCard)).toMatchObject({ status: 'connected' })
  })

  it('discards an interrupted header authorization after restart instead of blocking the next scan', async () => {
    const f = fixture({ provider: 'telegram', initial: [{ id: 'interrupted', provider: 'telegram', cardId,
      roomId: 'room', agentId: 'agent-1', ownerId: '9001', enabled: false, pendingPairing: true, botToken, botId: '123456' }] })
    expect(await f.service.handle({ action: 'startTelegram', roomId: 'room', cardId: retryCard, botToken })).toMatchObject({ status: 'qr' })
    expect(f.saved()[0]).toMatchObject({ enabled: false, pendingPairing: false })
    expect(f.saved()[0].botToken).toBeUndefined()
    expect(f.runtimeRequest.mock.calls[0][1]).toContain('/interrupted/disconnect')
  })

  it('pairs Telegram via startTelegram, keeps botToken out of responses and runtime, exchanges messages, and disconnects cleanly', async () => {
    const f = fixture({ provider: 'telegram' })
    const qr = await f.service.handle({ action: 'startTelegram', roomId: 'room', cardId, botToken })
    expect(qr).toMatchObject({ status: 'qr', url: 'https://t.me/kun_bot?start=kun_nonce123', interval: 3 })
    expect(JSON.stringify(qr)).not.toContain(botToken)

    const connected = await f.service.handle({ action: 'poll', roomId: 'room', cardId, attemptId: qr.status === 'qr' ? qr.attemptId : '' })
    expect(connected).toMatchObject({ status: 'connected' })
    const connectionId = connected.status === 'connected' ? connected.connectionId : ''
    expect(f.saved()[0]).toMatchObject({ id: connectionId, provider: 'telegram', ownerId: '9001', botId: '123456', botToken, telegramOffset: 11, enabled: true })
    expect(JSON.stringify(f.runtimeRequest.mock.calls)).not.toContain(botToken)
    expect(f.telegram.sync).toHaveBeenLastCalledWith([{ id: connectionId, botToken, ownerId: '9001', initialOffset: 11 }])

    const targets = await f.service.handle({ action: 'targets' })
    expect(targets).toEqual({ status: 'targets', targets: [{ connectionId, roomId: 'room', cardId, provider: 'telegram' }] })
    expect(JSON.stringify(targets)).not.toContain(botToken)

    // Stranger is ignored; verified owner triggers admission and Telegram reply delivery.
    f.runtimeRequest.mockClear()
    await f.service.telegramInbound(connectionId, { chatId: '9999', senderId: '9999', messageId: 'm1', text: 'hi', updateId: 12 })
    expect(f.runtimeRequest).not.toHaveBeenCalled()
    await f.service.telegramInbound(connectionId, { chatId: '9001', senderId: '9001', messageId: 'm2', text: 'Run job', updateId: 13 })
    await vi.waitFor(() => expect(f.telegram.sendText).toHaveBeenCalledWith(connectionId, '9001', 'Done'))
    expect(f.saved()[0].telegramOffset).toBe(14)

    expect(await f.service.handle({ action: 'disconnect', roomId: 'room', cardId })).toEqual({ status: 'disconnected' })
    expect(f.telegram.sync).toHaveBeenLastCalledWith([])
  })

  it('rejects duplicate Telegram bots shared with legacy channels and never leaks botToken on provider errors', async () => {
    const f = fixture({ provider: 'telegram' })
    f.settings.claw.channels.push({ id: 'legacy-tg', enabled: true, provider: 'telegram', platformCredential: { kind: 'telegram', botToken, botId: 123456 } } as never)
    const dup = await f.service.handle({ action: 'startTelegram', roomId: 'room', cardId, botToken })
    expect(dup).toMatchObject({ status: 'error', message: expect.stringContaining('This account is already connected') })
    expect(f.startTelegram).not.toHaveBeenCalled()

    f.settings.claw.channels.length = 0
    f.startTelegram.mockRejectedValueOnce(new Error(`leak:${botToken}`))
    const failed = await f.service.handle({ action: 'startTelegram', roomId: 'room', cardId, botToken })
    expect(failed.status).toBe('error')
    expect(JSON.stringify(failed)).not.toContain(botToken)
  })
})
