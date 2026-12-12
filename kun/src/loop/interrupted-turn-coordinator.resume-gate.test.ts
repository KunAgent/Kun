import { describe, expect, it, vi } from 'vitest'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { InterruptedTurnCoordinator } from './interrupted-turn-coordinator.js'

const NOW = '2026-10-29T01:00:00.000Z'

async function resume(input: {
  failedTurn?: { mode?: 'plan' | 'agent'; interruptedResume?: { sourceTurnId: string } }
  items: Array<{ turnId: string; kind: string }>
}) {
  const threadStore = new InMemoryThreadStore()
  const thread = createThreadRecord({
    id: 'thr_resume_gate',
    title: 'Resume gate',
    workspace: '/workspace',
    model: 'test-model',
    status: 'idle',
    createdAt: NOW
  })
  await threadStore.upsert({
    ...thread,
    turns: [createTurnRecord({
      id: 'turn_interrupted',
      threadId: thread.id,
      prompt: 'Plan the migration',
      status: 'failed',
      ...input.failedTurn
    })]
  })
  const startTurn = vi.fn(async (_request: unknown, _options?: unknown) => ({ turnId: 'turn_resume' }))
  const coordinator = new InterruptedTurnCoordinator({
    threadStore,
    turns: { startTurn, finishTurn: vi.fn() } as never,
    events: { record: vi.fn(async () => undefined) } as never,
    nowIso: () => NOW,
    nowMs: () => Date.parse(NOW),
    runTurn: vi.fn(async () => 'completed' as const),
    loadSessionItems: async () => input.items as never
  })
  const resumed = await coordinator.resumeInterruptedTurns([
    { threadId: thread.id, turnId: 'turn_interrupted' }
  ])
  coordinator.shutdown()
  return { resumed, startTurn }
}

describe('InterruptedTurnCoordinator resume gate', () => {
  it('resumes an interrupted user turn that left work behind', async () => {
    const { resumed, startTurn } = await resume({
      items: [{ turnId: 'turn_interrupted', kind: 'assistant_text' }]
    })

    expect(resumed).toBe(1)
    const [started] = startTurn.mock.calls[0]! as unknown as [{ request: { interruptedResume?: unknown } }]
    expect(started.request.interruptedResume).toEqual({ sourceTurnId: 'turn_interrupted' })
  })

  it('keeps an interrupted plan in plan mode rather than granting agent tools', async () => {
    const { resumed, startTurn } = await resume({
      failedTurn: { mode: 'plan' },
      items: [{ turnId: 'turn_interrupted', kind: 'assistant_text' }]
    })
    expect(resumed).toBe(1)
    expect(startTurn.mock.calls[0]?.[0]).toMatchObject({ request: { mode: 'plan' } })
  })

  it('skips a turn killed before any assistant or tool output', async () => {
    const { resumed, startTurn } = await resume({
      items: [{ turnId: 'turn_interrupted', kind: 'user_message' }]
    })

    expect(resumed).toBe(0)
    expect(startTurn).not.toHaveBeenCalled()
  })

  it('never chains one auto-resume onto another', async () => {
    const { resumed, startTurn } = await resume({
      failedTurn: { interruptedResume: { sourceTurnId: 'turn_original' } },
      items: [{ turnId: 'turn_interrupted', kind: 'tool_call' }]
    })

    expect(resumed).toBe(0)
    expect(startTurn).not.toHaveBeenCalled()
  })

  it('does not multiply timers on TurnCapacityError or infinitely retry permanent room continuation failures', async () => {
    const { bindRoomContinuationDispatcher } = await import('../rooms/room-continuation-dispatch.js')
    const makeRoomCoordinator = async (dispatchImpl: () => Promise<'queued' | 'ignored'>) => {
      const threadStore = new InMemoryThreadStore()
      const thread = createThreadRecord({
        id: 'thr_room_resume',
        title: 'Room resume',
        workspace: '/workspace',
        model: 'test-model',
        status: 'idle',
        createdAt: NOW,
        roomContext: {
          roomId: 'room-1',
          memberId: 'member-1',
          kind: 'conversation',
          blockedToolNames: [],
          blockedProviderIds: [],
          blockedSkillIds: []
        }
      })
      await threadStore.upsert({
        ...thread,
        turns: [createTurnRecord({
          id: 'turn_interrupted',
          threadId: thread.id,
          prompt: 'Continue room work',
          status: 'failed'
        })]
      })
      const unbind = bindRoomContinuationDispatcher(threadStore, dispatchImpl)
      const timers: Array<{ fn: () => void; delayMs: number; cancelled: boolean }> = []
      const coordinator = new InterruptedTurnCoordinator({
        threadStore,
        turns: { startTurn: vi.fn(), finishTurn: vi.fn() } as never,
        events: { record: vi.fn(async () => undefined) } as never,
        nowIso: () => NOW,
        nowMs: () => Date.parse(NOW),
        runTurn: vi.fn(async () => 'completed' as const),
        loadSessionItems: async () => [{ turnId: 'turn_interrupted', kind: 'assistant_text' }] as never,
        interruptedResume: {
          baseDelayMs: 10,
          maxDelayMs: 160,
          log: vi.fn(),
          setTimer: (fn, delayMs) => {
            const entry = { fn, delayMs, cancelled: false }
            timers.push(entry)
            return { cancel: () => { entry.cancelled = true } }
          }
        }
      })
      return { coordinator, timers, unbind }
    }

    // 1) TurnCapacityError defers once and reschedules with a single backing-off timer (no 2^N storm).
    const cap = await makeRoomCoordinator(async () => {
      const error = new Error('at capacity')
      error.name = 'TurnCapacityError'
      throw error
    })
    try {
      expect(await cap.coordinator.resumeInterruptedTurns([
        { threadId: 'thr_room_resume', turnId: 'turn_interrupted' }
      ])).toBe(0)
      expect(cap.timers).toHaveLength(1)
      expect(cap.timers[0]!.delayMs).toBe(10)
      cap.timers[0]!.cancelled = true
      cap.timers[0]!.fn()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(cap.timers).toHaveLength(2)
      expect(cap.timers[1]!.delayMs).toBe(20)
      expect(cap.timers.filter((t) => !t.cancelled)).toHaveLength(1)
    } finally {
      cap.coordinator.shutdown()
      cap.unbind()
    }

    // 2) Permanent non-capacity error is dropped without scheduling an infinite retry loop.
    const perm = await makeRoomCoordinator(async () => {
      throw new Error('permanent room error')
    })
    try {
      expect(await perm.coordinator.resumeInterruptedTurns([
        { threadId: 'thr_room_resume', turnId: 'turn_interrupted' }
      ])).toBe(0)
      expect(perm.timers).toHaveLength(0)
    } finally {
      perm.coordinator.shutdown()
      perm.unbind()
    }
  })
})
