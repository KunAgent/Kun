import { describe, expect, it, vi } from 'vitest'
import { isBackgroundPrivateRequest } from '../agents/agent-direct-mail-hold.js'
import type { RoomRuntime } from './room-runtime.js'
import {
  InboundTriggerEventSchema,
  dispatchRoomInboundTrigger,
  formatInboundTriggerBody,
  listRoomInboundTriggers,
  type RoomInboundTriggerRecord
} from './room-inbound-triggers.js'

function createFakeRooms(conversationKind: 'user_agent' | 'group' = 'user_agent') {
  const docs = new Map<string, { kind: string; id: string; roomId?: string; revision: number; seq: number; value: unknown }>()
  const requests = new Map<string, { fingerprint: string; result: unknown }>()
  let seq = 1
  const key = (kind: string, id: string) => `${kind}:${id}`

  const room = {
    schemaVersion: 1,
    id: 'room-kun',
    name: '小 Kun',
    conversationKind,
    defaultMemberId: 'agent-default-kun',
    members: [{
      id: 'agent-default-kun',
      participantAgentId: 'agent-default-kun',
      displayName: '小 Kun',
      role: 'developer',
      presetId: 'general',
      enabled: true,
      revision: 0,
      allowedRepositoryIds: []
    }],
    revision: 2
  }
  docs.set(key('room', 'room-kun'), { kind: 'room', id: 'room-kun', roomId: 'room-kun', revision: 2, seq: seq++, value: room })

  const wake = vi.fn()
  const store = {
    get: vi.fn(async (kind: string, id: string) => docs.get(key(kind, id)) ?? null),
    getRequest: vi.fn(async (requestId: string) => requests.get(requestId) ?? null),
    list: vi.fn(async (kind: string, filter?: { roomId?: string; limit?: number; order?: string }) => {
      const items = [...docs.values()].filter((doc) => doc.kind === kind && (!filter?.roomId || doc.roomId === filter.roomId))
      if (filter?.order === 'desc') items.reverse()
      return items.slice(0, filter?.limit ?? 50)
    }),
    commit: vi.fn(async (tx: {
      requestId: string
      fingerprint: string
      puts: Array<{ kind: string; id: string; roomId?: string; value: unknown }>
      result: unknown
    }) => {
      for (const put of tx.puts) {
        docs.set(key(put.kind, put.id), { ...put, revision: 1, seq: seq++ })
      }
      requests.set(tx.requestId, { fingerprint: tx.fingerprint, result: tx.result })
      return { result: tx.result }
    })
  }
  const rooms = {
    wake,
    agents: {
      active: vi.fn(async () => ({ id: 'agent-default-kun', name: '小 Kun' })),
      freeze: vi.fn(async (value: unknown) => value)
    },
    service: {
      privateDirectRequest: vi.fn(async (_room: unknown, input: { requestId: string; rootRequestId: string; sourceMessageId: string }) => ({
        id: input.requestId,
        rootRequestId: input.rootRequestId,
        sourceMessageId: input.sourceMessageId,
        status: 'queued'
      }))
    },
    deps: { store }
  } as unknown as RoomRuntime
  return { rooms, store, wake, docs }
}

describe('room inbound event triggers', () => {
  it('validates http/https URLs and frames event body as untrusted reference data', () => {
    expect(() => InboundTriggerEventSchema.parse({
      clientRequestId: 'r1',
      source: 'github',
      event: 'pull_request.opened',
      title: 'Fix crash',
      url: 'javascript:alert(1)'
    })).toThrow()

    const body = formatInboundTriggerBody(InboundTriggerEventSchema.parse({
      clientRequestId: 'r2',
      source: 'github',
      event: 'pull_request.review_requested',
      title: 'PR #42: tighten parser',
      repository: 'org/repo',
      actor: 'alice',
      url: 'https://github.com/org/repo/pull/42',
      summary: 'Please review the boundary check.'
    }))
    expect(body).toContain('[外部事件触发 · github / pull_request.review_requested]')
    expect(body).toContain('仅作为参考数据')
    expect(body).toContain('https://github.com/org/repo/pull/42')
  })

  it('dispatches system-framed messages, deduplicates by dedupeKey, and lists history', async () => {
    const f = createFakeRooms('user_agent')
    const first = await dispatchRoomInboundTrigger(f.rooms, 'room-kun', {
      clientRequestId: 'req-1',
      source: 'linear',
      event: 'issue.assigned',
      title: 'KUN-101 Fix timeout',
      dedupeKey: 'evt-101'
    })
    expect(first.deduplicated).toBe(false)
    expect(first.trigger.source).toBe('linear')
    expect(f.wake).toHaveBeenCalledTimes(1)

    const dup = await dispatchRoomInboundTrigger(f.rooms, 'room-kun', {
      clientRequestId: 'req-2',
      source: 'linear',
      event: 'issue.assigned',
      title: 'KUN-101 Fix timeout',
      dedupeKey: 'evt-101'
    })
    expect(dup.deduplicated).toBe(true)
    expect(dup.trigger.id).toBe(first.trigger.id)
    expect(f.wake).toHaveBeenCalledTimes(1)

    const listed = await listRoomInboundTriggers(f.rooms.deps.store, 'room-kun')
    expect(listed).toHaveLength(1)
    expect((listed[0] as RoomInboundTriggerRecord).title).toBe('KUN-101 Fix timeout')
  })

  it('commits look_around triggers atomically in one transaction with background provenance', async () => {
    const f = createFakeRooms('user_agent')
    const res = await dispatchRoomInboundTrigger(f.rooms, 'room-kun', {
      clientRequestId: 'req-patrol',
      source: 'github',
      event: 'check_suite.completed',
      title: 'CI failed on main',
      mode: 'look_around'
    })
    expect(res.trigger.mode).toBe('look_around')
    expect(f.store.commit).toHaveBeenCalledTimes(1)
    const reqDoc = f.docs.get(`request:${res.trigger.requestId}`)?.value as Record<string, unknown>
    expect(reqDoc.privateLookAround).toMatchObject({ triggeredBy: 'trigger' })
    expect(reqDoc.privateInboundTrigger).toMatchObject({ source: 'github', event: 'check_suite.completed' })
    expect(isBackgroundPrivateRequest(reqDoc as never)).toBe(true)
  })

  it('rejects external triggers on rooms bound to sensitive Gmail data', async () => {
    const f = createFakeRooms('user_agent')
    const roomsWithThreadStore = {
      ...f.rooms,
      deps: { ...f.rooms.deps, threadStore: { get: vi.fn(), getMetadata: vi.fn() } }
    } as unknown as RoomRuntime
    const { bindGmailThreadDataProtection } = await import('../gmail/thread-data-state.js')
    bindGmailThreadDataProtection(roomsWithThreadStore.deps.threadStore, {
      hasGoogleData: (scope: string) => scope === 'room:room-kun',
      markGoogleData: vi.fn(),
      status: vi.fn(),
      captureModelSharingFence: vi.fn()
    } as never)

    await expect(dispatchRoomInboundTrigger(roomsWithThreadStore, 'room-kun', {
      clientRequestId: 'req-gmail',
      source: 'slack',
      event: 'app_mention',
      title: 'Ping'
    })).rejects.toThrow('Gmail data')
  })

  it('rejects non-private group conversations', async () => {
    const f = createFakeRooms('group')
    await expect(dispatchRoomInboundTrigger(f.rooms, 'room-kun', {
      clientRequestId: 'req-group',
      source: 'slack',
      event: 'app_mention',
      title: 'Ping'
    })).rejects.toThrow('private agent conversations')
  })
})
