import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/** Threshold (px) from the top of the scroll container that triggers
 * auto-loading earlier turns. */
const TOP_LOAD_TRIGGER_PX = 120
/** Distance (px) from the bottom within which the timeline is considered
 * "stuck to bottom" and will snap-scroll on new content. */
const STICK_TO_BOTTOM_PX = 96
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
  endRef: RefObject<HTMLDivElement | null>
  activeThreadId: string | null
  pageSize: number
  totalTurns: number
  busy: boolean
  hasRemoteHistory?: boolean
  remoteHistoryLoading?: boolean
  loadRemoteHistory?: () => Promise<boolean>
  /** Triggers stick-to-bottom snap scroll. */
  scrollDeps: { contentKey: string; streaming: boolean; userTurnKey: string }
}

export type UseTimelineScrollResult = {
  visibleTurnCount: number
  hiddenTurnCount: number
  hasEarlierTurns: boolean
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
  return scrollHeight - scrollTop - clientHeight < STICK_TO_BOTTOM_PX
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

/**
 * Owns the timeline scroll behaviour: stick-to-bottom snap scroll,
 * earlier-turns lazy loading, and prepend-position preservation. Pulled
 * out of `MessageTimeline` so the component body can stay focused on
 * rendering.
 */
export function useTimelineScroll({
  containerRef,
  contentRef,
  endRef,
  activeThreadId,
  pageSize,
  totalTurns,
  busy,
  hasRemoteHistory = false,
  remoteHistoryLoading = false,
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
  // Sending from an expanded long thread used to render the whole history for
  // one frame before the effect below collapsed it. That transient Markdown
  // mount can be enough to exhaust Chromium's renderer on very large threads.
  const rememberedForActive = readRememberedExpandedTurns(activeThreadId, pageSize)
  const renderedVisibleTurnCount = deriveTimelineRenderedTurnCount({
    visibleTurnCount: rememberedForActive !== undefined
      ? Math.max(visibleTurnCount, Math.min(totalTurns, rememberedForActive))
      : visibleTurnCount,
    totalTurns,
    pageSize,
    busy,
    historyExpansionRequested: (historyExpansionRequestedRef.current &&
      busyStateRef.current.threadId === activeThreadId &&
      busyStateRef.current.busy) || rememberedForActive !== undefined
  })
  const hiddenTurnCount = Math.max(0, totalTurns - renderedVisibleTurnCount)
  const hasEarlierTurns = hiddenTurnCount > 0 || hasRemoteHistory

  const stickToBottomRef = useRef(true)
  const lastThreadIdRef = useRef(activeThreadId)
  const lastUserTurnKeyRef = useRef(userTurnKey)
  const pendingPrependRef = useRef<{
    scrollHeight: number
    scrollTop: number
    generation: number
  } | null>(null)
  const prependInFlightRef = useRef(false)
  const remoteLoadStartTotalRef = useRef<number | null>(null)
  const remoteLoadSettledRef = useRef(false)
  const remoteLoadProgressedRef = useRef(false)
  const [remoteLoadCompletionRevision, setRemoteLoadCompletionRevision] = useState(0)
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
    prependInFlightRef.current = false
    remoteLoadStartTotalRef.current = null
    remoteLoadSettledRef.current = false
    remoteLoadProgressedRef.current = false
  }, [cancelScheduledScroll])

  const scheduleBottomSnap = useCallback((): void => {
    const generation = scrollGenerationRef.current
    cancelScheduledScroll()
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      if (
        generation !== scrollGenerationRef.current ||
        !stickToBottomRef.current ||
        prependInFlightRef.current
      ) return
      endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' })
    })
  }, [cancelScheduledScroll, endRef])

  const loadEarlierTurns = useCallback(
    (options?: { userInitiated?: boolean }): void => {
      if ((busy && !options?.userInitiated) || prependInFlightRef.current) return
      if (hiddenTurnCount === 0 && (!hasRemoteHistory || !loadRemoteHistory || remoteHistoryLoading)) return
      if (options?.userInitiated) {
        historyExpansionRequestedRef.current = true
      }
      const el = containerRef.current
      if (el) {
        pendingPrependRef.current = {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
          generation: scrollGenerationRef.current
        }
      }
      const generation = scrollGenerationRef.current
      prependInFlightRef.current = true
      if (hiddenTurnCount > 0) {
        setVisibleTurnCount((count) => {
          const next = Math.min(totalTurns, count + pageSize)
          if (options?.userInitiated) rememberExpandedTurns(activeThreadId, next, pageSize)
          return next
        })
        return
      }
      remoteLoadStartTotalRef.current = totalTurns
      remoteLoadSettledRef.current = false
      remoteLoadProgressedRef.current = false
      void loadRemoteHistory!().then((progressed) => {
        if (generation !== scrollGenerationRef.current) return
        remoteLoadProgressedRef.current = progressed
        if (!progressed) historyExpansionRequestedRef.current = false
      }).finally(() => {
        if (generation !== scrollGenerationRef.current) return
        // Keep the prepend snapshot until React has committed the store update.
        // Promise settlement normally precedes the totalTurns/content effects.
        remoteLoadSettledRef.current = true
        setRemoteLoadCompletionRevision((revision) => revision + 1)
      })
    },
    [
      activeThreadId,
      busy,
      containerRef,
      hasRemoteHistory,
      hiddenTurnCount,
      loadRemoteHistory,
      pageSize,
      remoteHistoryLoading,
      totalTurns
    ]
  )

  const collapseEarlierTurns = useCallback((): void => {
    forgetExpandedTurns(activeThreadId)
    historyExpansionRequestedRef.current = false
    setVisibleTurnCount(pageSize)
  }, [activeThreadId, pageSize])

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

  // A freshly submitted user turn should become visible even if the user was
  // reading older history before pressing Enter. Runs as a layout effect so the
  // stick-to-bottom intent is set before the snap effect below pins (issue #603).
  // Thread switches also change `userTurnKey`; ignore those so remembered
  // per-thread expansion survives switching away and back.
  useLayoutEffect(() => {
    if (lastThreadIdRef.current !== activeThreadId) {
      lastThreadIdRef.current = activeThreadId
      lastUserTurnKeyRef.current = userTurnKey
      return
    }
    if (!userTurnKey || lastUserTurnKeyRef.current === userTurnKey) return
    lastUserTurnKeyRef.current = userTurnKey
    invalidateScrollOperations()
    forgetExpandedTurns(activeThreadId)
    historyExpansionRequestedRef.current = false
    stickToBottomRef.current = true
  }, [activeThreadId, invalidateScrollOperations, userTurnKey])

  // Invalidate every delayed write before the new thread can reuse the same
  // DOM nodes. This layout effect intentionally runs before the snap effect.
  useLayoutEffect(() => {
    invalidateScrollOperations()
    stickToBottomRef.current = true
    const saved = readRememberedExpandedTurns(activeThreadId, pageSize)
    historyExpansionRequestedRef.current = saved !== undefined
    lastUserTurnKeyRef.current = userTurnKey
    endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' })
  }, [activeThreadId, endRef, invalidateScrollOperations, pageSize])

  // Scroll listener: tracks stick-to-bottom + triggers lazy load.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onScroll = (): void => {
      stickToBottomRef.current = isTimelineNearBottom(el)
      if (hasEarlierTurns && el.scrollTop <= TOP_LOAD_TRIGGER_PX) {
        loadEarlierTurns({ userInitiated: true })
      }
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [containerRef, hasEarlierTurns, loadEarlierTurns])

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
    if (prependInFlightRef.current) return
    if (!streaming) {
      endRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' })
    }
    scheduleBottomSnap()
  }, [contentKey, visibleTurnCount, streaming, endRef, scheduleBottomSnap])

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
      if (!grew || !stickToBottomRef.current || prependInFlightRef.current) return
      scheduleBottomSnap()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [activeThreadId, contentRef, scheduleBottomSnap, userTurnKey])

  // Cleanup any pending rAF on unmount.
  useEffect(
    () => () => {
      cancelScheduledScroll()
    },
    [cancelScheduledScroll]
  )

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

  useEffect(() => {
    const startedWith = remoteLoadStartTotalRef.current
    if (startedWith === null || totalTurns <= startedWith) return
    remoteLoadStartTotalRef.current = null
    remoteLoadSettledRef.current = false
    remoteLoadProgressedRef.current = true
    const addedTurns = totalTurns - startedWith
    setVisibleTurnCount((count) => {
      const next = Math.min(totalTurns, count + addedTurns)
      if (historyExpansionRequestedRef.current) rememberExpandedTurns(activeThreadId, next, pageSize)
      return next
    })
  }, [activeThreadId, pageSize, totalTurns])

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

  // After a prepend, restore scroll position so the user's viewport
  // doesn't jump.
  useEffect(() => {
    const snapshot = pendingPrependRef.current
    const el = containerRef.current
    if (!snapshot || !el) return
    if (snapshot.generation !== scrollGenerationRef.current) return

    pendingPrependRef.current = null
    prependInFlightRef.current = false

    const generation = snapshot.generation
    cancelScheduledScroll()
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      if (generation !== scrollGenerationRef.current) return
      const addedHeight = el.scrollHeight - snapshot.scrollHeight
      el.scrollTop = snapshot.scrollTop + Math.max(0, addedHeight)
    })
  }, [cancelScheduledScroll, containerRef, visibleTurnCount])

  // A successful page can contain only more blocks for an already-rendered
  // turn (for example a tool call split from its result), so totalTurns may not
  // change. Once the committed content effect had a chance to restore scroll,
  // release any remaining in-flight guard.
  useEffect(() => {
    if (!remoteLoadSettledRef.current || remoteLoadStartTotalRef.current === null) return
    const snapshot = pendingPrependRef.current
    const el = containerRef.current
    remoteLoadSettledRef.current = false
    if (!remoteLoadProgressedRef.current) historyExpansionRequestedRef.current = false
    remoteLoadProgressedRef.current = false
    remoteLoadStartTotalRef.current = null
    pendingPrependRef.current = null
    prependInFlightRef.current = false
    if (snapshot && el && snapshot.generation === scrollGenerationRef.current) {
      const generation = snapshot.generation
      cancelScheduledScroll()
      scrollFrameRef.current = requestAnimationFrame(() => {
        scrollFrameRef.current = null
        if (generation !== scrollGenerationRef.current) return
        const addedHeight = el.scrollHeight - snapshot.scrollHeight
        el.scrollTop = snapshot.scrollTop + Math.max(0, addedHeight)
      })
    }
  }, [cancelScheduledScroll, containerRef, remoteLoadCompletionRevision, totalTurns])

  // If the user explicitly asked to expand history and the container
  // still has room, keep loading earlier turns until it overflows.
  useEffect(() => {
    const el = containerRef.current
    if (!el || !hasEarlierTurns || prependInFlightRef.current) return
    if (!historyExpansionRequestedRef.current || busy) return
    if (el.scrollHeight <= el.clientHeight + TOP_LOAD_TRIGGER_PX) {
      loadEarlierTurns()
    }
  }, [containerRef, hasEarlierTurns, loadEarlierTurns, visibleTurnCount])

  return {
    visibleTurnCount: renderedVisibleTurnCount,
    hiddenTurnCount,
    hasEarlierTurns,
    loadEarlierTurns,
    collapseEarlierTurns,
    revealTurnAtIndex
  }
}
