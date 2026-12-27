// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import type { TopicBriefWaitingItem } from '../../topic-brief/topic-brief-types'
import { MessageTimeline } from './MessageTimeline'

const threadId = 'decisions-test'
const createdAt = '2026-11-07T00:00:00Z'
const question: TopicBriefWaitingItem = {
  id: 'which', title: 'Which file?', detail: '', inputKind: 'text', sourceTurnId: 'turn-0', createdAt
}
const turn = (index: number): ChatBlock => ({
  kind: 'assistant', id: `answer-${index}`, text: `Answer ${index}`, turnId: `turn-${index}`
})

function setQuestions(waitingOnYou: TopicBriefWaitingItem[]): void {
  useTopicBriefStore.setState({ briefByThreadId: {
    [threadId]: {
      version: 1, threadId, revision: 1, autopilot: true, goal: 'Refactor', progress: 'Started', next: '',
      waitingOnYou, recentCompleted: [], compactionCount: 0, createdAt, updatedAt: createdAt
    }
  } })
}

describe('MessageTimeline decision placement and reminder', () => {
  const visibility = new Map<Element, (visible: boolean) => void>()
  let container: HTMLDivElement
  let root: Root
  const reminder = () => container.querySelector<HTMLButtonElement>('[data-decision-reminder]')
  const render = (blocks: ChatBlock[]) => root.render(createElement(MessageTimeline, {
    blocks, liveReasoning: '', live: '', activeThreadId: threadId, runtimeConnection: 'ready',
    onRetryConnection: vi.fn(), onOpenSettings: vi.fn()
  }))

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
      private target?: Element
      observe(node: Element): void {
        this.target = node
        visibility.set(node, isIntersecting => this.callback([{ target: node, isIntersecting }]))
      }
      disconnect(): void { if (this.target) visibility.delete(this.target) }
    })
    vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
    useChatStore.setState({ activeThreadId: threadId, route: 'chat', busy: false, threadLoadingId: null })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    useTopicBriefStore.setState({ briefByThreadId: {} })
    useChatStore.setState({ activeThreadId: null })
    visibility.clear()
    vi.unstubAllGlobals()
  })

  it('counts only offscreen questions and focuses the right one, clearing on return or answer', async () => {
    setQuestions([])
    await act(async () => render([turn(0), turn(1)]))
    expect(reminder()).toBeNull()
    const second = { ...question, sourceTurnId: undefined, id: 'when', title: 'When?' }
    await act(async () => setQuestions([question, second]))
    const first = container.querySelector<HTMLElement>('[data-pending-decision="which"]')!
    const last = container.querySelector<HTMLElement>('[data-pending-decision="when"]')!
    expect(last.closest('[data-turn-id]')?.getAttribute('data-turn-id')).toBe('turn-1')
    await act(async () => { visibility.get(first)!(true); visibility.get(last)!(true) })
    expect(reminder()).toBeNull()
    await act(async () => { visibility.get(first)!(false); visibility.get(last)!(false) })
    expect(reminder()?.dataset.decisionReminder).toBe('2')
    await act(async () => visibility.get(last)!(true))
    expect(reminder()?.dataset.decisionReminder).toBe('1')
    first.scrollIntoView = vi.fn()
    await act(async () => reminder()!.click())
    expect(document.activeElement).toBe(first)
    expect(first.scrollIntoView).toHaveBeenCalledOnce()
    await act(async () => visibility.get(first)!(true))
    expect(reminder()).toBeNull()
    await act(async () => visibility.get(first)!(false))
    const lateNotification = visibility.get(first)!
    await act(async () => setQuestions([{ ...question, answeredAt: createdAt, answer: 'A' }, second]))
    expect(visibility.has(first)).toBe(false)
    await act(async () => lateNotification(false))
    expect(reminder()).toBeNull()
    expect(container.querySelector('[data-inline-decision-state="confirmed"]')).not.toBeNull()
  })

  it('recovers a collapsed turn exactly once, and moves its action back when history expands', async () => {
    setQuestions([question, { ...question, id: 'done', answeredAt: createdAt }])
    await act(async () => render(Array.from({ length: 20 }, (_, i) => turn(i))))
    expect(container.querySelector('[data-turn-id="turn-0"]')).toBeNull()
    expect(container.querySelectorAll('[data-pending-decision]')).toHaveLength(1)
    expect(container.querySelector('[data-inline-decision-state="confirmed"]')).toBeNull()
    const earlier = container.querySelector<HTMLButtonElement>('.ds-message-timeline-content button.ds-chip')!
    await act(async () => earlier.click())
    expect(container.querySelectorAll('[data-pending-decision]')).toHaveLength(1)
    expect(container.querySelector('[data-turn-id="turn-0"] [data-pending-decision="which"]')).not.toBeNull()
  })

  it('keeps unanswered items available even without a usable turn id; excludes read-only history', async () => {
    setQuestions([
      { ...question, sourceTurnId: undefined },
      { ...question, id: 'unloaded', sourceTurnId: 'older', options: [{ id: 'a', label: 'A' }] },
      { ...question, id: 'external', sourceTurnId: 'codex:archived' }
    ])
    await act(async () => render([{ kind: 'assistant', id: 'legacy', text: 'Legacy' }]))
    expect(container.querySelectorAll('[data-pending-decision]')).toHaveLength(2)
    expect(container.querySelector('textarea[aria-label="Which file?"]')).not.toBeNull()
    expect(container.querySelector('[data-inline-decision-option="unloaded:a"]')).not.toBeNull()
    expect(container.querySelector('[data-inline-decision-item="external"]')).toBeNull()
    await act(async () => setQuestions([]))
    expect(container.querySelector('[data-pending-decision]')).toBeNull()
  })
})
