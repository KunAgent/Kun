import { projectNotice } from '../../rooms/room-project-briefs.js'
import { describePersonalImLibrary, queryPersonalImKnowledge } from '../../knowledge/personal-im-knowledge.js'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { RoomRuntime } from '../../rooms/room-runtime.js'
import { RoomIdSchema, type RoomMessage } from '../../contracts/rooms.js'
import { ROOM_REMINDER_LIMITS, type RoomReminder } from '../../contracts/room-reminders.js'
import type { RoomRunRecord } from '../../contracts/room-runs.js'
import type { RoomRequestState } from '../../rooms/room-runtime-types.js'
import { RoomStoreConflictError } from '../../rooms/room-store.js'
import { imConnectionCard, activeImConnection, hasRoomImConnectionForCard, type AgentImConnection } from '../../rooms/room-im-connections.js'
import { dispatchRoomContinuation } from '../../rooms/room-continuation-dispatch.js'
import { reminderFireRequestId } from '../../rooms/room-reminder-execution.js'
import { markRoomAppConnectionResumed, setRoomAppConnectionStatus } from '../../rooms/room-app-connections.js'
import type { RouteContext } from '../router.js'
import { readJsonBody } from '../read-json-body.js'
import { isBoundGmailSensitiveHistory, isBoundGmailSensitiveRoom } from '../../gmail/thread-data-state.js'

type Add = (method: string, path: string, handle: (rooms: RoomRuntime, request: Request, context: RouteContext) => Promise<unknown> | unknown) => void
async function body(request: Request) {
  const result = await readJsonBody(request)
  if (!result.ok) throw new Error('Invalid IM request')
  return result.value
}
const route = '/v1/rooms/:roomId/im-connections/:connectionId'

/** Host-only integration over the same authenticated local runtime boundary; no public provider webhook. */
export function registerRoomImConnectionRoutes(add: Add): void {
  add('GET', '/v1/rooms/:roomId/im-cards/:messageId', async (rooms, _request, { params }) => {
    const messageId = RoomIdSchema.parse(params.messageId)
    const card = await imConnectionCard(rooms, params.roomId, messageId)
    if (card.direct) {
      if (await isBoundGmailSensitiveRoom(rooms.deps.threadStore, params.roomId)) {
        throw new RoomStoreConflictError('Use a separate Agent conversation for messaging; this conversation contains Gmail data')
      }
      const used = await hasRoomImConnectionForCard(rooms.deps.store, params.roomId, messageId)
      return { agentId: card.agentId, name: card.member.displayName, provider: card.provider, status: used ? 'connected' : 'requested' }
    }
    return { agentId: card.agentId, name: card.member.displayName, provider: card.provider,
      status: card.row.value.appConnection!.status }
  })
  add('POST', '/v1/rooms/:roomId/im-cards/:messageId/complete', async (rooms, request, { params }) => {
    const messageId = RoomIdSchema.parse(params.messageId)
    const input = z.object({ connectionId: RoomIdSchema, ownerId: z.string().trim().min(1).max(256),
      agentId: z.string().min(1).max(128).optional() }).strict().parse(await body(request))
    const resolved = await rooms.exclusive(async () => {
      const card = await imConnectionCard(rooms, params.roomId, messageId)
      const gmailSensitive = card.direct
        ? await isBoundGmailSensitiveRoom(rooms.deps.threadStore, params.roomId)
        : await isBoundGmailSensitiveHistory(rooms.deps.threadStore, card.run.value.threadId!) ||
          await isBoundGmailSensitiveRoom(rooms.deps.threadStore, params.roomId)
      if (gmailSensitive) {
        throw new RoomStoreConflictError('Use a separate Agent conversation for messaging; this conversation contains Gmail data')
      }
      if (card.direct && input.agentId !== card.agentId) throw new RoomStoreConflictError('IM connection identity changed')
      const current = await rooms.deps.store.get<AgentImConnection>('agent_im_connection', input.connectionId)
      if (current) {
        if (current.value.cardId !== messageId || current.value.ownerId !== input.ownerId ||
            current.value.roomId !== params.roomId || current.value.provider !== card.provider || current.value.agentId !== card.agentId ||
            !current.value.enabled) throw new RoomStoreConflictError('IM connection identity changed')
      } else {
        if (card.direct) {
          if (await hasRoomImConnectionForCard(rooms.deps.store, params.roomId, messageId)) {
            throw new RoomStoreConflictError('IM card already resolved')
          }
        } else if (card.row.value.appConnection!.status !== 'requested') {
          throw new RoomStoreConflictError('IM card already resolved')
        }
        const value: AgentImConnection = { id: input.connectionId, roomId: params.roomId, agentId: card.agentId,
          cardId: messageId, provider: card.provider, ownerId: input.ownerId, enabled: true, createdAt: new Date().toISOString() }
        await rooms.deps.store.commit({ requestId: 'im-connect:' + input.connectionId,
          checks: [{ kind: 'agent_im_connection', id: input.connectionId, expectedRevision: null }],
          puts: [{ kind: 'agent_im_connection', id: input.connectionId, roomId: params.roomId, value }],
          events: [{ roomId: params.roomId, kind: 'im.connected', payload: { id: input.connectionId, provider: card.provider } }] })
      }
      if (card.direct) return { direct: true as const }
      const message = await setRoomAppConnectionStatus(rooms.deps.store, params.roomId, messageId, 'connected')
      return { direct: false as const, message, card }
    })
    if (resolved.direct) return { connectionId: input.connectionId }
    // The dispatcher acquires the same queue; never invoke it while holding exclusive.
    let { message } = resolved
    const { card } = resolved
    if (!message.appConnection?.resumed) {
      const outcome = await dispatchRoomContinuation(rooms.deps.threadStore, {
        threadId: card.run.value.threadId!, sourceTurnId: card.run.value.turnId!, kind: 'app_connection', key: messageId,
        prompt: `The user connected ${card.provider} to this Agent through official authorization. Only the verified owner can send private messages. The desktop must stay open; approvals and files remain in Kun. Continue the original task without repeating completed actions.` })
      if (outcome === 'queued') message = await rooms.exclusive(() => markRoomAppConnectionResumed(rooms.deps.store, params.roomId, messageId))
    }
    return { message, connectionId: input.connectionId }
  })
  add('POST', route + '/disconnect', async (rooms, _request, { params }) => rooms.exclusive(async () => {
    const row = await rooms.deps.store.get<AgentImConnection>('agent_im_connection', params.connectionId)
    if (!row || row.roomId !== params.roomId) throw new RoomStoreConflictError('IM connection not found')
    if (row.value.enabled) await rooms.deps.store.commit({ requestId: randomUUID(),
      checks: [{ kind: 'agent_im_connection', id: row.id, expectedRevision: row.revision }],
      puts: [{ kind: 'agent_im_connection', id: row.id, roomId: params.roomId,
        value: { ...row.value, enabled: false, disconnectedAt: new Date().toISOString() } }],
      events: [{ roomId: params.roomId, kind: 'im.disconnected', payload: { id: row.id } }] })
    return { disconnected: true }
  }))
  async function sources(rooms: RoomRuntime, roomId: string, connectionId: string, senderId?: string) {
    const { value } = await activeImConnection(rooms, roomId, connectionId)
    const store = rooms.deps.threadStore
    if ((senderId !== undefined && senderId !== value.ownerId) || await isBoundGmailSensitiveRoom(store, roomId)) {
      throw new RoomStoreConflictError('IM sources unavailable')
    }
    const threads = await store.list({ workbenchScope: 'work', limit: 100 })
    const mounts = new Map<string, import('../../contracts/thread-knowledge.js').KnowledgeBaseMount>()
    for (const thread of threads) {
      if (!thread.knowledgeBases?.length || await isBoundGmailSensitiveHistory(store, thread.id)) continue
      const current = await (store.getMetadata?.(thread.id) ?? store.get(thread.id))
      if (!current || current.status === 'archived' || current.status === 'deleted' || current.roomContext) continue
      for (const mount of current.knowledgeBases ?? []) {
        const id = createHash('sha256').update(JSON.stringify([thread.id, mount.id, mount.root])).digest('hex')
        mounts.set(id, mount)
      }
    }
    return mounts
  }
  add('GET', route + '/libraries', async (rooms, _request, { params }) => {
    const mounts = await sources(rooms, params.roomId, params.connectionId)
    const libraries = []
    for (const [id, mount] of mounts) libraries.push({ ...await describePersonalImLibrary(mount, rooms.deps.dataDir), id })
    return { libraries }
  })
  add('POST', route + '/knowledge', async (rooms, request, { params }) => {
    const { senderId, mountIds, query } = z.object({ senderId: z.string().min(1).max(256),
      mountIds: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(8), query: z.string().trim().min(1).max(512) }).strict().parse(await body(request))
    const resolve = async () => {
      const mounts = await sources(rooms, params.roomId, params.connectionId, senderId)
      return mountIds.map(id => {
        const mount = mounts.get(id)
        if (!mount) throw new RoomStoreConflictError('Source unavailable')
        return mount
      })
    }
    const selected = await resolve()
    const answer = await queryPersonalImKnowledge(selected, query, rooms.deps.dataDir, async () => JSON.stringify(await resolve()) === JSON.stringify(selected))
    return { ...answer, citations: answer.citations.map(ref => ({ ...ref, mountId: mountIds[selected.findIndex(m => m.id === ref.mountId)] })) }
  })
  add('POST', route + '/check', async (rooms, request, { params }) => {
    const { senderId } = z.object({ senderId: z.string().min(1).max(256) }).strict().parse(await body(request))
    const { value } = await activeImConnection(rooms, params.roomId, params.connectionId)
    return { active: senderId === value.ownerId && !await isBoundGmailSensitiveRoom(rooms.deps.threadStore, params.roomId) }
  })
  add('POST', route + '/messages', async (rooms, request, { params }) => {
    const input = z.object({ senderId: z.string().min(1).max(256), chatId: z.string().min(1).max(256),
      messageId: z.string().min(1).max(256), text: z.string().trim().min(1).max(16000) }).strict().parse(await body(request))
    return rooms.exclusive(async () => {
      const { value } = await activeImConnection(rooms, params.roomId, params.connectionId)
      if (input.senderId !== value.ownerId) throw new RoomStoreConflictError('Only the verified connection owner can send commands')
      const clientRequestId = 'im-' + createHash('sha256').update(JSON.stringify([value.id, input.senderId, input.chatId, input.messageId])).digest('hex')
      return rooms.service.send(params.roomId, { clientRequestId, body: input.text }, { clientSurface: 'im', imConnectionId: value.id })
    })
  })
  add('GET', route + '/delivery', async (rooms, request, { params }) => rooms.exclusive(async () => {
    const { roomId, connectionId } = params
    const { store, threadStore } = rooms.deps
    const { value: connection } = await activeImConnection(rooms, roomId, connectionId)
    const assertRoomExportable = async () => {
      if (await isBoundGmailSensitiveRoom(threadStore, roomId)) {
        throw new RoomStoreConflictError('Gmail conversation content cannot be delivered to an external messaging service')
      }
    }
    await assertRoomExportable()
    const query = new URL(request.url).searchParams
    const cursor = z.coerce.number().int().nonnegative().parse(query.get('cursor') ?? 0)
    const rows = await store.list<RoomMessage>('message', { roomId, afterSeq: cursor, order: 'asc', limit: 100 })
    const messages: Array<{ id: string; text: string; hasAttachments: boolean; seq: number;
      phase?: RoomMessage['deliveryPhase']; reminder?: boolean }> = []
    const checkedThreads = new Map<string, boolean>()
    const threadExportable = async (id?: string) => {
      if (!id) return true
      if (!checkedThreads.has(id)) checkedThreads.set(id, !await isBoundGmailSensitiveHistory(threadStore, id))
      return checkedThreads.get(id)
    }
    const now = Date.now()
    const readEligibleRoot = async (id: string) => {
      const root = await store.get<RoomRequestState>('request', id)
      // Only replies owed to this IM connection can leave the desktop.
      if (!root || root.roomId !== roomId || root.value.clientSurface !== 'im' ||
          root.value.imConnectionId !== connectionId || !await threadExportable(root.value.threadId)) return undefined
      const wake = root.value.privateReminder
      if (wake) {
        if (id !== reminderFireRequestId(wake) || root.value.cancellationRequested ||
            root.value.status === 'cancelled' || root.value.status === 'stopping') return undefined
        const reminder = await store.get<RoomReminder>('room_reminder', wake.reminderId)
        const age = now - Date.parse(wake.scheduledFor)
        if (!reminder || reminder.roomId !== roomId || reminder.value.participantAgentId !== connection.agentId ||
            reminder.value.clientSurface !== 'im' || reminder.value.imConnectionId !== connectionId ||
            !['fired', 'scheduled'].includes(reminder.value.status) ||
            (reminder.value.occurrence ?? (reminder.value.firedRequestId === id ? 1 : 0)) <= (wake.occurrence ?? 0) ||
            (reminder.value.expiresAt && now >= Date.parse(reminder.value.expiresAt)) ||
            !Number.isFinite(age) || age < 0 || Math.floor(age / 1000) > ROOM_REMINDER_LIMITS.maxLatenessSec) return undefined
      }
      return root
    }
    const roots = new Map<string, ReturnType<typeof readEligibleRoot>>()
    const eligibleRoot = (id: string) => {
      let root = roots.get(id)
      if (!root) roots.set(id, root = readEligibleRoot(id))
      return root
    }
    const messageSourceExportable = async (message: RoomMessage) => {
      if (message.sourceRequestId && message.sourceRequestId !== message.rootRequestId) {
        const source = await store.get<RoomRequestState>('request', message.sourceRequestId)
        if (source && (source.roomId !== roomId || source.value.clientSurface !== 'im' ||
            source.value.imConnectionId !== connectionId || !await threadExportable(source.value.threadId))) return false
      }
      const run = message.originRunId ? await store.get<RoomRunRecord>('room_run', message.originRunId) : null
      return !run || (run.roomId === roomId && await threadExportable(run.value.threadId))
    }
    // Before a nonterminal bubble, check durable earlier messages, not the
    // run's last-phase receipt (which can itself have been overwritten).
    const lastPhase = new Map<string, 'progress' | 'final' | undefined>()
    const phaseOf = (message: RoomMessage) => message.presentationKind ? undefined : message.deliveryPhase ?? 'final'
    const phaseBefore = async (id: string, seq: number) => {
      if (lastPhase.has(id)) return lastPhase.get(id)
      let beforeSeq = seq
      let phase: 'progress' | 'final' | undefined
      for (;;) {
        const previous = await store.list<RoomMessage>('message', { roomId, rootRequestId: id,
          beforeSeq, status: 'final', order: 'desc', limit: 100 })
        for (const { value } of previous) {
          if (value.authorKind !== 'member') continue
          const prior = phaseOf(value)
          if ((prior !== 'final' && prior !== 'progress') || !await messageSourceExportable(value)) continue
          if (prior === 'final') return 'final'
          phase = prior
        }
        if (previous.length < 100) return phase
        beforeSeq = previous.at(-1)!.seq
      }
    }
    for (const entry of rows) {
      const message = entry.value
      const rootId = message.rootRequestId
      if (message.authorKind !== 'member' || message.status !== 'final' || !rootId ||
          message.presentationKind === 'setup' || message.presentationKind === 'reminder') continue
      const root = await eligibleRoot(rootId)
      if (!root || !await messageSourceExportable(message)) continue
      const phase = phaseOf(message)
      if (phase === 'start' || phase === 'progress') {
        const prior = await phaseBefore(rootId, entry.seq)
        if (prior === 'final' || (prior === 'progress' && phase === 'start')) {
          lastPhase.set(rootId, prior)
          continue
        }
        lastPhase.set(rootId, phase === 'progress' ? 'progress' : prior)
      } else if (phase === 'final') lastPhase.set(rootId, 'final')
      const text = message.presentationKind === 'app_connection'
        ? 'Your Agent has a connection request. Open Kun to review it and continue official authorization; no new access has been granted.'
        : message.presentationKind ? 'Your Agent has a task card or decision for you. Open this conversation in Kun to review it.' : message.body
      messages.push({ id: entry.id, text, seq: entry.seq,
        hasAttachments: !message.presentationKind && (message.attachmentIds.length > 0 || Boolean(message.references?.length)),
        ...(phase ? { phase } : {}), ...(root.value.privateReminder ? { reminder: true } : {}) })
    }
    const attention = new Set<string>()
    const requests = await store.list<RoomRequestState>('request', { roomId,
      status: ['pending', 'running', 'needs_input'], limit: 1000 })
    for (const { value: item } of requests) {
      if (item.imConnectionId !== connectionId || item.clientSurface !== 'im' || item.cancellationRequested ||
          !await eligibleRoot(item.rootRequestId ?? item.id) || !await threadExportable(item.threadId)) continue
      if (item.turnId) {
        for (const approval of rooms.deps.approvals.pending(item.threadId)) {
          if (approval.turnId === item.turnId) attention.add('approval:' + approval.id)
        }
        for (const input of rooms.deps.inputs.pending(item.threadId)) {
          if (input.turnId === item.turnId) attention.add('input:' + input.id)
        }
      }
      if (item.status === 'needs_input') attention.add('request:' + item.id)
    }
    await assertRoomExportable()
    const notice = query.get('projectProgress') === '1' ? await projectNotice(rooms.deps, connection) : undefined
    return { messages, cursor: rows.at(-1)?.seq ?? cursor, hasMore: rows.length === 100, attention: [...attention],
      ...(notice ? { projectNotice: notice } : {}) }
  }))
}
