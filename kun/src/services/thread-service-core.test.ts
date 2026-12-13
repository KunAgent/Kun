import { describe, expect, it } from 'vitest'
import { TurnSchema, type Turn } from '../contracts/turns.js'
import { cloneTurnForFork, cloneTurnForThread } from './thread-service-core.js'

function makeInFlightTurn(overrides: Partial<Turn> = {}): Turn {
  return TurnSchema.parse({
    id: 'turn_1',
    threadId: 'thr_parent',
    status: 'running',
    admissionPending: true,
    prompt: 'hello parallel branch',
    createdAt: '2026-12-08T12:00:00.000Z',
    items: [
      {
        id: 'item_user',
        threadId: 'thr_parent',
        turnId: 'turn_1',
        role: 'user',
        kind: 'user_message',
        status: 'completed',
        createdAt: '2026-12-08T12:00:00.000Z',
        updatedAt: '2026-12-08T12:00:00.000Z',
        text: 'hello parallel branch'
      },
      {
        id: 'item_assistant',
        threadId: 'thr_parent',
        turnId: 'turn_1',
        role: 'assistant',
        kind: 'assistant_text',
        status: 'running',
        createdAt: '2026-12-08T12:00:01.000Z',
        updatedAt: '2026-12-08T12:00:01.000Z',
        text: 'partial output'
      }
    ],
    ...overrides
  })
}

describe('fork turn cloning strips admissionPending', () => {
  const now = '2026-12-08T12:00:05.000Z'

  it('finalizes in-flight fork turns as completed without admissionPending', () => {
    const cloned = cloneTurnForFork(makeInFlightTurn(), 'thr_fork', now, { relation: 'fork' })
    expect(cloned.threadId).toBe('thr_fork')
    expect(cloned.status).toBe('completed')
    expect(cloned.finishedAt).toBe(now)
    expect('admissionPending' in cloned).toBe(false)
    expect(cloned.items.map((item) => item.kind)).toEqual(['user_message', 'assistant_text'])
    expect(cloned.items[1]?.status).toBe('completed')
  })

  it('finalizes in-flight side and task turns as aborted with only the user prompt and no admissionPending', () => {
    for (const relation of ['side', 'task'] as const) {
      const cloned = cloneTurnForFork(makeInFlightTurn({ status: 'queued' }), `thr_${relation}`, now, { relation })
      expect(cloned.threadId).toBe(`thr_${relation}`)
      expect(cloned.status).toBe('aborted')
      expect(cloned.finishedAt).toBe(now)
      expect('admissionPending' in cloned).toBe(false)
      expect(cloned.items.map((item) => item.kind)).toEqual(['user_message'])
    }
  })

  it('clears admissionPending when cloning a turn directly for another thread', () => {
    const cloned = cloneTurnForThread(makeInFlightTurn({ status: 'queued' }), 'thr_copy', now)
    expect(cloned.status).toBe('completed')
    expect('admissionPending' in cloned).toBe(false)
  })
})
