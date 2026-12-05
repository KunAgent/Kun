import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { PlanBuildOrchestration } from '../../plan/plan-build'
import type { ConversationTurnProps } from '../chat/message-timeline-conversation-turn'
import { sameConversationTurnProps } from '../chat/message-timeline-turn-equality'
import type { Turn } from '../chat/message-timeline-turns'
import { useWorkbenchTurnActions, type WorkbenchTurnActions } from './useWorkbenchTurnActions'

/**
 * Regressions guarded here:
 * - `WorkbenchContent` re-renders on every streamed token while the plan
 *   controller hands back a new `buildGuiPlan`; the timeline actions must keep
 *   one identity so `MemoMessageTurn` can bail out, and that stability must not
 *   freeze a stale handler.
 * - `sameConversationTurnProps` is the memo boundary itself: it must accept a
 *   freshly-built turn view and reject a changed action identity.
 */

let observed: WorkbenchTurnActions | null = null

function Probe({ actions }: { actions: WorkbenchTurnActions }): null {
  observed = useWorkbenchTurnActions(actions)
  return null
}

function renderActions(actions: WorkbenchTurnActions): ReactTestRenderer {
  let renderer: ReactTestRenderer | undefined
  act(() => {
    renderer = create(createElement(Probe, { actions }))
  })
  return renderer as ReactTestRenderer
}

function turn(
  overrides: Partial<ConversationTurnProps> = {},
  viewportRef: ConversationTurnProps['viewportRef'] = { current: null }
): ConversationTurnProps {
  const timelineTurn: Turn = { turnId: 'turn-1', blocks: [] }
  return {
    turn: timelineTurn,
    isProcessing: false,
    liveReasoning: '',
    live: '',
    viewportRef,
    ...overrides
  } as unknown as ConversationTurnProps
}

describe('useWorkbenchTurnActions', () => {
  it('keeps action identity across a re-render and still dispatches to the newest handler', () => {
    const first = {
      onBuildPlan: vi.fn(),
      onOpenPlan: vi.fn(),
      onOpenChanges: vi.fn(),
      onReviewChanges: vi.fn()
    }
    const renderer = renderActions(first)
    const initial = observed!
    expect(new Set([
      initial.onBuildPlan,
      initial.onOpenPlan,
      initial.onOpenChanges,
      initial.onReviewChanges
    ]).size).toBe(4)

    const second = {
      onBuildPlan: vi.fn(),
      onOpenPlan: vi.fn(),
      onOpenChanges: vi.fn(),
      onReviewChanges: vi.fn()
    }
    act(() => {
      renderer.update(createElement(Probe, { actions: second }))
    })

    expect(observed!.onBuildPlan).toBe(initial.onBuildPlan)
    expect(observed!.onOpenPlan).toBe(initial.onOpenPlan)
    expect(observed!.onOpenChanges).toBe(initial.onOpenChanges)
    expect(observed!.onReviewChanges).toBe(initial.onReviewChanges)

    const orchestration = { target: 'plan' } as unknown as PlanBuildOrchestration
    act(() => {
      observed!.onBuildPlan(orchestration)
      observed!.onOpenChanges()
      observed!.onReviewChanges()
    })
    expect(second.onBuildPlan.mock.calls[0]?.[0]).toBe(orchestration)
    expect(second.onOpenChanges).toHaveBeenCalledTimes(1)
    expect(second.onReviewChanges).toHaveBeenCalledTimes(1)
    expect(first.onBuildPlan).not.toHaveBeenCalled()
    expect(first.onOpenChanges).not.toHaveBeenCalled()

    act(() => renderer.unmount())
  })
})

describe('sameConversationTurnProps', () => {
  it('bails out when only the turn view is rebuilt with the same content', () => {
    const viewportRef = { current: null }
    const base = turn({}, viewportRef)
    expect(sameConversationTurnProps(base, turn({}, viewportRef))).toBe(true)
  })

  it('rejects a changed action identity so a real action swap still renders', () => {
    const viewportRef = { current: null }
    const base = turn({}, viewportRef)
    expect(sameConversationTurnProps(base, { ...base, onBuildPlan: vi.fn() })).toBe(false)
    expect(sameConversationTurnProps(base, { ...base, onReviewChanges: vi.fn() })).toBe(false)
  })

  it('rejects changed live streaming text, which only the active turn receives', () => {
    const viewportRef = { current: null }
    const base = turn({}, viewportRef)
    expect(sameConversationTurnProps(base, { ...base, live: 'streamed' })).toBe(false)
  })
})
