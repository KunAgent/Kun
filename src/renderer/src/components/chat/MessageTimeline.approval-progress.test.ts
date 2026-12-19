import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { AgentRose } from './AgentRose'
import { setDockedApprovalIds } from './approval-dock-registry'
import { MessageBubble } from './message-timeline-bubbles'

const turnId = 'turn_1'
const approval = {
  kind: 'approval', id: 'manual', turnId, approvalId: 'a', status: 'pending', summary: 'Update file'
} as const
const review = {
  kind: 'approval_review', id: 'review', turnId, approvalId: 'a', reviewId: 'r', status: 'in-progress', summary: 'Review update'
} as const
const input: Extract<ChatBlock, { kind: 'user_input' }> = {
  kind: 'user_input', id: 'ask', turnId, requestId: 'request', status: 'pending', live: true,
  questions: [{ id: 'q', header: 'Input', question: 'Continue?', options: [] }]
}

describe('timeline approval and question progress', () => {
  let tree: ReactTestRenderer | undefined
  beforeEach(() => {
    const previous = useChatStore.getState()
    useChatStore.setState({ busy: true, currentTurnId: turnId, busyUnconfirmed: false, activeThreadId: 'thread', threadLoadingId: null })
    return () => { useChatStore.setState(previous) }
  })
  afterEach(() => {
    act(() => tree?.unmount())
    tree = undefined
    setDockedApprovalIds([])
  })

  function render(block: ChatBlock, allowThreadActions = true) {
    const element = createElement(MessageBubble, { block, allowThreadActions })
    act(() => {
      if (tree) tree.update(element)
      else tree = create(element)
    })
    return tree!.root
  }

  function expectProgress(block: ChatBlock, state: 'waiting' | 'working') {
    const root = render(block)
    expect(root.findByType(AgentRose).props).toMatchObject({ state, motionKey: turnId })
    expect(root.findByType('canvas').props['aria-hidden']).toBe('true')
    const status = root.findByProps({ role: 'status' })
    expect(status.props['aria-live']).toBe('polite')
    expect(status.children).toEqual([expect.any(String)])
    return root
  }

  function expectStatic(block: ChatBlock, allowThreadActions = true) {
    const root = render(block, allowThreadActions)
    expect(root.findAllByType(AgentRose)).toHaveLength(0)
    expect(root.findAllByProps({ 'aria-live': 'polite' })).toHaveLength(0)
  }

  it('keeps decision buttons outside the inline waiting announcement', () => {
    expect(expectProgress(approval, 'waiting').findAllByType('button').length).toBeGreaterThan(0)
    expectStatic({ ...approval, status: 'denied' })
  })

  it('leaves decisions to the dock while announcing the waiting pointer', () => {
    setDockedApprovalIds([approval.id])
    expect(expectProgress(approval, 'waiting').findAllByType('button')).toHaveLength(0)
    expectStatic({ ...approval, status: 'submitting' })
  })

  it('only marks pending questions with a live runtime gate', () => {
    expectProgress(input, 'waiting')
    expectStatic({ ...input, live: undefined })
    expectStatic({ ...input, status: 'cancelled' })
    expectStatic({ ...input, status: 'timeout' })
  })

  it.each(['denied', 'aborted', 'approved', 'failed-closed', 'timed-out'] as const)(
    'ends automatic review motion on %s', (status) => {
      expectProgress(review, 'working')
      expectStatic({ ...review, status })
    }
  )

  it.each([approval, review])('does not animate stale or read-only $kind records', (block) => {
    expectStatic(block, false)
    expectStatic({ ...block, turnId: 'previous' })
    expectStatic({ ...block, turnId: undefined })
    act(() => useChatStore.setState({ busyUnconfirmed: true }))
    expectStatic(block)
    act(() => useChatStore.setState({ busy: false, busyUnconfirmed: false }))
    expectStatic(block)
  })
})
