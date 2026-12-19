import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedThread } from '../agent/types'
import {
  resolvedScheduledActivityForThread,
  sidebarThreadActivity
} from '../components/chat/sidebar-project-selectors'
import { steerableQueuedMessage } from '../components/chat/floating-composer-policy'
import {
  pauseQueuedMessagesForInterrupt,
  reconcileQueuedMessages
} from './queued-message-persistence'
import { createThreadQueueActions } from './chat-store-thread-queue-actions'
import { threadActionSharedState } from './chat-store-thread-actions-support'
import type { ChatState, ChatStoreGet, ChatStoreSet } from './chat-store-types'

const registryMock = vi.hoisted(() => ({
  getProvider: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: registryMock.getProvider
}))

function buildHarness(initial?: Partial<ChatState>): {
  actions: ReturnType<typeof createThreadQueueActions>
  state: ChatState
  persistActiveQueuedMessages: ReturnType<typeof vi.fn>
} {
  let state: ChatState
  state = {
    activeThreadId: 'thr_sched',
    blocks: [],
    busy: false,
    queuedMessages: [],
    refreshThreads: vi.fn(async () => undefined),
    recoverActiveTurn: vi.fn(async () => true),
    ...initial
  } as unknown as ChatState
  const set: ChatStoreSet = (partial) => {
    const update = typeof partial === 'function' ? partial(state) : partial
    Object.assign(state, update)
  }
  const get: ChatStoreGet = () => state
  const persistActiveQueuedMessages = vi.fn()
  const actions = createThreadQueueActions(
    { set, get, sseAbortRef: { current: null } } as never,
    { persistActiveQueuedMessages } as never
  )
  return { actions, state, persistActiveQueuedMessages }
}

beforeEach(() => {
  registryMock.getProvider.mockReset()
  threadActionSharedState.drainingQueuedMessageThreadIds.clear()
  threadActionSharedState.guidingQueuedMessageIds.clear()
  threadActionSharedState.removedQueuedMessageIds.clear()
})

describe('scheduled send queue reconciliation & actions', () => {
  it('keeps scheduled rows in_flight across interrupts and server queueBlocked, and hydrates server-only scheduled turns', () => {
    const localRows = [
      {
        id: 'q-immediate',
        text: 'immediate follow-up',
        clientRequestId: 'req-imm',
        deliveryState: 'in_flight' as const,
        deliveryTurnId: 'turn_imm'
      },
      {
        id: 'q-sched-1',
        text: 'run off-peak job',
        clientRequestId: 'req-sched-1',
        deliveryState: 'in_flight' as const,
        deliveryTurnId: 'turn_sched_1',
        scheduledFor: '2026-12-17T00:35:00.000Z',
        scheduleTimeZone: 'Asia/Shanghai',
        scheduleMissedPolicy: 'pause' as const
      }
    ]

    const afterInterrupt = pauseQueuedMessagesForInterrupt(localRows)
    expect(afterInterrupt[0]!.deliveryState).toBe('paused')
    expect(afterInterrupt[1]!.deliveryState).toBe('in_flight')
    expect(afterInterrupt[1]!.scheduledFor).toBe('2026-12-17T00:35:00.000Z')

    const runtimeSnapshot = Object.assign(
      [
        {
          turnId: 'turn_imm',
          clientRequestId: 'req-imm',
          position: 1,
          queueBlocked: true
        },
        {
          turnId: 'turn_sched_1',
          clientRequestId: 'req-sched-1',
          position: 2,
          scheduledFor: '2026-12-17T00:35:00.000Z',
          scheduleTimeZone: 'Asia/Shanghai',
          scheduleMissedPolicy: 'pause' as const,
          scheduleMissedAt: '2026-12-17T01:00:00.000Z',
          queueBlocked: true
        },
        {
          turnId: 'turn_sched_remote',
          position: 3,
          scheduledFor: '2026-12-17T02:00:00.000Z',
          scheduleTimeZone: 'UTC',
          scheduleMissedPolicy: 'send_immediately' as const,
          prompt: 'second stacked job',
          model: 'deepseek-reasoner',
          mode: 'agent',
          queueBlocked: true
        }
      ],
      { queueBlocked: true as const }
    )

    const reconciled = reconcileQueuedMessages(afterInterrupt, { busy: false }, runtimeSnapshot)
    expect(reconciled).toHaveLength(3)
    expect(reconciled[0]).toMatchObject({ id: 'q-immediate', deliveryState: 'paused' })
    expect(reconciled[1]).toMatchObject({
      id: 'q-sched-1',
      deliveryState: 'in_flight',
      scheduledFor: '2026-12-17T00:35:00.000Z',
      scheduleMissedAt: '2026-12-17T01:00:00.000Z'
    })
    expect(reconciled[2]).toMatchObject({
      id: 'sched-turn_sched_remote',
      text: 'second stacked job',
      deliveryState: 'in_flight',
      deliveryTurnId: 'turn_sched_remote',
      scheduledFor: '2026-12-17T02:00:00.000Z',
      scheduleMissedPolicy: 'send_immediately'
    })
  })

  it('prevents steering or drag-reordering scheduled messages and supports sendNow / reschedule', async () => {
    const updateQueuedTurnSchedule = vi.fn()
      .mockResolvedValueOnce({
        threadId: 'thr_sched',
        turnId: 'turn_sched_1',
        status: 'queued',
        scheduledFor: '2026-12-17T03:00:00.000Z',
        scheduleTimeZone: 'Asia/Shanghai',
        scheduleMissedPolicy: 'send_immediately'
      })
      .mockResolvedValueOnce({
        threadId: 'thr_sched',
        turnId: 'turn_sched_1',
        status: 'running'
      })
    const moveQueuedTurn = vi.fn()
    registryMock.getProvider.mockReturnValue({ updateQueuedTurnSchedule, moveQueuedTurn })

    const schedMessage = {
      id: 'q-sched-1',
      text: 'off-peak task',
      deliveryState: 'in_flight' as const,
      deliveryTurnId: 'turn_sched_1',
      scheduledFor: '2026-12-17T00:35:00.000Z',
      scheduleMissedAt: '2026-12-17T01:00:00.000Z'
    }
    const { actions, state } = buildHarness({
      busy: true,
      currentTurnId: 'turn_active',
      queuedMessages: [
        schedMessage,
        { id: 'q-imm', text: 'immediate', deliveryState: 'in_flight', deliveryTurnId: 'turn_imm' }
      ]
    })

    expect(steerableQueuedMessage(schedMessage, true)).toBeNull()
    await expect(actions.guideQueuedMessage('q-sched-1')).resolves.toBe(false)

    await actions.reorderQueuedMessage('q-sched-1', 'q-imm', 'after')
    expect(moveQueuedTurn).not.toHaveBeenCalled()

    await expect(actions.rescheduleQueuedMessage('q-sched-1', {
      scheduledFor: '2026-12-17T03:00:00.000Z',
      scheduleTimeZone: 'Asia/Shanghai',
      scheduleMissedPolicy: 'send_immediately'
    })).resolves.toBe(true)
    expect(state.queuedMessages[0]).toMatchObject({
      scheduledFor: '2026-12-17T03:00:00.000Z',
      scheduleMissedPolicy: 'send_immediately'
    })
    expect(state.queuedMessages[0]?.scheduleMissedAt).toBeUndefined()

    await expect(actions.sendScheduledMessageNow('q-sched-1')).resolves.toBe(true)
    expect(state.queuedMessages.some((row) => row.id === 'q-sched-1')).toBe(false)
    expect(state.recoverActiveTurn).toHaveBeenCalledWith({ forceTimeline: true })
  })

  it('merges runtime scheduledTurnCount into sidebar scheduled activity across threads', () => {
    const thread: NormalizedThread = {
      id: 'thr_1',
      title: 'Off-peak refactor',
      updatedAt: '2026-12-16T10:00:00.000Z',
      model: 'deepseek-reasoner',
      mode: 'agent',
      status: 'idle',
      scheduledTurnCount: 2,
      nextScheduledTurnAt: '2026-12-17T00:35:00.000Z',
      missedScheduledTurnCount: 1
    }

    const activity = resolvedScheduledActivityForThread(thread)
    expect(activity).toEqual({
      state: 'scheduled',
      taskCount: 2,
      nextRunAt: '2026-12-17T00:35:00.000Z',
      queued: false,
      missedCount: 1
    })

    expect(sidebarThreadActivity(thread, {
      activeThreadId: null,
      busy: false,
      watchTurnCompletion: {},
      unreadThreadIds: {}
    })).toBe('scheduled')

    const combined = resolvedScheduledActivityForThread(thread, {
      thr_1: {
        state: 'scheduled',
        taskCount: 1,
        nextRunAt: '2026-12-17T02:00:00.000Z',
        queued: false
      }
    })
    expect(combined).toEqual({
      state: 'scheduled',
      taskCount: 3,
      nextRunAt: '2026-12-17T00:35:00.000Z',
      queued: false,
      missedCount: 1
    })
  })
})
