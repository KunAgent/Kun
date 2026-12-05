/** @vitest-environment jsdom */
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIST_EXIT_CLEANUP_MS } from '../sidebar/use-list-exit-motion'
import {
  FloatingComposerQueuedMessages,
  type QueuedComposerMessage
} from './FloatingComposerQueuedMessages'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key
  })
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function mockMotionEnabled(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false)
    }))
  })
}

describe('FloatingComposerQueuedMessages exit motion', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    mockMotionEnabled()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps the dock mounted while the last removed queued message exits, then unmounts', async () => {
    function Harness() {
      const [messages, setMessages] = useState<QueuedComposerMessage[]>([
        { id: 'q1', text: 'Follow up question' }
      ])
      return createElement(FloatingComposerQueuedMessages, {
        messages,
        onGuide: vi.fn(),
        onRestoreToComposer: vi.fn(() => true),
        onRemove: (id) => {
          setMessages((current) => current.filter((item) => item.id !== id))
        }
      })
    }

    await act(async () => {
      root.render(createElement(Harness))
    })

    const removeButton = host.querySelector<HTMLButtonElement>('[data-queued-message-action="remove"]')!
    await act(async () => {
      removeButton.click()
    })

    const exitingLi = host.querySelector<HTMLLIElement>('li[data-exiting="true"]')
    expect(exitingLi).not.toBeNull()
    expect(exitingLi!.textContent).toContain('Follow up question')
    expect(host.querySelector('ul')).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(LIST_EXIT_CLEANUP_MS)
    })
    expect(host.firstElementChild).toBeNull()
  })

  it('cancels exit motion when editing back to composer returns false', async () => {
    const onRestoreToComposer = vi.fn(() => false)
    await act(async () => {
      root.render(
        createElement(FloatingComposerQueuedMessages, {
          messages: [{ id: 'q1', text: 'Draft prompt', composerRestoreEligible: true }],
          onGuide: vi.fn(),
          onRestoreToComposer,
          onRemove: vi.fn()
        })
      )
    })

    const editButton = host.querySelector<HTMLButtonElement>('[data-queued-message-action="edit"]')!
    await act(async () => {
      editButton.click()
    })

    expect(onRestoreToComposer).toHaveBeenCalledWith('q1')
    expect(host.querySelector('[data-exiting="true"]')).toBeNull()
    expect(host.querySelector('[data-queued-message-id="q1"]')).not.toBeNull()
  })
})
