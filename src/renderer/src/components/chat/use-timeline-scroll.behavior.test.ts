import { createElement, useRef, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearRememberedTimelineExpansion,
  deriveEarlierTimelineButtonLabel,
  useTimelineScroll,
  type UseTimelineScrollResult
} from './use-timeline-scroll'

type ScrollNode = {
  style: { setProperty: (name: string, value: string) => void; removeProperty: (name: string) => void }
  scrollHeight: number
  scrollTop: number
  clientHeight: number
  addEventListener: (name: string, listener: (event?: unknown) => void) => void
  removeEventListener: (name: string) => void
  listeners: Map<string, (event?: unknown) => void>
}

let latestScroll: UseTimelineScrollResult | undefined

type HarnessProps = {
  threadId: string
  userTurnKey: string
  contentKey: string
  busy?: boolean
  streaming?: boolean
  totalTurns?: number
  remoteHistoryPrependToken?: symbol
  loadRemoteHistory?: (token: symbol) => Promise<boolean>
}

function Harness(props: HarnessProps): ReactElement {
  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  latestScroll = useTimelineScroll({
    containerRef,
    contentRef,
    activeThreadId: props.threadId,
    pageSize: 18,
    totalTurns: props.totalTurns ?? 24,
    busy: props.busy ?? false,
    hasRemoteHistory: Boolean(props.loadRemoteHistory),
    remoteHistoryPrependToken: props.remoteHistoryPrependToken,
    loadRemoteHistory: props.loadRemoteHistory,
    scrollDeps: {
      contentKey: props.contentKey,
      streaming: props.streaming ?? false,
      userTurnKey: props.userTurnKey
    }
  })
  return createElement('div', { 'data-node': 'container', ref: containerRef },
    createElement('div', { 'data-node': 'content', ref: contentRef }))
}

describe('useTimelineScroll delayed layout behavior', () => {
  let renderer: ReactTestRenderer | undefined
  let container: ScrollNode
  let content: ScrollNode
  let resizeCallback: ((entries: Array<{ contentRect: { height: number } }>) => void) | undefined
  let frames: Array<() => void>

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    frames = []
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      frames.push(() => callback(0))
      return frames.length
    })
    vi.stubGlobal('window', {
      requestAnimationFrame,
      cancelAnimationFrame: vi.fn()
    })
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: typeof resizeCallback) {
        resizeCallback = callback
      }
      observe(): void {}
      disconnect(): void {}
    })
    container = scrollNode(2_000, 0, 500)
    content = scrollNode(1_000, 0, 0)
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = undefined
    latestScroll = undefined
    clearRememberedTimelineExpansion()
    vi.unstubAllGlobals()
  })

  it('reserves a viewport on send, keeps it through completion and clears it on thread switch', async () => {
    await mount('thread-a', '', 'history')
    expect(container.style.setProperty).not.toHaveBeenCalled()
    scroll(300)
    container.scrollHeight = 2_500
    await update({ busy: true, totalTurns: 25 })
    expect(container.style.setProperty).toHaveBeenCalledWith('--timeline-viewport-height', '500px')
    expect(container.scrollTop).toBe(2_000)
    await update({ busy: true, totalTurns: 25, streaming: true, contentKey: 'delta' })
    flushFrames()
    expect(container.scrollTop).toBe(2_000)
    await update({ totalTurns: 25, userTurnKey: '', contentKey: 'done' })
    expect(container.style.removeProperty).not.toHaveBeenCalled()
    await update({ threadId: 'thread-b' })
    expect(container.style.removeProperty).toHaveBeenCalledWith('--timeline-viewport-height')
  })

  it('does not follow manual bubble expansion, but follows the next send', async () => {
    await mount('thread-a', 'user-a', 'content-a')
    container.scrollHeight = 2_600
    await update({ streaming: true, contentKey: 'pending' })
    container.listeners.get('kun:timeline-manual-resize')?.()
    flushFrames()
    await update({ contentKey: 'expanded' })
    expect(container.scrollTop).toBe(1_500)
    await update({ userTurnKey: 'user-b', totalTurns: 25 })
    expect(container.scrollTop).toBe(2_100)
  })

  it('ignores an old history commit when a new user turn is submitted', async () => {
    let finish: (value: boolean) => void = () => undefined
    const loadRemoteHistory = vi.fn((_token: symbol) => new Promise<boolean>((resolve) => { finish = resolve }))
    const remote = { loadRemoteHistory, totalTurns: 18 }
    await mount('thread-a', 'user-a', 'content-a', false, remote)
    await act(async () => latestScroll?.loadEarlierTurns({ userInitiated: true }))
    container.scrollHeight = 2_500
    await update({ ...remote, remoteHistoryPrependToken: loadRemoteHistory.mock.calls[0][0], userTurnKey: 'user-b', totalTurns: 20 })
    await act(async () => finish(true))
    expect(latestScroll?.prependCommit).toBeNull()
    expect(latestScroll?.visibleTurnCount).toBe(18)
    expect(container.scrollTop).toBe(2_000)
  })

  it('cancels a streaming snap on upward input before the native scroll event, then resumes only at the edge', async () => {
    await mount('thread-a', 'user-a', 'content-a', false, { streaming: true })
    expect(container.scrollTop).toBe(1_500)
    container.scrollHeight = 2_050
    await update({ streaming: true, contentKey: 'pending-delta' })
    container.listeners.get('wheel')?.({ deltaY: -8, deltaX: 1, target: null })
    flushFrames()
    expect(container.scrollTop).toBe(1_500)

    scroll(1_492)
    await update({ streaming: true, contentKey: 'another-delta' })
    scroll(1_545)
    flushFrames()
    expect(container.scrollTop).toBe(1_545)

    scroll(1_550)
    container.scrollHeight = 2_100
    await update({ streaming: true, contentKey: 'at-bottom-delta' })
    flushFrames()
    expect(container.scrollTop).toBe(1_600)
  })

  it('does not pull in history on a scroll event from a programmatic bottom snap', async () => {
    const loadRemoteHistory = vi.fn(async () => false)
    container.scrollHeight = 550
    await mount('thread-a', 'user-a', 'content-a', false, { totalTurns: 2, loadRemoteHistory })
    container.listeners.get('scroll')?.()
    expect(loadRemoteHistory).not.toHaveBeenCalled()
    await act(async () => scroll(40))
    expect(loadRemoteHistory).toHaveBeenCalledOnce()
  })

  it('anchors only the matching remote commit, including pages inside the same turn', async () => {
    let settle: (progressed: boolean) => void = () => undefined
    const loadRemoteHistory = vi.fn((_token: symbol) => new Promise<boolean>((resolve) => { settle = resolve }))
    const remote = { loadRemoteHistory, totalTurns: 18 }
    await mount('thread-a', 'user-a', 'content-a', false, remote)
    await act(async () => latestScroll?.loadEarlierTurns({ userInitiated: true }))
    await update({ ...remote, contentKey: 'unrelated-update', remoteHistoryPrependToken: Symbol() })
    expect(latestScroll?.prependCommit).toBeNull()
    await update({ ...remote, remoteHistoryPrependToken: loadRemoteHistory.mock.calls[0][0] })
    expect(latestScroll?.prependCommit).toBe(1)
    await act(async () => settle(true))
    await act(async () => latestScroll?.loadEarlierTurns({ userInitiated: true }))
    await update({ ...remote, remoteHistoryPrependToken: loadRemoteHistory.mock.calls[1][0], totalTurns: 23 })
    expect(latestScroll?.visibleTurnCount).toBe(23)
    await act(async () => settle(true))
    expect(loadRemoteHistory).toHaveBeenCalledTimes(2)
  })

  it('releases a failed history request without moving the viewport or locking out another request', async () => {
    const loadRemoteHistory = vi.fn(async () => false)
    await mount('thread-a', 'user-a', 'content-a', false, { totalTurns: 18, loadRemoteHistory })
    await act(async () => scroll(50))
    expect(container.scrollTop).toBe(50)
    expect(latestScroll?.prependCommit).toBeNull()
    await act(async () => latestScroll?.loadEarlierTurns({ userInitiated: true }))
    expect(loadRemoteHistory).toHaveBeenCalledTimes(2)
  })

  it('follows asynchronous content growth only while pinned to the bottom', async () => {
    await mount('thread-a', 'user-a', 'content-a')
    flushFrames()
    resizeCallback?.([{ contentRect: { height: 1_000 } }])
    container.scrollHeight = 2_300
    resizeCallback?.([{ contentRect: { height: 1_300 } }])
    flushFrames()
    expect(container.scrollTop).toBe(1_800)

    scroll(500)
    container.scrollHeight = 2_500
    resizeCallback?.([{ contentRect: { height: 1_500 } }])
    flushFrames()
    expect(container.scrollTop).toBe(500)
  })

  it('remembers user-expanded turns across thread switches even while busy', async () => {
    await mount('thread-a', 'user-a', 'content-a', true)
    expect(latestScroll?.visibleTurnCount).toBe(18)

    await act(async () => latestScroll?.loadEarlierTurns({ userInitiated: true }))
    expect(latestScroll?.visibleTurnCount).toBe(24)

    await act(async () => {
      renderer?.update(createElement(Harness, {
        threadId: 'thread-b', userTurnKey: 'user-b', contentKey: 'content-b', busy: false
      }))
    })
    expect(latestScroll?.visibleTurnCount).toBe(18)

    await act(async () => {
      renderer?.update(createElement(Harness, {
        threadId: 'thread-a', userTurnKey: 'user-a', contentKey: 'content-a', busy: true
      }))
    })
    expect(latestScroll?.visibleTurnCount).toBe(24)

    await act(async () => latestScroll?.collapseEarlierTurns())
    expect(latestScroll?.visibleTurnCount).toBe(18)
  })

  it('derives accurate earlier-history labels for local collapsed turns vs single-turn remote pagination', () => {
    const t = (key: string, opts?: Record<string, unknown>) =>
      opts?.count !== undefined ? `${key}:${String(opts.count)}` : key

    expect(deriveEarlierTimelineButtonLabel(t, {
      hiddenTurnCount: 7, loadedTurnCount: 25, threadTurnCount: 25, pageSize: 18
    })).toBe('timelineShowEarlierTurns:7')
    expect(deriveEarlierTimelineButtonLabel(t, {
      hiddenTurnCount: 0, loadedTurnCount: 2, threadTurnCount: 5, pageSize: 18
    })).toBe('timelineShowEarlierTurns:3')
    expect(deriveEarlierTimelineButtonLabel(t, {
      hiddenTurnCount: 0, loadedTurnCount: 1, threadTurnCount: 1, pageSize: 18
    })).toBe('timelineShowEarlierHistory')
    expect(deriveEarlierTimelineButtonLabel(t, {
      hiddenTurnCount: 0, loadedTurnCount: 1, pageSize: 18
    })).toBe('timelineShowEarlierHistory')
  })

  async function mount(threadId: string, userTurnKey: string, contentKey: string, busy = false, options?: Partial<HarnessProps>): Promise<void> {
    await act(async () => {
      renderer = create(createElement(Harness, { threadId, userTurnKey, contentKey, busy, ...options }), {
        createNodeMock: (element) => {
          const props = element.props as Record<string, unknown>
          if (props['data-node'] === 'container') return container
          if (props['data-node'] === 'content') return content
          return {}
        }
      })
    })
  }

  async function update(props: Partial<HarnessProps>): Promise<void> {
    await act(async () => renderer?.update(createElement(Harness, {
      threadId: 'thread-a', userTurnKey: 'user-a', contentKey: 'content-a', ...props
    })))
  }

  function scroll(top: number): void {
    container.scrollTop = top
    container.listeners.get('scroll')?.()
  }

  function flushFrames(): void {
    const pending = frames
    frames = []
    for (const frame of pending) frame()
  }
})

function scrollNode(scrollHeight: number, scrollTop: number, clientHeight: number): ScrollNode {
  const listeners = new Map<string, (event?: unknown) => void>()
  return {
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    scrollHeight,
    scrollTop,
    clientHeight,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    listeners
  }
}
