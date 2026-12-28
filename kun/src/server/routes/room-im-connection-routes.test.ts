import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InMemoryThreadStore } from '../../adapters/in-memory-thread-store.js'
import { createThreadRecord } from '../../domain/thread.js'
import { RoomMessageSchema, type RoomMessage } from '../../contracts/rooms.js'
import { RoomRunRecordSchema } from '../../contracts/room-runs.js'
import { ROOM_REMINDER_LIMITS } from '../../contracts/room-reminders.js'
import { cancelRoomReminder, createRoomReminder, fireDueRoomReminders, readRoomReminder } from '../../rooms/room-reminders.js'
import { RoomService, putRoomDocument } from '../../rooms/room-service.js'
import { roomRunSegmentMessageId } from '../../rooms/room-run-segments.js'
import { SqliteRoomStore } from '../../rooms/room-store-sqlite.js'
import { setRoomAppConnectionStatus } from '../../rooms/room-app-connections.js'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import type { RouteContext } from '../router.js'
import { bindRoomContinuationDispatcher } from '../../rooms/room-continuation-dispatch.js'
import { registerRoomImConnectionRoutes } from './register-room-im-connection-routes.js'
import type { RoomRequestState } from '../../rooms/room-runtime-types.js'
import { bindGmailThreadDataProtection } from '../../gmail/thread-data-state.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close() })

type DeliveryPage = {
  messages: Array<{ id: string; text: string; seq: number; phase?: RoomMessage['deliveryPhase']; reminder?: boolean }>
  cursor: number
  attention: string[]
}

async function fixture(serverId = 'im.feishu') {
  const directory = await mkdtemp(join(tmpdir(), 'room-app-route-'))
  const path = join(directory, 'rooms.sqlite')
  let store = new SqliteRoomStore({ path })
  let service = new RoomService(store, () => {})
  const member = { id: 'agent-member', displayName: 'Bot', participantAgentId: 'agent-1',
    presetId: 'general', role: 'developer' as const, roleNotes: '', enabled: true,
    revision: 0, allowedRepositoryIds: [] }
  const room = (await service.create({ clientRequestId: 'create-room', name: 'Bot', members: [member] },
    { id: 'private-room', conversationKind: 'user_agent' })).room
  const threads = new InMemoryThreadStore()
  await threads.upsert(createThreadRecord({ id: 'conv-thread', title: 'Bot', workspace: directory, model: 'test',
    roomContext: { roomId: room.id, memberId: member.id, participantAgentId: 'agent-1', kind: 'conversation',
      blockedToolNames: [], blockedProviderIds: [], blockedSkillIds: [] } }))
  const now = new Date().toISOString()
  await putRoomDocument(store, 'room_run', 'run-1', room.id, RoomRunRecordSchema.parse({
    id: 'run-1', roomId: room.id, memberId: member.id, memberLabel: 'Bot', phase: 'conversation',
    attempt: 1, clientRequestId: 'request-1', threadId: 'conv-thread', turnId: 'turn-1', input: 'Gmail',
    attachmentIds: [], status: 'completed', createdAt: now, updatedAt: now
  }), null)
  await putRoomDocument(store, 'message', 'card-1', room.id, RoomMessageSchema.parse({
    id: 'card-1', roomId: room.id, messageSeq: 1, authorKind: 'member', authorMemberId: member.id,
    authorLabelSnapshot: 'Bot', originRunId: 'run-1', presentationKind: 'app_connection',
    appConnection: { serverId, status: 'requested', resumed: false },
    body: 'I need an app.', bodyRevision: 0, mentionMemberIds: [], attachmentIds: [],
    status: 'final', createdAt: now
  }), null)

  const handlers = new Map<string, (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown> | unknown>()
  registerRoomImConnectionRoutes((method, path, handler) => handlers.set(method + ' ' + path, handler))
  let locked = false
  const exclusive = async (action: () => Promise<unknown>) => {
    if (locked) throw new Error('nested exclusive would deadlock the real coordinator')
    locked = true
    try { return await action() } finally { locked = false }
  }
  const unbind = bindRoomContinuationDispatcher(threads, async () => { await exclusive(async () => {}); return 'queued' })
  const pending = () => vi.fn((_threadId: string): Array<{ id: string; turnId: string; detail?: string }> => [])
  const approvals = { pending: pending() }, inputs = { pending: pending() }
  const rooms = { service, deps: { store, threadStore: threads, approvals, inputs },
    exclusive } as unknown as RoomRuntime
  const call = (suffix: string, data?: unknown, extra: Record<string, string> = {}, query = '') => {
    const method = data === undefined ? 'GET' : 'POST'
    return handlers.get(method + ' /v1/rooms/:roomId/' + suffix)!(rooms,
      new Request('http://localhost/' + query, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }),
      { params: { roomId: room.id, messageId: 'card-1', connectionId: 'connection-1', ...extra } } as RouteContext)
  }
  const connect = () => call('im-cards/:messageId/complete', { connectionId: 'connection-1', ownerId: 'owner-1' })
  const send = (overrides = {}) => call('im-connections/:connectionId/messages', {
    senderId: 'owner-1', chatId: 'dm-1', messageId: 'event-1', text: 'Do this task', ...overrides })
  cleanup.push(async () => { unbind(); await store.close(); await rm(directory, { recursive: true, force: true }) })
  const delivery = (cursor = 0, connectionId = 'connection-1') => call('im-connections/:connectionId/delivery',
    undefined, { connectionId }, '?cursor=' + cursor) as Promise<DeliveryPage>
  const connectSecond = async () => {
    const original = (await store.get<RoomMessage>('message', 'card-1'))!.value
    await putRoomDocument(store, 'message', 'card-2', room.id, { ...original, id: 'card-2',
      appConnection: { serverId: 'im.feishu', status: 'requested', resumed: false } }, null)
    await call('im-cards/:messageId/complete', { connectionId: 'connection-2', ownerId: 'owner-2' }, { messageId: 'card-2' })
  }
  const updateRequest = async (id: string, patch: Partial<RoomRequestState>) => {
    const row = (await store.get<RoomRequestState>('request', id))!
    await putRoomDocument(store, 'request', id, room.id, { ...row.value, ...patch }, row)
  }
  const reply = (id: string, rootRequestId: string, patch: Partial<RoomMessage> = {}) =>
    putRoomDocument(store, 'message', id, room.id, {
      ...RoomMessageSchema.parse({ id, roomId: room.id, messageSeq: 1, authorKind: 'member',
        authorMemberId: member.id, authorLabelSnapshot: 'Bot', body: id, mentionMemberIds: [],
        attachmentIds: [], bodyRevision: 0, status: 'final', createdAt: new Date().toISOString() }),
      rootRequestId, ...patch
    }, null)
  const publishWakeReply = async (requestId: string, text: string) => {
    const runId = 'wake-run-' + requestId
    const now = new Date().toISOString()
    const id = roomRunSegmentMessageId(runId, 'final-reply')
    await putRoomDocument(store, 'room_run', runId, room.id, RoomRunRecordSchema.parse({
      id: runId, roomId: room.id, memberId: member.id, memberLabel: 'Bot', phase: 'conversation',
      attempt: 1, rootRequestId: requestId, requestId, clientRequestId: runId, turnId: 'wake-turn',
      threadId: 'conv-thread', input: '', status: 'running', createdAt: now, updatedAt: now
    }), null)
    await service.publishSegment(room.id, { messageId: id, runId, itemId: 'final-reply', body: text,
      status: 'final', deliveryPhase: 'final', memberId: member.id, createdAt: now })
    return id
  }
  const schedule = async (id: string, fireAt: string, options: Partial<Parameters<typeof createRoomReminder>[1]> = {}) => {
    if (!await store.get('agent_identity', 'agent-1')) {
      await store.commit({ requestId: 'fixture-agent', checks: [{ kind: 'agent_identity', id: 'agent-1', expectedRevision: null }], puts: [{ kind: 'agent_identity', id: 'agent-1', value: { id: 'agent-1' } }] })
    }
    return createRoomReminder(store, { clientRequestId: id, roomId: room.id, participantAgentId: 'agent-1',
      memberId: member.id, note: 'Desktop reminder note', fireAt, chainDepth: 0, createdByRunId: 'run-1',
      clientSurface: 'im', imConnectionId: 'connection-1', ...options })
  }
  const tick = (now: string) => fireDueRoomReminders(rooms.deps, service, now)
  const reopenStore = async () => {
    await store.close()
    store = new SqliteRoomStore({ path })
    service = new RoomService(store, () => {})
    Object.assign(rooms, { service, deps: { ...rooms.deps, store } })
  }
  return { get store() { return store }, get service() { return service }, room, call, connect, send,
    approvals, inputs, threads, delivery, connectSecond, updateRequest, reply, publishWakeReply, schedule, tick, reopenStore }
}

describe('private Agent IM runtime boundary', () => {
  it('does not add an external messaging connection to a Gmail-sensitive conversation', async () => {
    const f = await fixture()
    bindGmailThreadDataProtection(f.threads, { hasGoogleData: async (id) => id === 'room:private-room',
      captureModelSharingFence: () => () => undefined,
      markGoogleData: async () => {}, status: async () => ({ configured: true, connected: true,
        reconnectRequired: false, scopes: [], allowModelSharing: true }) })
    await expect(f.connect()).rejects.toThrow('contains Gmail data')
    expect(await f.store.list('agent_im_connection')).toEqual([])
  })

  it('blocks legacy external IM delivery when a conversation already contains Gmail data', async () => {
    const f = await fixture()
    await f.connect()
    bindGmailThreadDataProtection(f.threads, { hasGoogleData: async (id) => id === 'room:private-room',
      captureModelSharingFence: () => () => undefined,
      markGoogleData: async () => {}, status: async () => ({ configured: true, connected: true,
        reconnectRequired: false, scopes: [], allowModelSharing: true }) })
    await expect(f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=0'))
      .rejects.toThrow('cannot be delivered')
  })
  it('binds the existing private identity without creating another Agent or conversation', async () => {
    const f = await fixture()
    expect(await f.call('im-cards/:messageId')).toMatchObject({ agentId: 'agent-1', provider: 'feishu', status: 'requested' })
    await f.connect()
    expect((await f.store.get('agent_im_connection', 'connection-1'))?.value).toMatchObject({ agentId: 'agent-1', roomId: f.room.id, ownerId: 'owner-1' })
    expect(await f.store.list('room')).toHaveLength(1)
    await expect(f.connect()).resolves.toMatchObject({ connectionId: 'connection-1' })
    await expect(f.call('im-cards/:messageId/complete', { connectionId: 'connection-1', ownerId: 'attacker' })).rejects.toThrow('identity changed')
  })
  it('rejects unknown sender, unpaired and disconnected commands', async () => {
    const f = await fixture()
    await expect(f.send()).rejects.toThrow('not found')
    await f.connect()
    await expect(f.send({ senderId: 'attacker' })).rejects.toThrow('verified connection owner')
    await f.call('im-connections/:connectionId/disconnect', {})
    await expect(f.send()).rejects.toThrow('disconnected')
    expect(await f.store.list('request')).toHaveLength(0)
  })
  it('durably deduplicates exact provider event identity and preserves IM surface', async () => {
    const f = await fixture(); await f.connect()
    const first = await f.send() as { requestId: string }
    expect(await f.send()).toEqual(first)
    const request = (await f.store.get<RoomRequestState>('request', first.requestId))!.value
    expect(request).toMatchObject({ roomId: f.room.id, clientSurface: 'im', imConnectionId: 'connection-1', privateProtocol: 'direct-v1' })
    expect(request.roomSnapshot.members[0].participantAgentId).toBe('agent-1')
    expect(await f.store.list('request')).toHaveLength(1)
    await expect(f.send({ text: 'changed replay' })).rejects.toThrow()
  })
  it('refuses a skipped card and archived Agent instead of expanding access', async () => {
    const f = await fixture()
    await setRoomAppConnectionStatus(f.store, f.room.id, 'card-1', 'skipped')
    await expect(f.connect()).rejects.toThrow('already resolved')
  })
  it('keeps GUI-only topics and other connection replies out of remote delivery', async () => {
    const f = await fixture(); await f.connect()
    const own = await f.send() as { requestId: string }
    const now = new Date().toISOString()
    for (const [id, root] of [['im-reply', own.requestId], ['private-gui', 'gui-request']] as const) {
      await putRoomDocument(f.store, 'message', id, f.room.id, RoomMessageSchema.parse({ id, roomId: f.room.id,
        rootRequestId: root, authorKind: 'member', authorMemberId: 'agent-member', authorLabelSnapshot: 'Bot',
        messageSeq: 1, mentionMemberIds: [], attachmentIds: [], body: id, bodyRevision: 0, status: 'final', createdAt: now }), null)
    }
    const result = await f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=0') as { messages: Array<{ id: string }> }
    expect(result.messages.map((message) => message.id)).toEqual(['im-reply'])
  })
  it('isolates two IM connections sharing a private room, including later background results', async () => {
    const f = await fixture(); await f.connect()
    const first = await f.send() as { requestId: string }
    await f.connectSecond()
    const second = await f.call('im-connections/:connectionId/messages', { senderId: 'owner-2', chatId: 'dm-2', messageId: 'event-2', text: 'Second task' }, { connectionId: 'connection-2' }) as { requestId: string }
    const gui = await f.service.send(f.room.id, { clientRequestId: 'gui-only', body: 'Private desktop task' })
    const now = new Date().toISOString()
    for (const [id, root] of [['first-reply', first.requestId], ['second-reply', second.requestId], ['gui-reply', gui.requestId]] as const) {
      await putRoomDocument(f.store, 'message', id, f.room.id, RoomMessageSchema.parse({ id, roomId: f.room.id, rootRequestId: root,
        messageSeq: 1, authorKind: 'member', authorLabelSnapshot: 'Bot', mentionMemberIds: [], attachmentIds: [],
        body: id, bodyRevision: 0, status: 'final', createdAt: now }), null)
    }
    const page = await f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=0') as { messages: Array<{ id: string }>; cursor: number }
    expect(page.messages.map((item) => item.id)).toEqual(['first-reply'])
    const other = await f.call('im-connections/:connectionId/delivery', undefined, { connectionId: 'connection-2' }, '?cursor=0') as typeof page
    expect(other.messages.map((item) => item.id)).toEqual(['second-reply'])
    await putRoomDocument(f.store, 'message', 'background-result', f.room.id, RoomMessageSchema.parse({ id: 'background-result', roomId: f.room.id,
      rootRequestId: first.requestId, sourceRequestId: 'later-continuation', messageSeq: 1, authorKind: 'member', authorLabelSnapshot: 'Bot',
      mentionMemberIds: [], attachmentIds: [], body: 'Worker finished later', bodyRevision: 0, status: 'final', createdAt: now }), null)
    const later = await f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=' + page.cursor) as typeof page
    expect(later.messages.map((item) => item.id)).toEqual(['background-result'])
  })

  it('preserves phases across polls and does not return progress after a final result', async () => {
    const f = await fixture(); await f.connect()
    const { requestId } = await f.send() as { requestId: string }
    await f.reply('first-start', requestId, { deliveryPhase: 'start' })
    await f.reply('first-progress', requestId, { deliveryPhase: 'progress' })
    await f.reply('stale-start', requestId, { deliveryPhase: 'start' })
    await f.reply('streaming', requestId, { status: 'streaming', deliveryPhase: 'final' })
    await f.reply('first-final', requestId, { deliveryPhase: 'final' })
    const page = await f.delivery()
    expect(page.messages.map(({ id, phase }) => [id, phase])).toEqual([
      ['first-start', 'start'], ['first-progress', 'progress'], ['first-final', 'final']
    ])
    await f.reply('late-progress', requestId, { deliveryPhase: 'progress' })
    await f.reply('late-result', requestId)
    const later = await f.delivery(page.cursor)
    expect(later.messages.map(({ id, phase, reminder }) => [id, phase, reminder])).toEqual([
      ['late-result', 'final', undefined]
    ])
    expect(later.cursor).toBeGreaterThan(page.cursor)
  })

  it('returns only opaque attention IDs for the matching IM turn and never treats an IM reply as approval', async () => {
    const f = await fixture(); await f.connect(); await f.connectSecond()
    const { requestId } = await f.send() as { requestId: string }
    await f.updateRequest(requestId, { threadId: 'conv-thread', turnId: 'turn-1', status: 'needs_input' })
    const approvals = [{ id: 'mine', turnId: 'turn-1', detail: 'sensitive approval detail' }, { id: 'gui', turnId: 'gui-turn' }]
    f.approvals.pending.mockImplementation((id) => id === 'conv-thread' ? approvals : [])
    f.inputs.pending.mockImplementation((id) => id === 'conv-thread' ? [{ id: 'input-1', turnId: 'turn-1' }] : [])
    const page = await f.delivery()
    expect(page.messages).toEqual([])
    expect(page.attention).toEqual(['approval:mine', 'input:input-1', 'request:' + requestId])
    expect((await f.delivery(0, 'connection-2')).attention).toEqual([])
    expect(await f.send({ messageId: 'event-agree', text: '同意' })).not.toMatchObject({ requestId })
    expect((await f.delivery(page.cursor)).attention).toEqual(page.attention)
  })

  it('keeps Gmail-sensitive continuation output and attention on the desktop even when the root is not sensitive', async () => {
    const f = await fixture(); await f.connect()
    const { requestId } = await f.send() as { requestId: string }
    const root = (await f.store.get<RoomRequestState>('request', requestId))!.value
    await putRoomDocument(f.store, 'request', 'private-continuation', f.room.id, { ...root, id: 'private-continuation',
      threadId: 'sensitive-thread', turnId: 'sensitive-turn', status: 'needs_input' }, null)
    bindGmailThreadDataProtection(f.threads, { hasGoogleData: async (id) => id === 'thread:sensitive-thread',
      captureModelSharingFence: () => () => undefined,
      markGoogleData: async () => {}, status: async () => ({ configured: true, connected: true,
        reconnectRequired: false, scopes: [], allowModelSharing: true }) })
    f.approvals.pending.mockReturnValue([{ id: 'private-approval', turnId: 'sensitive-turn' }])
    await f.reply('safe-reply', requestId)
    await f.reply('private-result', requestId, { sourceRequestId: 'private-continuation' })
    const page = await f.delivery()
    expect(page.messages.map(({ id }) => id)).toEqual(['safe-reply'])
    expect(page.attention).toEqual([])
  })

  it('delivers each committed reminder occurrence only to its original connection after reopening SQLite', async () => {
    const f = await fixture(); await f.connect(); await f.connectSecond()
    const firstTime = Date.now() - 7200_000
    const now = new Date(firstTime).toISOString()
    const reminder = await f.schedule('weekly-report', now, { timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 3600 } })
    expect((await f.tick(now)).fired).toBe(1)
    const first = await readRoomReminder(f.store, f.room.id, reminder.reminderId)
    const firstReply = await f.publishWakeReply(first.firedRequestId!, 'First reminder result')
    const firstPage = await f.delivery()
    expect(firstPage.messages).toMatchObject([{ id: firstReply, phase: 'final', reminder: true }])
    await f.reopenStore()
    const later = new Date(firstTime + 3600_000).toISOString()
    expect((await f.tick(later)).fired).toBe(1)
    expect((await f.tick(later)).fired).toBe(0)
    const second = await readRoomReminder(f.store, f.room.id, reminder.reminderId)
    expect(second).toMatchObject({ occurrence: 2, firedRequestId: first.firedRequestId + ':1' })
    const secondReply = await f.publishWakeReply(second.firedRequestId!, 'Second reminder result')
    const secondPage = await f.delivery(firstPage.cursor)
    expect(secondPage.messages).toMatchObject([{ id: secondReply, phase: 'final', reminder: true }])
    expect((await f.delivery(secondPage.cursor)).messages).toEqual([])
    expect((await f.delivery(0, 'connection-2')).messages).toEqual([])
    expect((await f.delivery()).messages.map(({ id }) => id)).toEqual([firstReply, secondReply])
  })

  it.each(['cancelled', 'expired', 'too late', 'gui-only', 'duplicate'] as const)(
    'keeps a %s reminder result off IM', async (scenario) => {
      const f = await fixture(); await f.connect()
      const at = Date.now() - 1000
      const now = new Date(at).toISOString()
      const expiry = at + 120_000
      const reminder = await f.schedule('test-reminder', now, {
        ...(scenario === 'cancelled' ? { timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 3600 } } : {}),
        ...(scenario === 'expired' ? { expiresAt: new Date(expiry).toISOString() } : {}),
        ...(scenario === 'gui-only' ? { clientSurface: 'gui', imConnectionId: undefined } : {})
      })
      expect((await f.tick(now)).fired).toBe(1)
      const fired = await readRoomReminder(f.store, f.room.id, reminder.reminderId)
      let rootId = fired.firedRequestId!
      if (scenario === 'cancelled') await cancelRoomReminder(f.store, f.room.id, reminder.reminderId,
        { clientRequestId: 'cancel-wake', reason: 'user_cancelled' })
      if (scenario === 'expired') vi.spyOn(Date, 'now').mockReturnValue(expiry)
      if (scenario === 'too late') vi.spyOn(Date, 'now').mockReturnValue(at + (ROOM_REMINDER_LIMITS.maxLatenessSec + 1) * 1000)
      if (scenario === 'duplicate') {
        const wake = (await f.store.get<RoomRequestState>('request', rootId))!.value
        rootId = 'duplicate-wake'
        await putRoomDocument(f.store, 'request', rootId, f.room.id, { ...wake, id: rootId, rootRequestId: rootId }, null)
      }
      await f.updateRequest(rootId, { status: 'needs_input' })
      await f.reply('desktop-result', rootId)
      expect(await f.delivery()).toMatchObject({ messages: [], attention: [] })
      expect((await f.store.get<RoomMessage>('message', 'desktop-result'))?.value.body).toBe('desktop-result')
    })

  it('rejects polling a disconnected origin after reopening SQLite and never redirects a late reminder', async () => {
    const f = await fixture(); await f.connect()
    const now = new Date().toISOString()
    const reminder = await f.schedule('disconnected-reminder', now)
    await f.call('im-connections/:connectionId/disconnect', {})
    await f.reopenStore()
    await f.connectSecond()
    expect((await f.tick(now)).fired).toBe(1)
    const fired = await readRoomReminder(f.store, f.room.id, reminder.reminderId)
    await f.reply('offline-result', fired.firedRequestId!)
    await expect(f.delivery()).rejects.toThrow('disconnected')
    expect((await f.delivery(0, 'connection-2')).messages).toEqual([])
    expect((await f.store.get<RoomMessage>('message', 'offline-result'))?.value.body).toBe('offline-result')
  })

  it('announces native connection and task cards without exporting control data', async () => {
    const f = await fixture(); await f.connect()
    const sent = await f.send() as { requestId: string }
    await putRoomDocument(f.store, 'message', 'remote-card', f.room.id, RoomMessageSchema.parse({ id: 'remote-card', roomId: f.room.id,
      rootRequestId: sent.requestId, messageSeq: 1, authorKind: 'member', authorLabelSnapshot: 'Bot', mentionMemberIds: [], attachmentIds: [],
      body: 'Internal card detail', presentationKind: 'app_connection', appConnection: { serverId: 'im.weixin', status: 'requested', resumed: false },
      bodyRevision: 0, status: 'final', createdAt: new Date().toISOString() }), null)
    const result = await f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=0') as { messages: Array<{ text: string }> }
    expect(result.messages[0].text).toContain('Open Kun')
    expect(result.messages[0].text).not.toContain('Internal card detail')
  })

  it('reports scan pagination separately from the filtered output count', async () => {
    const f = await fixture(); await f.connect()
    const now = new Date().toISOString()
    for (let i = 0; i < 105; i++) await putRoomDocument(f.store, 'message', 'unrelated-' + i, f.room.id,
      RoomMessageSchema.parse({ id: 'unrelated-' + i, roomId: f.room.id, authorKind: 'user', authorLabelSnapshot: 'You',
        messageSeq: 1, mentionMemberIds: [], attachmentIds: [], body: 'private local text', bodyRevision: 0, status: 'final', createdAt: now }), null)
    const first = await f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=0') as { hasMore: boolean; cursor: number; messages: unknown[] }
    expect(first).toMatchObject({ hasMore: true, messages: [] })
    expect(first.cursor).toBeGreaterThan(0)
    const next = await f.call('im-connections/:connectionId/delivery', undefined, {}, '?cursor=' + first.cursor)
    expect(next).toMatchObject({ hasMore: false, messages: [] })
  })
})

it('rejects unverified owners and caller-provided paths before IM knowledge lookup', async () => {
  const f = await fixture()
  await f.connect()
  const path = 'im-connections/:connectionId/knowledge'
  const data = { query: 'question', senderId: 'owner-1', mountIds: ['a'.repeat(64)] }
  await expect(f.call(path, { ...data, senderId: 'other' })).rejects.toThrow()
  await expect(f.call(path, { ...data, root: '/tmp' })).rejects.toThrow()
  await expect(f.call(path, data)).rejects.toThrow()
  expect(await f.call('im-connections/:connectionId/libraries')).toEqual({ libraries: [] })
})

describe('direct header IM pairing without a prior proposal message', () => {
  it.each(['weixin', 'feishu', 'telegram'] as const)('pairs %s directly, exchanges messages, prevents card reuse, and supports disconnect', async (provider) => {
    const f = await fixture()
    const cardId = `direct_${provider}_11111111-2222-3333-4444-555555555555`
    const connectionId = `conn-${provider}`
    expect(await f.call('im-cards/:messageId', undefined, { messageId: cardId })).toEqual({
      agentId: 'agent-1', name: 'Bot', provider, status: 'requested'
    })
    const binding = { connectionId, ownerId: 'owner-direct', agentId: 'agent-1' }
    await expect(f.call('im-cards/:messageId/complete', { ...binding, agentId: 'other-agent' }, { messageId: cardId }))
      .rejects.toThrow('identity changed')
    const completed = await f.call('im-cards/:messageId/complete', binding, { messageId: cardId })
    expect(completed).toEqual({ connectionId })
    expect(await f.call('im-cards/:messageId', undefined, { messageId: cardId })).toMatchObject({ status: 'connected', provider })
    // Idempotent retry for the same connectionId succeeds; a second connectionId for the same direct card fails closed.
    expect(await f.call('im-cards/:messageId/complete', binding, { messageId: cardId })).toEqual({ connectionId })
    await expect(f.call('im-cards/:messageId/complete', { ...binding, connectionId: 'other-conn' }, { messageId: cardId }))
      .rejects.toThrow('already resolved')
    const sent = await f.call('im-connections/:connectionId/messages', {
      senderId: 'owner-direct', chatId: 'chat-direct', messageId: 'msg-1', text: 'Hello from phone'
    }, { connectionId }) as { requestId: string }
    await f.reply('reply-direct', sent.requestId)
    expect((await f.delivery(0, connectionId)).messages.map((m) => m.text)).toEqual(['reply-direct'])
    await f.call('im-connections/:connectionId/disconnect', {}, { connectionId })
    await expect(f.delivery(0, connectionId)).rejects.toThrow('disconnected')
  })

  it('rejects malformed direct card identifiers and Gmail-sensitive rooms', async () => {
    const f = await fixture()
    await expect(f.call('im-cards/:messageId', undefined, { messageId: 'direct_unknown_11111111-2222-3333-4444-555555555555' }))
      .rejects.toThrow('app connection card not found')
    const cardId = 'direct_telegram_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    bindGmailThreadDataProtection(f.threads, {
      hasGoogleData: async (scope) => scope === `room:${f.room.id}`,
      markGoogleData: async () => {},
      status: async () => ({ configured: true, connected: true, reconnectRequired: false, scopes: [], allowModelSharing: false }),
      captureModelSharingFence: () => () => undefined
    })
    await expect(f.call('im-cards/:messageId', undefined, { messageId: cardId })).rejects.toThrow('Gmail')
    await expect(f.call('im-cards/:messageId/complete', { connectionId: 'conn-tg', ownerId: 'owner-1' }, { messageId: cardId }))
      .rejects.toThrow('Gmail')
  })
})
