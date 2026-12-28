import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadStore } from '../ports/thread-store.js'
import type { TurnService } from '../services/turn-service.js'
import { DetachedChildHandoffCoordinator } from './delegation-detached-handoff.js'
import { ChildRunRecord } from './delegation-runtime-contracts.js'
import { bindRoomContinuationDispatcher } from '../rooms/room-continuation-dispatch.js'
import { DetachedChildHandoffStore } from './detached-child-handoff-store.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('detached child handoff', () => {
  it('bounds restart recovery across parents and drains all notices', async () => {
    const fixture = await createFixture()
    for (let i = 0; i < 12; i++) {
      await fixture.first.prepare(childRecord({ id: `child-${i}`, parentThreadId: `parent-${i}` }))
    }
    const list = fixture.store.list.bind(fixture.store)
    let active = 0
    let peak = 0
    vi.spyOn(fixture.store, 'list').mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      try { return await list() } finally { active-- }
    })
    expect(await fixture.second.replayPending()).toBe(12)
    expect(peak).toBe(4)
    expect(fixture.startTurn).toHaveBeenCalledTimes(12)
    expect(await list()).toEqual([])
  })

  it('replays a durable obligation after coordinator restart', async () => {
    const fixture = await createFixture()
    await fixture.first.prepare(childRecord())
    expect(await fixture.store.list()).toHaveLength(1)

    await expect(fixture.second.replayPending()).resolves.toBe(1)

    expect(fixture.startTurn).toHaveBeenCalledOnce()
    expect(fixture.runTurn).toHaveBeenCalledWith('parent-thread', 'handoff-turn')
    expect(await fixture.store.list()).toEqual([])
  })

  it('keeps the obligation across a running-parent conflict and retries when idle', async () => {
    let status: 'running' | 'idle' = 'running'
    const fixture = await createFixture(() => status)
    await fixture.first.prepare(childRecord())

    await fixture.second.replayPending()
    expect(fixture.startTurn).not.toHaveBeenCalled()
    expect(await fixture.store.list()).toHaveLength(1)
    expect(fixture.second.hasPendingHandoff('parent-thread')).toBe(true)
    expect(fixture.second.hasPendingHandoff('other')).toBe(false)

    status = 'idle'
    await fixture.second.replayPending()
    expect(fixture.second.hasPendingHandoff('parent-thread')).toBe(false)
    expect(fixture.startTurn).toHaveBeenCalledOnce()
    expect(await fixture.store.list()).toEqual([])
  })

  it('retains a room handoff while its owner is starting and acknowledges only after durable queuing', async () => {
    const f = await createFixture()
    vi.mocked(f.threadStore.get).mockResolvedValue({ id: 'parent-thread', status: 'idle',
      roomContext: { kind: 'conversation' }, turns: [] } as never)
    let ready = false
    const dispatch = vi.fn(async () => {
      if (!ready) throw new Error('owner starting')
      return 'queued' as const
    })
    const unbind = bindRoomContinuationDispatcher(f.threadStore, dispatch)
    try {
      await f.first.prepare(childRecord())
      await f.second.replayPending()
      expect(await f.store.list()).toHaveLength(1)
      ready = true
      await f.second.replayPending()
      expect(await f.store.list()).toEqual([])
      expect(f.startTurn).not.toHaveBeenCalled()
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ sourceTurnId: 'parent-turn' }))
    } finally { unbind() }
  })

  it('wakes the parent once for every obligation that waited on it', async () => {
    const fixture = await createFixture()
    await fixture.first.prepare(childRecord())
    await fixture.first.prepare(childRecord({ id: 'child-2', label: 'review', status: 'failed' }))

    await expect(fixture.second.replayPending()).resolves.toBe(2)

    expect(fixture.startTurn).toHaveBeenCalledOnce()
    const request = fixture.startTurn.mock.calls[0][0].request as { prompt: string; displayText: string }
    expect(request.prompt).toContain('<child_id>child-1</child_id>')
    expect(request.prompt).toContain('<child_id>child-2</child_id>')
    expect(request.displayText).toBe('Background subagent research completed\nBackground subagent review failed')
    expect(fixture.runTurn).toHaveBeenCalledOnce()
    expect(await fixture.store.list()).toEqual([])
  })

  it('settles waiting siblings immediately when their parent is cleaned up', async () => {
    const fixture = await createFixture(() => 'idle', 60_000)
    const child = childRecord()
    await fixture.first.prepare(child)
    const list = vi.spyOn(fixture.store, 'list').mockResolvedValue(await fixture.store.list())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pending = Promise.all([fixture.first.deliverRecord(child), fixture.first.deliverRecord(child)])
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)
      list.mockRestore()
      await fixture.first.cleanupParent(child.parentThreadId)
      expect(vi.getTimerCount()).toBe(0)
      await pending
      expect(fixture.startTurn).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      list.mockRestore()
    }
  })

  it('shares one parent turn between siblings that settle inside the merge window', async () => {
    const fixture = await createFixture(() => 'idle', 50)
    const first = childRecord()
    const second = childRecord({ id: 'child-2', label: 'review' })
    await fixture.first.prepare(first)
    const delivering = fixture.first.deliverRecord(first)
    await fixture.first.prepare(second)
    await Promise.all([delivering, fixture.first.deliverRecord(second)])

    expect(fixture.startTurn).toHaveBeenCalledOnce()
    expect(fixture.startTurn.mock.calls[0][0].request.clientRequestId).toMatch(/^child_handoff_batch_/)
    expect(await fixture.store.list()).toEqual([])
  })

  it('leaves ADE workers to the manager worker-notice coordinator', async () => {
    const fixture = await createFixture()
    await expect(fixture.first.prepare(childRecord({ launcher: 'manager-worker' }))).resolves.toBeUndefined()
    expect(await fixture.store.list()).toEqual([])
  })

  it('uses one clientRequestId when ack fails after durable admission', async () => {
    const fixture = await createFixture()
    const originalAck = fixture.store.ack.bind(fixture.store)
    let failAck = true
    fixture.store.ack = async (id: string) => {
      if (failAck) {
        failAck = false
        throw new Error('ack unavailable')
      }
      await originalAck(id)
    }
    await fixture.first.prepare(childRecord())

    await fixture.second.replayPending()
    expect(await fixture.store.list()).toHaveLength(1)
    await fixture.second.replayPending()

    expect(fixture.startTurn).toHaveBeenCalledTimes(2)
    const requestIds = fixture.startTurn.mock.calls.map((call) => call[0].request.clientRequestId)
    expect(new Set(requestIds).size).toBe(1)
    expect(fixture.runTurn).toHaveBeenCalledOnce()
    expect(await fixture.store.list()).toEqual([])
  })
})

async function createFixture(status: () => 'running' | 'idle' = () => 'idle', mergeWindowMs?: number) {
  const root = await mkdtemp(join(tmpdir(), 'kun-child-handoff-'))
  roots.push(root)
  const store = new DetachedChildHandoffStore(root)
  const runTurn = vi.fn(async () => undefined)
  const admitted = new Map<string, { threadId: string; turnId: string }>()
  const startTurn = vi.fn(async (input: {
    threadId: string
    request: { clientRequestId?: string }
  }, options?: { onAdmitted?: (response: { threadId: string; turnId: string }) => void }) => {
    const key = input.request.clientRequestId ?? 'missing'
    const existing = admitted.get(key)
    if (existing) return existing
    const response = { threadId: input.threadId, turnId: 'handoff-turn' }
    admitted.set(key, response)
    options?.onAdmitted?.(response)
    return response
  })
  const threadStore = {
    get: vi.fn(async () => ({
      id: 'parent-thread',
      status: status(),
      turns: []
    }))
  } as unknown as ThreadStore
  const options = {
    store,
    threadStore,
    turns: { startTurn } as unknown as TurnService,
    runTurn: () => runTurn,
    proactiveRetry: () => ({ enabled: true, maxAttempts: 3 }),
    nowIso: () => '2026-08-30T00:00:00.000Z',
    mergeWindowMs
  }
  return {
    threadStore,
    store,
    runTurn,
    startTurn,
    first: new DetachedChildHandoffCoordinator(options),
    second: new DetachedChildHandoffCoordinator(options)
  }
}

function childRecord(overrides: Partial<ChildRunRecord> = {}) {
  return ChildRunRecord.parse({
    id: 'child-1',
    parentThreadId: 'parent-thread',
    parentTurnId: 'parent-turn',
    label: 'research',
    prompt: 'research task',
    status: 'completed',
    detached: true,
    summary: 'done',
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    returnFormat: 'summary',
    createdAt: '2026-08-30T00:00:00.000Z',
    updatedAt: '2026-08-30T00:01:00.000Z',
    ...overrides
  })
}
