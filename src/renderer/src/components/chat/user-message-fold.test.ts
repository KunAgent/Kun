// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useChatStore } from '../../store/chat-store'
import { requestChatFindJump, useChatFindStore } from './chat-find'
import { UserMessageBubble } from './message-timeline-user-bubbles'

const text = 'wrapped text '.repeat(80) + 'searchable tail'
const threadId = useChatStore.getState().activeThreadId
const findState = useChatFindStore.getState()
let cleanup: () => void

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useChatStore.setState({ activeThreadId: 'thread' })
})

afterEach(() => {
  cleanup()
  useChatStore.setState({ activeThreadId: threadId })
  useChatFindStore.setState(findState)
  vi.unstubAllGlobals()
})

function renderBubble() {
  const outer = document.body.appendChild(document.createElement('div'))
  const viewport = outer.appendChild(document.createElement('div'))
  viewport.className = 'ds-no-drag overflow-y-auto'
  const root = createRoot(viewport)
  cleanup = () => {
    act(() => root.unmount())
    outer.remove()
  }
  // jsdom has no line layout. Supply the text box metrics at the observer boundary.
  const observers = new Map<HTMLElement, () => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: () => void) {}
    observe(node: HTMLElement): void { observers.set(node, this.notify) }
    disconnect(): void {
      for (const [node, notify] of observers) if (notify === this.notify) observers.delete(node)
    }
  })
  act(() => root.render(createElement(UserMessageBubble, { block: { kind: 'user', id: 'user', text } })))
  const bubble = viewport.querySelector<HTMLElement>('.ds-user-message-bubble')!
  const toggle = () => bubble.querySelector<HTMLButtonElement>('button[aria-expanded]')
  const reflow = (lines: number) => {
    const body = [...observers.keys()].find((node) => node.textContent === text)!
    body.style.lineHeight = '20px'
    Object.defineProperty(body, 'offsetHeight', { configurable: true, value: lines * 20 })
    act(() => observers.get(body)!())
  }
  return { outer, viewport, bubble, toggle, reflow }
}

it('only folds above eleven rendered lines and remeasures the same text after reflow', () => {
  const { toggle, reflow } = renderBubble()
  reflow(11)
  expect(toggle()).toBeNull()
  reflow(12)
  expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
  const preview = document.getElementById(toggle()!.getAttribute('aria-controls')!)!
  expect(preview.textContent).toBe(text)
  expect(preview.classList.contains('ds-user-text-preview')).toBe(true)
  reflow(8)
  expect(toggle()).toBeNull()
  expect(preview.classList.contains('ds-user-text-preview')).toBe(false)
})

it('notifies the timeline before each toggle and restores an offscreen start only inside it', () => {
  const { outer, viewport, bubble, toggle, reflow } = renderBubble()
  reflow(40)
  const states: Array<string | null> = []
  viewport.addEventListener('kun:timeline-manual-resize', () => states.push(toggle()!.getAttribute('aria-expanded')))
  outer.scrollTop = 50
  viewport.scrollTop = 500
  act(() => toggle()!.click())
  expect(viewport.scrollTop).toBe(500)
  expect(bubble.querySelector('.ds-user-text-preview')).toBeNull()
  bubble.getBoundingClientRect = () => new DOMRect(0, -200, 400, 800)
  act(() => toggle()!.click())
  expect(states).toEqual(['false', 'true'])
  expect(viewport.scrollTop).toBeLessThanOrEqual(300)
  expect(viewport.scrollTop).toBeGreaterThan(260)
  expect(outer.scrollTop).toBe(50)
})

it('reveals a matching search jump again after manual collapse but ignores other threads', () => {
  const { viewport, toggle, reflow } = renderBubble()
  reflow(30)
  act(() => requestChatFindJump('other', 'turn', 'user'))
  expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
  act(() => requestChatFindJump('thread', 'turn', 'user'))
  expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
  viewport.scrollTop = 100
  act(() => toggle()!.click())
  expect(viewport.scrollTop).toBe(100)
  expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
  act(() => requestChatFindJump('thread', 'turn', 'user'))
  expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
})
