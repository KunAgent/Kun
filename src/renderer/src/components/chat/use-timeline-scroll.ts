import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Threshold (px) from the top of the scroll container that triggers
 * auto-loading earlier turns. */
const TOP_LOAD_TRIGGER_PX = 120
// scrollTop can be fractional while scrollHeight and clientHeight are rounded.
const BOTTOM_EDGE_PX = 2
const MAX_REMEMBERED_EXPANDED_THREADS = 32

const rememberedExpandedTurns = new Map<string, number>()

function rememberExpandedTurns(threadId: string | null, visibleCount: number, pageSize: number): void {
  if (!threadId || visibleCount <= pageSize) return
  rememberedExpandedTurns.delete(threadId)
  rememberedExpandedTurns.set(threadId, visibleCount)
  while (rememberedExpandedTurns.size > MAX_REMEMBERED_EXPANDED_THREADS) {
    const oldest = rememberedExpandedTurns.keys().next().value
    if (oldest === undefined) break
    rememberedExpandedTurns.delete(oldest)
  }
}

function forgetExpandedTurns(threadId: string | null): void {
  if (!threadId) return
  rememberedExpandedTurns.delete(threadId)
}

function readRememberedExpandedTurns(threadId: string | null, pageSize: number): number | undefined {
  if (!threadId) return undefined
  const value = rememberedExpandedTurns.get(threadId)
  return value !== undefined && value > pageSize ? value : undefined
}

export function clearRememberedTimelineExpansion(): void {
  rememberedExpandedTurns.clear()
}

type UseTimelineScrollOptions = {
  containerRef: RefObject<HTMLDivElement | null>
  contentRef: RefObject<HTMLDivElement | null>
  activeThreadId: string | null
  pageSize: number
  totalTurns: number
  busy: boolean
  hasRemoteHistory?: boolean
  remoteHistoryLoading?: boolean
  remoteHistoryPrependToken?: symbol
  loadRemoteHistory?: (prependToken: symbol) => Promise<boolean>
  /** Triggers stick-to-bottom snap scroll. */
  scrollDeps: { contentKey: string; streaming: boolean; userTurnKey: string }
}

export type UseTimelineScrollResult = {
  visibleTurnCount: number
  hiddenTurnCount: number
  hasEarlierTurns: boolean
  prependCommit: number | null
  resumeFollowing: () => void
  loadEarlierTurns: (options?: { userInitiated?: boolean }) => void
  collapseEarlierTurns: () => void
  revealTurnAtIndex: (index: number) => void
}

export function deriveEarlierTimelineButtonLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  input: { hiddenTurnCount: number; loadedTurnCount: number; threadTurnCount?: number; pageSize: number }
): string {
  if (input.hiddenTurnCount > 0) {
    return t('timelineShowEarlierTurns', { count: Math.min(input.hiddenTurnCount, input.pageSize) })
  }
  const remoteTurns = typeof input.threadTurnCount === 'number'
    ? input.threadTurnCount - input.loadedTurnCount
    : 0
  if (remoteTurns > 0) {
    return t('timelineShowEarlierTurns', { count: Math.min(remoteTurns, input.pageSize) })
  }
  return t('timelineShowEarlierHistory')
}

export function shouldCollapseTimelineHistory(totalTurns: number, pageSize: number): boolean {
  return totalTurns > pageSize
}

export function isTimelineNearBottom({
  scrollHeight,
  scrollTop,
  clientHeight
}: {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
}): boolean {
  return scrollHeight - scrollTop - clientHeight <= BOTTOM_EDGE_PX
}

export function deriveTimelineRenderedTurnCount({
  visibleTurnCount,
  totalTurns,
  pageSize,
  busy,
  historyExpansionRequested = false
}: {
  visibleTurnCount: number
  totalTurns: number
  pageSize: number
  busy: boolean
  historyExpansionRequested?: boolean
}): number {
  // A short thread shows every turn. The stored count only catches up in an
  // effect, so trusting it here would hide the oldest turn for one render after
  // each send and remount it (and any embedded app surface) for no reason.
  if (!shouldCollapseTimelineHistory(totalTurns, pageSize)) return totalTurns
  if (
    busy &&
    !historyExpansionRequested &&
    shouldCollapseTimelineHistory(totalTurns, pageSize)
  ) {
    return Math.min(pageSize, totalTurns)
  }
  return Math.min(visibleTurnCount, totalTurns)
}

export function deriveTimelineVisibleTurnCount({
  currentVisibleTurnCount,
  totalTurns,
  pageSize,
  shouldCollapseHistory,
  historyExpansionRequested
}: {
  currentVisibleTurnCount: number
  totalTurns: number
  pageSize: number
  shouldCollapseHistory: boolean
  historyExpansionRequested: boolean
}): number {
  const latestPageCount = Math.min(pageSize, totalTurns)
  if (!shouldCollapseHistory) return totalTurns
  if (historyExpansionRequested) {
    return Math.min(totalTurns, Math.max(currentVisibleTurnCount, latestPageCount))
  }
  return latestPageCount
}

type PendingPrepend = { id: number; threadId: string | null } & (
  | { kind: 'local'; visibleTurnCount: number }
  | { kind: 'remote'; token: symbol }
)

/** Owns bottom following and identifies the commit that prepends history. */
export function useTimelineScroll({
  containerRef,
  contentRef,
  activeThreadId,
  pageSize,
  totalTurns,
  busy,
  hasRemoteHistory = false,
  remoteHistoryLoading = false,
  remoteHistoryPrependToken,
  loadRemoteHistory,
  scrollDeps
}: UseTimelineScrollOptions): UseTimelineScrollResult {
  const { contentKey, streaming, userTurnKey } = scrollDeps
  const shouldCollapseHistory = shouldCollapseTimelineHistory(totalTurns, pageSize)
  const initialRemembered = readRememberedExpandedTurns(activeThreadId, pageSize)
  const [visibleTurnCount, setVisibleTurnCount] = useState(() =>
    deriveTimelineVisibleTurnCount({
      currentVisibleTurnCount: initialRemembered ?? 0,
      totalTurns,
      pageSize,
      shouldCollapseHistory,
      historyExpansionRequested: initialRemembered !== undefined
    })
  )
  const historyExpansionRequestedRef = useRef(initialRemembered !== undefined)
  const busyStateRef = useRef({ threadId: activeThreadId, busy: initialRemembered !== undefined ? busy : false })
  const stickToBottomRef = useRef(true)
  const lastScrollTopRef = useRef(0)
  const lastThreadIdRef = useRef(activeThreadId)
  const lastUserTurnKeyRef = useRef(userTurnKey)
  const pendingPrependRef = useRef<PendingPrepend | null>(null)
  const prependIdRef = useRef(0)
  const [settledPrependId, setSettledPrependId] = useState<number | null>(null)

  const pendingPrepend = pendingPrependRef.current
  const currentPrepend = pendingPrepend?.threadId === activeThreadId &&
    (!userTurnKey || userTurnKey === lastUserTurnKeyRef.current) ? pendingPrepend : null
  // Only the matching page's store commit owns the anchor, even if a refresh
  // changes the cursor first or the page adds blocks within a single turn.
  const remotePrependCommitted = currentPrepend?.kind === 'remote' && currentPrepend.token === remoteHistoryPrependToken
  // Remote paging only starts after all locally loaded turns are visible.
  const expandedVisibleTurnCount = remotePrependCommitted ? totalTurns : visibleTurnCount
  // Sending from an expanded long thread used to render the whole history for
  // one frame before the effect below collapsed it. That transient Markdown
  // mount can be enough to exhaust Chromium's renderer on very large threads.
  const rememberedForActive = readRememberedExpandedTurns(activeThreadId, pageSize)
  const renderedVisibleTurnCount = deriveTimelineRenderedTurnCount({
    visibleTurnCount: rememberedForActive !== undefined
      ? Math.max(expandedVisibleTurnCount, Math.min(totalTurns, rememberedForActive))
      : expandedVisibleTurnCount,
    totalTurns,
    pageSize,
    busy,
    historyExpansionRequested: remotePrependCommitted || (historyExpansionRequestedRef.current &&
      busyStateRef.current.threadId === activeThreadId &&
      busyStateRef.current.busy) || rememberedForActive !== undefined
  })
  const hiddenTurnCount = Math.max(0, totalTurns - renderedVisibleTurnCount)
  const hasEarlierTurns = hiddenTurnCount > 0 || hasRemoteHistory
  const localPrependCommitted = currentPrepend?.kind === 'local' &&
    renderedVisibleTurnCount > currentPrepend.visibleTurnCount
  const prependCommit = currentPrepend && (remotePrependCommitted || localPrependCommitted) ? currentPrepend.id : null
  const scrollFrameRef = useRef<number | null>(null)
  const scrollGenerationRef = useRef(0)

  const cancelScheduledScroll = useCallback((): void => {
    if (scrollFrameRef.current === null) return
    window.cancelAnimationFrame(scrollFrameRef.current)
    scrollFrameRef.current = null
  }, [])

  const invalidateScrollOperations = useCallback((): void => {
    scrollGenerationRef.current += 1
    cancelScheduledScroll()
    pendingPrependRef.current = null
  }, [cancelScheduledScroll])

  const pauseFollowing = useCallback((): void => {
    stickToBottomRef.current = false
    cancelScheduledScroll()
  }, [cancelScheduledScroll])

  const resumeFollowing = useCallback((): void => {
    invalidateScrollOperations()
    stickToBottomRef.current = true
    lastScrollTopRef.current = Math.max(0, containerRef.current?.scrollTop ?? 0)
  }, [containerRef, invalidateScrollOperations])

  const snapToBottom = useCallback((): void => {
    const el = containerRef.current
    if (!el) return
    // The content has bottom padding after its last child. Scroll the actual
    // viewport to its edge, rather than aligning a child above the padding.
    if (!isTimelineNearBottom(el)) el.scrollTop = el.scrollHeight - el.clientHeight
    lastScrollTopRef.current = Math.max(0, el.scrollTop)
  }, [containerRef])

  const scheduleBottomSnap = useCallback((): void => {
    const generation = scrollGenerationRef.current
    cancelScheduledScroll()
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      if (
        generation !== scrollGenerationRef.current ||
        !stickToBottomRef.current ||
        pendingPrependRef.current
      ) return
      snapToBottom()
    })
  }, [cancelScheduledScroll, snapToBottom])

  const loadEarlierTurns = useCallback(
    (options?: { userInitiated?: boolean }): void => {
      if ((busy && !options?.userInitiated) || pendingPrependRef.current) return
      const id = ++prependIdRef.current
      if (hiddenTurnCount > 0) {
        pauseFollowing()
        pendingPrependRef.current = { id, threadId: activeThreadId, kind: 'local', visibleTurnCount: renderedVisibleTurnCount }
        historyExpansionRequestedRef.current = true
        const next = Math.min(totalTurns, renderedVisibleTurnCount + pageSize)
        rememberExpandedTurns(activeThreadId, next, pageSize)
        setVisibleTurnCount(next)
        return
      }
      if (!hasRemoteHistory || !loadRemoteHistory || remoteHistoryLoading) return
      pauseFollowing()
      const token = Symbol('timeline-prepend')
      pendingPrependRef.current = { id, threadId: activeThreadId, kind: 'remote', token }
      historyExpansionRequestedRef.current = true
      const settle = (): void => {
        if (pendingPrependRef.current?.id === id) setSettledPrependId(id)
      }
      void loadRemoteHistory(token).then(settle, settle)
    },
    [
      activeThreadId,
      busy,
      hasRemoteHistory,
      hiddenTurnCount,
      loadRemoteHistory,
      pageSize,
      pauseFollowing,
      remoteHistoryLoading,
      renderedVisibleTurnCount,
      totalTurns
    ]
  )

  const collapseEarlierTurns = useCallback((): void => {
    invalidateScrollOperations()
    forgetExpandedTurns(activeThreadId)
    historyExpansionRequestedRef.current = false
    setVisibleTurnCount(pageSize)
  }, [activeThreadId, invalidateScrollOperations, pageSize])

  const revealTurnAtIndex = useCallback((index: number): void => {
    invalidateScrollOperations()
    stickToBottomRef.current = false
    historyExpansionRequestedRef.current = true
    busyStateRef.current = { threadId: activeThreadId, busy }
    setVisibleTurnCount((count) => {
      const next = Math.min(totalTurns, Math.max(count, totalTurns - index))
      rememberExpandedTurns(activeThreadId, next, pageSize)
      return next
    })
  }, [activeThreadId, busy, invalidateScrollOperations, pageSize, totalTurns])

  // Let replies fill the latest turn's reserved space before the bottom moves.
  // Only viewport resizes (not streaming deltas) change this measurement.
  const [reserveLatestTurn, setReserveLatestTurn] = useState(false)
  useLayoutEffect(() => {
    const viewport = containerRef.current
    if (!reserveLatestTurn || !viewport) return
    const resize = (): void => {
      viewport.style.setProperty('--timeline-viewport-height', `${viewport.clientHeight}px`)
      if (stickToBottomRef.current && !pendingPrependRef.current) snapToBottom()
    }
    resize()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(viewport)
    return () => {
      observer?.disconnect()
      viewport.style.removeProperty('--timeline-viewport-height')
    }
  }, [containerRef, reserveLatestTurn, snapToBottom])

  // A freshly submitted user turn should become visible even if the user was
  // reading older history before pressing Enter. Runs as a layout effect so the
  // stick-to-bottom intent is set before the snap effect below pins (issue #603).
  // Thread switches also change `userTurnKey`; ignore those so remembered
  // per-thread expansion survives switching away and back.
  useLayoutEffect(() => {
    if (lastThreadIdRef.current !== activeThreadId) {
      setReserveLatestTurn(!lastThreadIdRef.current && totalTurns === 1 && !!userTurnKey && busy)
      lastThreadIdRef.current = activeThreadId
      lastUserTurnKeyRef.current = userTurnKey
      return
    }
    if (!userTurnKey || lastUserTurnKeyRef.current === userTurnKey) return
    lastUserTurnKeyRef.current = userTurnKey
    setReserveLatestTurn(true)
    resumeFollowing()
    forgetExpandedTurns(activeThreadId)
    historyExpansionRequestedRef.current = false
  }, [activeThreadId, busy, resumeFollowing, totalTurns, userTurnKey])

  // Invalidate every delayed write before the new thread can reuse the same
  // DOM nodes. This layout effect intentionally runs before the snap effect.
  useLayoutEffect(() => {
    resumeFollowing()
    const saved = readRememberedExpandedTurns(activeThreadId, pageSize)
    historyExpansionRequestedRef.current = saved !== undefined
    lastUserTurnKeyRef.current = userTurnKey
    snapToBottom()
  }, [activeThreadId, pageSize, resumeFollowing, snapToBottom])

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    let touchY: number | undefined
    const onScroll = (): void => {
      const top = Math.max(0, el.scrollTop)
      const previousTop = lastScrollTopRef.current
      lastScrollTopRef.current = top
      if (top < previousTop) {
        if (!isTimelineNearBottom(el)) pauseFollowing()
        if (hasEarlierTurns && top <= TOP_LOAD_TRIGGER_PX) loadEarlierTurns({ userInitiated: true })
      } else if (top > previousTop && !pendingPrependRef.current && isTimelineNearBottom(el)) {
        stickToBottomRef.current = true
      }
    }
    const onUpwardInput = (target: EventTarget | null): void => {
      if (!stickToBottomRef.current && !(hasEarlierTurns && el.scrollTop <= 0)) return
      // A nested code block or preview may consume this gesture itself.
      if (target && target instanceof Element) {
        for (let node: Element | null = target; node && node !== el; node = node.parentElement) {
          if (node.scrollHeight <= node.clientHeight) continue
          const { overflowY, overscrollBehaviorY } = window.getComputedStyle(node)
          if (/^(auto|scroll)$/.test(overflowY) &&
            (node.scrollTop > 0 || /^(contain|none)$/.test(overscrollBehaviorY))) return
        }
      }
      if (hasEarlierTurns && el.scrollTop <= 0) loadEarlierTurns({ userInitiated: true })
      else if (el.scrollTop > 0) pauseFollowing()
    }
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && event.deltaY < 0 && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) onUpwardInput(event.target)
    }
    const onTouchStart = (event: TouchEvent): void => {
      touchY = event.touches.length === 1 ? event.touches[0]?.clientY : undefined
    }
    const onTouchMove = (event: TouchEvent): void => {
      const y = event.touches.length === 1 ? event.touches[0]?.clientY : undefined
      if (y !== undefined && touchY !== undefined && y > touchY) onUpwardInput(event.target)
      touchY = y
    }
    el.addEventListener('kun:timeline-manual-resize', pauseFollowing)
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    return () => {
      el.removeEventListener('kun:timeline-manual-resize', pauseFollowing)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
    }
  }, [containerRef, hasEarlierTurns, loadEarlierTurns, pauseFollowing])

  // Snap to bottom when the content or the visible window changes, but only if
  // the user was already at the bottom. Runs as a layout effect so a discrete
  // change (e.g. sending a message, which slides the collapsed turn window and
  // drops the oldest visible turn) pins *before* paint instead of flashing the
  // viewport upward and then jumping back once the model streams (issue #603).
  // Streaming deltas stay rAF-throttled to avoid a forced reflow per delta.
  useLayoutEffect(() => {
    if (!stickToBottomRef.current) return
    // A visibleTurnCount bump from loading earlier turns must not pull the
    // viewport to the bottom — the prepend effect owns scroll position there.
    if (pendingPrependRef.current) return
    if (streaming) scheduleBottomSnap()
    else {
      cancelScheduledScroll()
      snapToBottom()
    }
  }, [cancelScheduledScroll, contentKey, visibleTurnCount, streaming, snapToBottom, scheduleBottomSnap, userTurnKey, reserveLatestTurn])

  // Restore any remembered expansion when switching threads; delayed scroll
  // writes were already fenced synchronously by the layout effect above.
  useEffect(() => {
    const saved = readRememberedExpandedTurns(activeThreadId, pageSize)
    historyExpansionRequestedRef.current = saved !== undefined
    if (saved !== undefined) {
      setVisibleTurnCount(Math.min(totalTurns, saved))
    }
  }, [activeThreadId, pageSize])

  // Images, expanded cards, Markdown, and Office previews can change height
  // without changing the timeline's block stamp. Follow that growth only
  // while the reader's scroll intent remains pinned to the latest content.
  useEffect(() => {
    const content = contentRef.current
    if (!content || typeof ResizeObserver === 'undefined') return
    let previousHeight: number | undefined
    const observer = new ResizeObserver((entries) => {
      const nextHeight = entries[0]?.contentRect.height ?? content.getBoundingClientRect().height
      if (previousHeight === undefined) {
        previousHeight = nextHeight
        return
      }
      const grew = nextHeight > previousHeight
      previousHeight = nextHeight
      if (!grew || !stickToBottomRef.current || pendingPrependRef.current) return
      scheduleBottomSnap()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [activeThreadId, contentRef, scheduleBottomSnap, userTurnKey])

  useLayoutEffect(() => () => invalidateScrollOperations(), [invalidateScrollOperations])

  // Re-derive visible count when the thread / collapse flag / total
  // turns change.
  useEffect(() => {
    setVisibleTurnCount((count) =>
      deriveTimelineVisibleTurnCount({
        currentVisibleTurnCount: count,
        totalTurns,
        pageSize,
        shouldCollapseHistory,
        historyExpansionRequested: historyExpansionRequestedRef.current
      })
    )
  }, [activeThreadId, pageSize, shouldCollapseHistory, totalTurns])

  // The child restores the reading anchor in componentDidUpdate, before this
  // parent layout effect. Keep that resulting offset out of user scroll intent.
  useLayoutEffect(() => {
    if (!currentPrepend || pendingPrependRef.current !== currentPrepend) return
    if (prependCommit !== null) {
      pendingPrependRef.current = null
      lastScrollTopRef.current = Math.max(0, containerRef.current?.scrollTop ?? 0)
      if (remotePrependCommitted) {
        rememberExpandedTurns(activeThreadId, expandedVisibleTurnCount, pageSize)
        setVisibleTurnCount(expandedVisibleTurnCount)
      }
    } else if (currentPrepend.id === settledPrependId) {
      // No matching commit: failed/no-op page. Don't replay a stale anchor or
      // automatically retry it on an underfilled viewport.
      pendingPrependRef.current = null
      historyExpansionRequestedRef.current = false
    }
  }, [activeThreadId, containerRef, currentPrepend, expandedVisibleTurnCount, pageSize,
    prependCommit, remotePrependCommitted, settledPrependId])

  // While a turn is running, keep the latest page visible by default without
  // mounting every historical turn. A user who explicitly expands history keeps
  // that bounded window across thread switches while the active turn streams.
  useEffect(() => {
    const wasBusy = busyStateRef.current.threadId === activeThreadId && busyStateRef.current.busy
    busyStateRef.current = { threadId: activeThreadId, busy }
    if (!busy || wasBusy) return
    const saved = readRememberedExpandedTurns(activeThreadId, pageSize)
    if (saved !== undefined) {
      historyExpansionRequestedRef.current = true
      setVisibleTurnCount(Math.min(totalTurns, saved))
      return
    }
    historyExpansionRequestedRef.current = false
    setVisibleTurnCount(Math.min(pageSize, totalTurns))
  }, [activeThreadId, busy, pageSize, totalTurns])

  // If the user explicitly asked to expand history and the container
  // still has room, keep loading earlier turns until it overflows.
  useEffect(() => {
    const el = containerRef.current
    if (!el || !hasEarlierTurns || pendingPrependRef.current) return
    if (!historyExpansionRequestedRef.current || busy) return
    if (el.scrollHeight <= el.clientHeight + TOP_LOAD_TRIGGER_PX) {
      loadEarlierTurns()
    }
  }, [containerRef, hasEarlierTurns, loadEarlierTurns, prependCommit, visibleTurnCount])

  return {
    visibleTurnCount: renderedVisibleTurnCount,
    hiddenTurnCount,
    hasEarlierTurns,
    prependCommit,
    resumeFollowing,
    loadEarlierTurns,
    collapseEarlierTurns,
    revealTurnAtIndex
  }
}
