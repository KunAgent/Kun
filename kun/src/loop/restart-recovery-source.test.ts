import { describe, expect, it, vi } from 'vitest'
import { hydrateThreadItems, stripThreadItemBodies } from '../adapters/hybrid/hybrid-thread-projection.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { makeAssistantTextItem } from '../domain/item.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { GoalTurnCoordinator } from './goal-turn-coordinator.js'
import { InterruptedTurnCoordinator } from './interrupted-turn-coordinator.js'

const createdAt = '2026-10-10T12:00:00.000Z'
const source = { threadId: 'thread', turnId: 'interrupted' }

function recovery(kind: 'ordinary' | 'goal', missingSource = false) {
  const thread = createThreadRecord({
    id: source.threadId, title: 'Restart', workspace: '/workspace', model: 'test', createdAt,
    ...(kind === 'goal' ? { goal: {
      threadId: source.threadId, objective: 'finish', status: 'active' as const,
      tokensUsed: 0, timeUsedSeconds: 0, createdAt, updatedAt: createdAt
    } } : {})
  })
  if (!missingSource) thread.turns.push(createTurnRecord({
    id: source.turnId, threadId: thread.id, prompt: 'work', status: 'failed', createdAt
  }))
  const items = [makeAssistantTextItem({
    ...source, id: 'progress', text: 'progress', status: 'failed', createdAt
  })]
  const metadata = stripThreadItemBodies(thread)
  const threadStore = new InMemoryThreadStore()
  const getMetadata = vi.spyOn(threadStore, 'getMetadata').mockResolvedValue(metadata)
  const get = vi.spyOn(threadStore, 'get').mockImplementation(async () =>
    hydrateThreadItems(metadata, items, { preserveExistingItemsWhenNoFileItems: false }))
  const upsert = vi.spyOn(threadStore, 'upsert')
  const startTurn = vi.fn().mockResolvedValue({ turnId: 'new_turn' })
  const timers: Array<() => void> = []
  const deps = {
    threadStore,
    turns: { startTurn, finishTurn: vi.fn() },
    events: { record: vi.fn().mockResolvedValue(undefined) },
    nowIso: () => createdAt,
    nowMs: () => Date.parse(createdAt),
    runTurn: vi.fn().mockResolvedValue('completed'),
    loadSessionItems: async () => items,
    interruptedResume: {
      setTimer: (fn: () => void) => {
        timers.push(fn)
        return { cancel: () => undefined }
      }
    }
  }
  const coordinator = kind === 'goal' ? new GoalTurnCoordinator(deps) : new InterruptedTurnCoordinator(deps)
  const resume = () => coordinator instanceof GoalTurnCoordinator
    ? coordinator.resumeInterruptedGoals([source])
    : coordinator.resumeInterruptedTurns([source])
  return { get, getMetadata, items, upsert, startTurn, resume, coordinator, timers }
}

describe.each(['ordinary', 'goal'] as const)('%s restart recovery reads', (kind) => {
  it('prefilters without hydrating the thread and admits the source only once', async () => {
    const h = recovery(kind)
    expect(await h.resume()).toBe(1)
    expect(h.get.mock.calls.length).toBeLessThanOrEqual(3)
    expect(h.startTurn).toHaveBeenCalledOnce()
    expect(h.startTurn).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ expectedLatestFailedTurnId: source.turnId }))
    if (kind === 'ordinary') {
      expect(h.upsert.mock.calls[0]?.[0].turns[0]?.items).toEqual(h.items)
    }
    h.coordinator.shutdown()
  })

  it('still checks a failed source recovered only from messages', async () => {
    const h = recovery(kind, true)
    expect(await h.resume()).toBe(1)
    expect(h.startTurn).toHaveBeenCalledOnce()
    h.coordinator.shutdown()
  })

  it('uses the full history if the metadata prefilter fails', async () => {
    const h = recovery(kind)
    h.getMetadata.mockRejectedValue(new Error('metadata temporarily unavailable'))
    expect(await h.resume()).toBe(1)
    expect(h.startTurn).toHaveBeenCalledOnce()
    h.coordinator.shutdown()
  })

  it.each([
    ['completed', '2026-10-10T12:01:00.000Z'],
    ['running', '2026-10-10T11:59:00.000Z']
  ] as const)('rejects a %s turn visible only in the hydrated history', async (status, at) => {
    const h = recovery(kind)
    h.items.push(makeAssistantTextItem({
      id: 'extra', threadId: source.threadId, turnId: 'other', text: 'more work', status, createdAt: at
    }))
    expect(await h.resume()).toBe(0)
    expect(h.startTurn).not.toHaveBeenCalled()
    expect(h.upsert).not.toHaveBeenCalled()
    h.coordinator.shutdown()
  })
})

it('checks hydrated history again when a capacity retry fires', async () => {
  const h = recovery('ordinary')
  h.startTurn.mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'TurnCapacityError' }))
  expect(await h.resume()).toBe(0)
  expect(h.timers).toHaveLength(1)
  h.items.push(makeAssistantTextItem({
    id: 'newer', threadId: source.threadId, turnId: 'other', text: 'already handled',
    status: 'completed', createdAt: '2026-10-10T12:01:00.000Z'
  }))
  h.timers[0]!()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(h.startTurn).toHaveBeenCalledOnce()
  expect(h.upsert).not.toHaveBeenCalled()
  h.coordinator.shutdown()
})
