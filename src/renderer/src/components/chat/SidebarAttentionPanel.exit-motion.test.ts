/** @vitest-environment jsdom */
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedThread } from '../../agent/types'
import { resetToasts, useToastStore } from '../../toast/toast-store'
import { LIST_EXIT_CLEANUP_MS } from '../sidebar/use-list-exit-motion'
import { SidebarAttentionPanel } from './SidebarAttentionPanel'
import type { SidebarThreadActivityContext } from './sidebar-project-selectors'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const t = (key: string, options?: Record<string, unknown>): string =>
  options && typeof options.count === 'number' ? `${key}:${options.count}` : key

function thread(id: string): NormalizedThread {
  return {
    id,
    title: `Thread ${id}`,
    updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'deepseek-chat',
    mode: 'agent'
  } as NormalizedThread
}

function activity(unreadIds: string[]): SidebarThreadActivityContext {
  return {
    activeThreadId: null,
    busy: false,
    watchTurnCompletion: {},
    unreadThreadIds: Object.fromEntries(unreadIds.map((id) => [id, 'completed' as const])),
    scheduledThreadActivities: {},
    awaitingUserInputThreadIds: {},
    backgroundActivityByThread: {}
  }
}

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

describe('SidebarAttentionPanel exit motion', () => {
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
    for (const item of [...useToastStore.getState().items, ...useToastStore.getState().waitingItems]) {
      useToastStore.getState().dismiss(item.id)
    }
    resetToasts()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('animates rows out on mark-all-read and cancels exit when Undo is triggered', async () => {
    function Harness() {
      const [unreadIds, setUnreadIds] = useState(['a', 'b'])
      return createElement(SidebarAttentionPanel, {
        threads: ['a', 'b'].map(thread),
        activityContext: activity(unreadIds),
        onSelectThread: vi.fn(),
        onMarkRead: (ids) => {
          const previous = [...unreadIds]
          setUnreadIds((current) => current.filter((id) => !ids.includes(id)))
          return {
            count: ids.length,
            undo: () => setUnreadIds(previous),
            dispose: vi.fn()
          }
        },
        t
      })
    }

    await act(async () => {
      root.render(createElement(Harness))
    })

    const markAll = host.querySelector<HTMLButtonElement>('[aria-label="attentionMarkAllReadTooltip:2"]')!
    await act(async () => {
      markAll.click()
    })

    expect(host.querySelectorAll('li[data-exiting="true"]')).toHaveLength(2)

    const toast = useToastStore.getState().items[0]!
    await act(async () => {
      toast.actions![0]!.run()
    })

    expect(host.querySelectorAll('li[data-exiting="true"]')).toHaveLength(0)
    expect(host.querySelectorAll('li')).toHaveLength(2)

    // Mark read again and let the exit timer finish so the panel unmounts cleanly.
    const markAllAgain = host.querySelector<HTMLButtonElement>('[aria-label="attentionMarkAllReadTooltip:2"]')!
    await act(async () => {
      markAllAgain.click()
    })
    expect(host.querySelectorAll('li[data-exiting="true"]')).toHaveLength(2)

    act(() => {
      vi.advanceTimersByTime(LIST_EXIT_CLEANUP_MS)
    })
    expect(host.querySelector('section')).toBeNull()
  })
})
