// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedThread } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { LIST_EXIT_CLEANUP_MS } from '../sidebar/use-list-exit-motion'
import { SidebarProjectsSection } from './SidebarProjectsSection'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    i18n: { language: 'en-US' },
    t: (key: string) => key
  })
}))

const WORKSPACE = '/Users/zxy/project-exit-motion'

function makeThread(id: string, title: string): NormalizedThread {
  return {
    id,
    title,
    updatedAt: '2026-12-01T00:00:00.000Z',
    model: 'deepseek-chat',
    mode: 'agent',
    workspace: WORKSPACE
  }
}

function stubMatchMedia(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reduced : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  })
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => { values.clear() },
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key) },
    setItem: (key: string, value: string) => { values.set(key, value) }
  }
}

async function openDeleteDialog(container: HTMLElement, title: string): Promise<void> {
  const row = [...container.querySelectorAll<HTMLButtonElement>('.ds-sidebar-tree-row > button')]
    .find((button) => button.textContent === title)
  expect(row).toBeDefined()
  await act(async () => { row!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })) })
  const menuItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent === 'sidebarThreadDelete')
  expect(menuItem).toBeDefined()
  await act(async () => { menuItem!.click() })
}

describe('SidebarProjectsSection delete exit motion', () => {
  let host: HTMLDivElement | undefined
  let root: Root | undefined

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('localStorage', createMemoryStorage())
    vi.useFakeTimers()
    stubMatchMedia(false)
    useChatStore.setState({ error: null })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    if (root) act(() => root!.unmount())
    host?.remove()
    root = undefined
    host = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('holds the row while deletion runs, closes the dialog, plays exit motion, then unmounts', async () => {
    let resolveDelete!: () => void

    function Harness() {
      const [threads, setThreads] = useState<NormalizedThread[]>([
        makeThread('thr-1', 'Alpha'),
        makeThread('thr-2', 'Beta'),
        makeThread('thr-3', 'Gamma')
      ])
      return createElement(SidebarProjectsSection, {
        threads,
        activeView: 'chat',
        activeThreadId: 'thr-1',
        runtimeReady: true,
        threadListStatus: 'ready',
        threadListError: null,
        onRetryThreads: vi.fn(),
        onLoadMoreThreads: vi.fn(),
        threadListCursorByWorkspace: {},
        searchQuery: '',
        showArchived: false,
        workspaceRoot: WORKSPACE,
        workspaceRoots: [WORKSPACE],
        conversationRoot: '/Users/zxy/Documents/Kun',
        busy: false,
        watchTurnCompletion: {},
        unreadThreadIds: {},
        locale: 'en-US',
        onPickWorkspace: vi.fn(),
        onRemoveWorkspace: vi.fn(async () => undefined),
        onCreateThreadInWorkspace: vi.fn(async () => null),
        onSelectThread: vi.fn(),
        onRenameThread: vi.fn(async () => undefined),
        onPinThread: vi.fn(async () => undefined),
        onArchiveThread: vi.fn(async () => undefined),
        onDeleteThread: vi.fn(async (id: string) => {
          // Simulate store removing the thread mid-flight before refreshThreads settles.
          setThreads((current) => current.filter((item) => item.id !== id))
          await new Promise<void>((resolve) => { resolveDelete = resolve })
        }),
        onRestoreThread: vi.fn(async () => undefined),
        onSearchQueryChange: vi.fn(),
        onOpenSchedule: vi.fn(),
        t: (key: string) => key
      })
    }

    const container = host!
    const reactRoot = root!

    await act(async () => { reactRoot.render(createElement(Harness)) })
    await openDeleteDialog(container, 'Beta')
    const confirmButton = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((btn) => btn.textContent === 'sidebarThreadDeleteConfirmButton')
    expect(confirmButton).not.toBeUndefined()

    // Click confirm: thread leaves live array while dialog awaits delete completion,
    // so Beta stays held in place without starting exit motion behind the dialog.
    act(() => { confirmButton!.click() })
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.textContent).toContain('Beta')
    expect(container.querySelector('[data-exiting="true"]')).toBeNull()

    // Complete delete: dialog closes and Beta enters the two-stage exit wrapper.
    await act(async () => {
      resolveDelete()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const exiting = container.querySelector<HTMLElement>('[data-exiting="true"]')
    expect(exiting).not.toBeNull()
    expect(exiting?.textContent).toContain('Beta')
    expect(exiting?.style.getPropertyValue('--kun-exit-gap')).toBe('2px')

    // After cleanup duration elapses, Beta unmounts cleanly leaving Alpha and Gamma.
    await act(async () => { vi.advanceTimersByTime(LIST_EXIT_CLEANUP_MS + 10) })
    expect(container.querySelector('[data-exiting="true"]')).toBeNull()
    expect(container.textContent).not.toContain('Beta')
    expect(container.textContent).toContain('Alpha')
    expect(container.textContent).toContain('Gamma')
  })

  it('cancels the held exit without animating when deletion fails via store error', async () => {
    const container = host!
    const reactRoot = root!

    function Harness() {
      const [threads] = useState<NormalizedThread[]>([
        makeThread('thr-1', 'Alpha'),
        makeThread('thr-2', 'Beta')
      ])
      return createElement(SidebarProjectsSection, {
        threads,
        activeView: 'chat',
        activeThreadId: 'thr-1',
        runtimeReady: true,
        threadListStatus: 'ready',
        threadListError: null,
        onRetryThreads: vi.fn(),
        onLoadMoreThreads: vi.fn(),
        threadListCursorByWorkspace: {},
        searchQuery: '',
        showArchived: false,
        workspaceRoot: WORKSPACE,
        workspaceRoots: [WORKSPACE],
        conversationRoot: '/Users/zxy/Documents/Kun',
        busy: false,
        watchTurnCompletion: {},
        unreadThreadIds: {},
        locale: 'en-US',
        onPickWorkspace: vi.fn(),
        onRemoveWorkspace: vi.fn(async () => undefined),
        onCreateThreadInWorkspace: vi.fn(async () => null),
        onSelectThread: vi.fn(),
        onRenameThread: vi.fn(async () => undefined),
        onPinThread: vi.fn(async () => undefined),
        onArchiveThread: vi.fn(async () => undefined),
        onDeleteThread: vi.fn(async () => {
          useChatStore.setState({ error: 'delete failed' })
        }),
        onRestoreThread: vi.fn(async () => undefined),
        onSearchQueryChange: vi.fn(),
        onOpenSchedule: vi.fn(),
        t: (key: string) => key
      })
    }

    await act(async () => { reactRoot.render(createElement(Harness)) })
    await openDeleteDialog(container, 'Beta')
    const confirmButton = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((btn) => btn.textContent === 'sidebarThreadDeleteConfirmButton')

    await act(async () => {
      confirmButton!.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[data-exiting="true"]')).toBeNull()
    expect(container.textContent).toContain('Beta')
  })
})
