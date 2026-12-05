import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export const LIST_EXIT_CLEAR_MS = 150
export const LIST_EXIT_COLLAPSE_DELAY_MS = 80
export const LIST_EXIT_COLLAPSE_MS = 220
/** Safety margin over DELAY + COLLAPSE (300ms) so the CSS animation settles at 0px before unmount. */
export const LIST_EXIT_CLEANUP_MS = 340
/** Cleanup timeout for slide-only exits (HTML table rows and virtualized cards). */
export const LIST_EXIT_CLEAR_CLEANUP_MS = 170
/** Brief visual pause after checking a todo item so the checkmark and strikethrough register before slide-out. */
export const TODO_COMPLETE_EXIT_DELAY_MS = 110

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

export type ListExitPhase = 'held' | 'exiting'

export type ListExitOptions<T> = {
  /** Extra lead delay in ms before the exit slide/collapse begins. */
  delayMs?: number
  /** Optional snapshot override/patch (e.g. showing a checked todo while exiting). */
  item?: T | ((current: T) => T)
}

export type TrackedListExit<T> = {
  id: string
  scopeKey: string
  item: T
  afterId: string | null
  beforeId: string | null
  index: number
  phase: ListExitPhase
  delayMs?: number
}

export type ListExitEntry<T> = {
  item: T
  exiting: boolean
  delayMs?: number
}

export type ListExitController<T> = {
  /** Records the live list order for `scopeKey` and re-inserts any held/exiting rows in place. */
  merge: (scopeKey: string, liveItems: readonly T[]) => ListExitEntry<T>[]
  /** Pins a row at its current slot while an async delete or confirmation modal finishes. */
  hold: (id: string, options?: Pick<ListExitOptions<T>, 'item'>) => void
  /** Releases a held row into its exit animation and schedules unmount after completion. */
  commit: (id: string, options?: ListExitOptions<T>) => void
  /** Starts the exit animation immediately without a prior hold phase. */
  begin: (id: string, options?: ListExitOptions<T>) => void
  /** Cancels a held or exiting row (for example when deletion fails or is undone). */
  cancel: (id: string) => void
  /** Clears all held/exiting snapshots (for example when switching list filters). */
  clear: () => void
  /** Returns true when `id` is currently animating out. */
  isExiting: (id: string) => boolean
  /** Returns true when `scopeKey` still holds or animates at least one removed row. */
  hasScope: (scopeKey: string) => boolean
  /** Returns all scope keys that currently hold or animate at least one removed row. */
  trackedScopes: () => string[]
}

function applyItemPatch<T>(current: T, patch?: T | ((item: T) => T)): T {
  if (patch === undefined) return current
  return typeof patch === 'function' ? (patch as (item: T) => T)(current) : patch
}

type RowSnapshot<T> = {
  scopeKey: string
  item: T
  afterId: string | null
  beforeId: string | null
  index: number
}

export function supportsListExitMotion(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof window.matchMedia !== 'function') return false
  return !window.matchMedia(REDUCED_MOTION_QUERY).matches
}

/**
 * Pure list merger that re-inserts removed items back into their last known
 * visual position while they are held or playing their exit transition.
 */
export function mergeListWithExits<T>(
  liveItems: readonly T[],
  trackedForScope: readonly TrackedListExit<T>[],
  getKey: (item: T) => string
): ListExitEntry<T>[] {
  const result: ListExitEntry<T>[] = liveItems.map((item) => ({ item, exiting: false }))
  if (trackedForScope.length === 0) return result

  const presentIds = new Set(liveItems.map(getKey))
  const missing = trackedForScope
    .filter((entry) => !presentIds.has(entry.id))
    .sort((left, right) => left.index - right.index)
  if (missing.length === 0) return result

  for (const entry of missing) {
    let insertAt = -1
    if (entry.afterId === null) {
      if (entry.beforeId !== null) {
        const beforeIdx = result.findIndex((row) => getKey(row.item) === entry.beforeId)
        insertAt = beforeIdx >= 0 ? beforeIdx : 0
      } else {
        insertAt = 0
      }
    } else {
      const afterIdx = result.findIndex((row) => getKey(row.item) === entry.afterId)
      if (afterIdx >= 0) {
        insertAt = afterIdx + 1
      } else if (entry.beforeId !== null) {
        const beforeIdx = result.findIndex((row) => getKey(row.item) === entry.beforeId)
        if (beforeIdx >= 0) insertAt = beforeIdx
      }
    }
    if (insertAt < 0) insertAt = Math.min(entry.index, result.length)
    result.splice(insertAt, 0, {
      item: entry.item,
      exiting: entry.phase === 'exiting',
      ...(entry.delayMs ? { delayMs: entry.delayMs } : {})
    })
  }
  return result
}

export function useListExitMotion<T>(
  getKey: (item: T) => string,
  durationMs: number = LIST_EXIT_CLEANUP_MS
): ListExitController<T> {
  const getKeyRef = useRef(getKey)
  getKeyRef.current = getKey

  const [tracked, setTracked] = useState<Record<string, TrackedListExit<T>>>({})
  const trackedRef = useRef(tracked)
  trackedRef.current = tracked

  const snapshotsRef = useRef<Map<string, RowSnapshot<T>>>(new Map())
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const clearTimer = useCallback((id: string): void => {
    const timer = timersRef.current.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    timersRef.current.delete(id)
  }, [])

  useEffect(() => () => {
    for (const timer of timersRef.current.values()) clearTimeout(timer)
    timersRef.current.clear()
  }, [])

  const scheduleCleanup = useCallback((id: string, extraDelayMs = 0): void => {
    clearTimer(id)
    const timer = setTimeout(() => {
      timersRef.current.delete(id)
      setTracked((current) => {
        if (!(id in current)) return current
        const next = { ...current }
        delete next[id]
        return next
      })
    }, durationMs + Math.max(0, extraDelayMs))
    timersRef.current.set(id, timer)
  }, [clearTimer, durationMs])

  const hold = useCallback((id: string, options?: Pick<ListExitOptions<T>, 'item'>): void => {
    if (!id || !supportsListExitMotion()) return
    const snapshot = snapshotsRef.current.get(id)
    if (!snapshot) return
    clearTimer(id)
    setTracked((current) => ({
      ...current,
      [id]: {
        ...snapshot,
        id,
        item: applyItemPatch(snapshot.item, options?.item),
        phase: 'held'
      }
    }))
  }, [clearTimer])

  const startExiting = useCallback((id: string, options?: ListExitOptions<T>): void => {
    if (!id) return
    if (!supportsListExitMotion()) {
      clearTimer(id)
      setTracked((current) => {
        if (!(id in current)) return current
        const next = { ...current }
        delete next[id]
        return next
      })
      return
    }
    const existing = trackedRef.current[id]
    const snapshot = existing ?? snapshotsRef.current.get(id)
    if (!snapshot) return
    const delayMs = options?.delayMs && options.delayMs > 0 ? options.delayMs : 0
    setTracked((current) => {
      const base = current[id] ?? snapshot
      return {
        ...current,
        [id]: {
          id,
          scopeKey: base.scopeKey,
          item: applyItemPatch(base.item, options?.item),
          afterId: base.afterId,
          beforeId: base.beforeId,
          index: base.index,
          phase: 'exiting',
          ...(delayMs > 0 ? { delayMs } : {})
        }
      }
    })
    scheduleCleanup(id, delayMs)
  }, [clearTimer, scheduleCleanup])

  const cancel = useCallback((id: string): void => {
    clearTimer(id)
    setTracked((current) => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }, [clearTimer])

  const clear = useCallback((): void => {
    for (const timer of timersRef.current.values()) clearTimeout(timer)
    timersRef.current.clear()
    setTracked((current) => (Object.keys(current).length === 0 ? current : {}))
  }, [])

  const merge = useCallback((scopeKey: string, liveItems: readonly T[]): ListExitEntry<T>[] => {
    const keyOf = getKeyRef.current
    const trackedForScope = Object.values(tracked).filter((entry) => entry.scopeKey === scopeKey)
    const merged = mergeListWithExits(liveItems, trackedForScope, keyOf)
    for (let i = 0; i < merged.length; i += 1) {
      const row = merged[i]
      if (!row || row.exiting) continue
      const rowId = keyOf(row.item)
      snapshotsRef.current.set(rowId, {
        scopeKey,
        item: row.item,
        afterId: i > 0 ? keyOf(merged[i - 1]!.item) : null,
        beforeId: i + 1 < merged.length ? keyOf(merged[i + 1]!.item) : null,
        index: i
      })
    }
    return merged
  }, [tracked])

  const isExiting = useCallback((id: string): boolean => tracked[id]?.phase === 'exiting', [tracked])
  const hasScope = useCallback(
    (scopeKey: string): boolean => Object.values(tracked).some((entry) => entry.scopeKey === scopeKey),
    [tracked]
  )
  const trackedScopes = useCallback(
    (): string[] => [...new Set(Object.values(tracked).map((entry) => entry.scopeKey))],
    [tracked]
  )

  return useMemo(() => ({
    merge,
    hold,
    commit: startExiting,
    begin: startExiting,
    cancel,
    clear,
    isExiting,
    hasScope,
    trackedScopes
  }), [cancel, clear, hasScope, hold, isExiting, merge, startExiting, trackedScopes])
}
