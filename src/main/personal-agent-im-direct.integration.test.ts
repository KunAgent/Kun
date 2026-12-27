import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { directImCard } from '../shared/personal-agent-im'
import { defaultClawSettings, type AppSettingsV1 } from '../shared/app-settings'
import type { PersonalImConnection, PersonalImStore } from './personal-agent-im-store'
import { PersonalAgentImService } from './personal-agent-im-service'
import { InMemoryThreadStore } from '../../kun/src/adapters/in-memory-thread-store.js'
import { RoomMessageSchema } from '../../kun/src/contracts/rooms.js'
import { RoomService, putRoomDocument } from '../../kun/src/rooms/room-service.js'
import { SqliteRoomStore } from '../../kun/src/rooms/room-store-sqlite.js'
import type { RoomRuntime } from '../../kun/src/rooms/room-runtime.js'
import type { RouteContext } from '../../kun/src/server/router.js'
import { registerRoomImConnectionRoutes } from '../../kun/src/server/routes/register-room-im-connection-routes.js'

vi.mock('./weixin-bridge-channel', () => ({
  startWeixinLogin: vi.fn(),
  waitForWeixinLogin: vi.fn(),
  startAccountMonitor: vi.fn(),
  stopWeixinChannels: vi.fn(),
  textFromItemList: () => 'Hello from WeChat'
}))
vi.mock('./claw-platform-install', () => ({
  startFeishuInstallQrcode: vi.fn(),
  pollFeishuInstall: vi.fn()
}))

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function createEndToEndFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'kun-direct-im-e2e-'))
  const roomStore = new SqliteRoomStore({ path: join(dir, 'rooms.sqlite') })
  const roomService = new RoomService(roomStore, () => {})
  const member = {
    id: 'agent-member', displayName: 'Kun', participantAgentId: 'agent-1',
    presetId: 'general', role: 'developer' as const, roleNotes: '', enabled: true,
    revision: 0, allowedRepositoryIds: []
  }
  const room = (await roomService.create(
    { clientRequestId: 'create-room', name: 'Kun', members: [member] },
    { id: 'private-room', conversationKind: 'user_agent' }
  )).room
  const threads = new InMemoryThreadStore()
  const routes: Array<{ method: string; regex: RegExp; keys: string[]; handler: (rooms: RoomRuntime, req: Request, ctx: RouteContext) => Promise<unknown> | unknown }> = []
  registerRoomImConnectionRoutes((method, path, handler) => {
    const keys: string[] = []
    const pattern = path.replace(/:([A-Za-z0-9_]+)/g, (_m, key: string) => {
      keys.push(key)
      return '([^/]+)'
    })
    routes.push({ method, regex: new RegExp(`^${pattern}$`), keys, handler })
  })
  const rooms = {
    service: roomService,
    deps: { store: roomStore, threadStore: threads, approvals: { pending: () => [] }, inputs: { pending: () => [] } },
    exclusive: async <T>(fn: () => Promise<T>) => fn()
  } as unknown as RoomRuntime

  const runtimeRequest = vi.fn(async (_settings: AppSettingsV1, path: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const url = new URL('http://127.0.0.1' + path)
    for (const route of routes) {
      if (route.method !== method) continue
      const match = route.regex.exec(url.pathname)
      if (!match) continue
      const params: Record<string, string> = {}
      route.keys.forEach((key, index) => { params[key] = decodeURIComponent(match[index + 1]) })
      try {
        const result = await route.handler(
          rooms,
          new Request(url.href, { method, ...(init?.body ? { body: init.body } : {}) }),
          { params } as RouteContext
        )
        return { ok: true, status: 200, body: JSON.stringify(result) }
      } catch (error) {
        return { ok: false, status: 409, body: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }
      }
    }
    return { ok: false, status: 404, body: JSON.stringify({ error: 'Not found' }) }
  })

  const settings = { claw: defaultClawSettings() } as AppSettingsV1
  let saved: PersonalImConnection[] = []
  const secureStore: PersonalImStore = {
    assertAvailable: vi.fn(),
    load: vi.fn(async () => structuredClone(saved)),
    save: vi.fn(async (value) => { saved = structuredClone(value) })
  }
  const feishu = { has: vi.fn(() => true), sync: vi.fn(async () => {}), stop: vi.fn(async () => {}), sendText: vi.fn(async () => ({ ok: true as const })) }
  const telegram = { sync: vi.fn(async () => {}), stop: vi.fn(async () => {}), sendText: vi.fn(async () => ({ ok: true as const })) }
  const sendWeixinBridgeMessage = vi.fn(async () => ({ ok: true as const, messageId: 'wx-1' }))
  const service = new PersonalAgentImService({
    store: { load: async () => settings } as never,
    secureStore,
    runtimeRequest: runtimeRequest as never,
    feishu,
    telegram,
    sendWeixinBridgeMessage,
    logError: vi.fn(),
    startFeishu: vi.fn(async () => ({ ok: true as const, url: 'https://open.feishu.cn/qr', deviceCode: 'fs-dev', userCode: '', expireIn: 300, interval: 3 })),
    pollFeishu: vi.fn(async () => ({ done: true as const, kind: 'feishu' as const, appId: 'app-fs', appSecret: 'sec-fs', domain: 'feishu', ownerId: 'fs-owner' })),
    startWeixin: vi.fn(async () => ({ sessionKey: 'wx-sess', qrUrl: 'https://weixin.qq.com/qr' })),
    pollWeixin: vi.fn(async () => ({ connected: true, userId: 'wx-owner', accountId: 'wx-acc' })),
    startWeixinMonitor: vi.fn(async () => {}),
    startTelegram: vi.fn(async () => ({ botId: '123456', botUsername: 'kun_bot', url: 'https://t.me/kun_bot?start=kun_abc', nonce: 'kun_abc', offset: 10 })),
    pollTelegram: vi.fn(async () => ({ done: true as const, ownerId: '777', chatId: '777', offset: 11 }))
  })
  cleanup.push(async () => {
    await service.stop()
    await roomStore.close()
    await rm(dir, { recursive: true, force: true })
  })

  const publishReply = async (id: string, rootRequestId: string, body: string) => {
    await putRoomDocument(roomStore, 'message', id, room.id, {
      ...RoomMessageSchema.parse({
        id, roomId: room.id, messageSeq: 1, authorKind: 'member', authorMemberId: member.id,
        authorLabelSnapshot: 'Kun', body, mentionMemberIds: [], attachmentIds: [],
        bodyRevision: 0, status: 'final', createdAt: new Date().toISOString()
      }),
      rootRequestId
    }, null)
  }

  return { room, roomStore, service, feishu, telegram, sendWeixinBridgeMessage, publishReply }
}

describe('direct header IM pairing end-to-end (Electron service <-> Kun runtime routes)', () => {
  it('connects Feishu, WeChat, and Telegram directly from the chat header without prior Agent proposal cards', async () => {
    const f = await createEndToEndFixture()
    const feishuCard = 'direct_feishu_11111111-2222-3333-4444-555555555555'
    const weixinCard = 'direct_weixin_11111111-2222-3333-4444-555555555556'
    const telegramCard = 'direct_telegram_11111111-2222-3333-4444-555555555557'
    expect(directImCard.test(feishuCard)).toBe(true)
    expect(directImCard.test(weixinCard)).toBe(true)
    expect(directImCard.test(telegramCard)).toBe(true)

    const fsQr = await f.service.handle({ action: 'start', roomId: f.room.id, cardId: feishuCard, isLark: false })
    expect(fsQr.status).toBe('qr')
    const fsConn = await f.service.handle({ action: 'poll', roomId: f.room.id, cardId: feishuCard, attemptId: fsQr.status === 'qr' ? fsQr.attemptId : '' })
    expect(fsConn.status).toBe('connected')

    const wxQr = await f.service.handle({ action: 'start', roomId: f.room.id, cardId: weixinCard })
    expect(wxQr.status).toBe('qr')
    const wxConn = await f.service.handle({ action: 'poll', roomId: f.room.id, cardId: weixinCard, attemptId: wxQr.status === 'qr' ? wxQr.attemptId : '' })
    expect(wxConn.status).toBe('connected')

    const tgQr = await f.service.handle({ action: 'startTelegram', roomId: f.room.id, cardId: telegramCard, botToken: '123456:' + 'z'.repeat(35) })
    expect(tgQr.status).toBe('qr')
    const tgConn = await f.service.handle({ action: 'poll', roomId: f.room.id, cardId: telegramCard, attemptId: tgQr.status === 'qr' ? tgQr.attemptId : '' })
    expect(tgConn.status).toBe('connected')
    const tgId = tgConn.status === 'connected' ? tgConn.connectionId : ''

    const targets = await f.service.handle({ action: 'targets' })
    expect(targets.status).toBe('targets')
    if (targets.status === 'targets') {
      expect(targets.targets.map((t) => t.provider)).toEqual(['feishu', 'weixin', 'telegram'])
    }

    // Three channels share a room. Each must receive only the reply to its own message.
    if (fsConn.status !== 'connected' || wxConn.status !== 'connected') throw new Error('Expected two active connections')
    await f.service.feishuInbound(fsConn.connectionId, {
      chatType: 'p2p', senderId: 'fs-owner', chatId: 'fs-chat', messageId: 'fs-msg-1', content: 'Ping from Feishu'
    } as Parameters<typeof f.service.feishuInbound>[1])
    await f.service.weixinInbound({ from_user_id: 'wx-owner', message_id: 123, message_type: 1 }, 'wx-acc')
    await f.service.telegramInbound(tgId, { chatId: '777', senderId: '777', messageId: 'tg-msg-1', text: 'Ping from Telegram', updateId: 12 })
    const requests = await f.roomStore.list<{ imConnectionId: string }>('request', { roomId: f.room.id, limit: 10 })
    expect(requests).toHaveLength(3)
    for (const [id, app] of [[fsConn.connectionId, 'Feishu'], [wxConn.connectionId, 'WeChat'], [tgId, 'Telegram']]) {
      const root = requests.find(r => r.value.imConnectionId === id)
      if (!root) throw new Error(`No request for ${app}`)
      await f.publishReply(`reply-${app}`, root.id, `Pong to ${app}`)
    }
    await vi.waitFor(() => {
      expect(f.feishu.sendText).toHaveBeenCalledWith(fsConn.connectionId, 'fs-chat', 'Pong to Feishu')
      expect(f.sendWeixinBridgeMessage).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'wx-acc', to: 'wx-owner', text: 'Pong to WeChat' }))
      expect(f.telegram.sendText).toHaveBeenCalledWith(tgId, '777', 'Pong to Telegram')
    }, { timeout: 5000 })
    for (const send of [f.feishu.sendText, f.sendWeixinBridgeMessage, f.telegram.sendText]) expect(send).toHaveBeenCalledOnce()

    // Disconnect all three cleanly.
    for (const cardId of [feishuCard, weixinCard, telegramCard]) {
      expect(await f.service.handle({ action: 'disconnect', roomId: f.room.id, cardId })).toEqual({ status: 'disconnected' })
    }
    expect(await f.service.handle({ action: 'targets' })).toEqual({ status: 'targets', targets: [] })
  })
})
