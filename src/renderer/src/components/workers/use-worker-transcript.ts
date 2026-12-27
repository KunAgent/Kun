import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatBlock } from '../../agent/types'
import type { ThreadDetail, ThreadEventSink } from '../../agent/provider-types'
import { getProvider } from '../../agent/registry'
import { formatRuntimeError } from '../../lib/format-runtime-error'
import { noteThreadLiveActivity } from '../../store/thread-live-activity'
import { threadSnapshotLooksRunning } from '../../store/chat-store-runtime-helpers'

function mergeBlocks(older: ChatBlock[], latest: ChatBlock[]): ChatBlock[] {
  const byId = new Map(older.map((block) => [block.id, block]))
  for (const block of latest) byId.set(block.id, block)
  return [...byId.values()]
}

/** A visible inspector owns exactly one cancellable worker subscription. */
export function useWorkerTranscript(workerId: string, activityStamp: string | undefined, snapshotDelay?: number) {
  const [snapshot, setSnapshot] = useState<{ workerId: string; detail: ThreadDetail; predictionTurnId?: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const generation = useRef(0)
  const scope = useRef<AbortController | null>(null)
  const refreshLive = useRef<() => void>(() => undefined)
  const history = useRef<ChatBlock[]>([])
  const historyPage = useRef<Pick<ThreadDetail, 'historyCursor' | 'hasMoreHistory'> | null>(null)
  const historyScope = useRef('')
  const cadence = useRef(snapshotDelay)
  const promote = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const previous = cadence.current
    cadence.current = snapshotDelay
    if (snapshotDelay !== undefined && previous !== undefined && snapshotDelay < previous) promote.current()
  }, [snapshotDelay])
  const provider = getProvider()
  // Old runtimes without subscriptions can still refresh from activity.
  const fallbackStamp = typeof provider.subscribeThreadEvents === 'function' ? '' : activityStamp

  useEffect(() => {
    const key = `${workerId}:${refresh}`
    if (historyScope.current !== key) {
      history.current = []
      historyPage.current = null
      historyScope.current = key
    }
    const current = ++generation.current
    const controller = new AbortController()
    scope.current = controller
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    let reading = false
    let again = false
    let urgent = false
    let previous: ThreadDetail | undefined
    let terminal: { id: string; seq?: number } | undefined
    let latestObservedTurn: { id: string; seq?: number } | undefined
    setLoading(true)
    setLoadingOlder(false)
    setError(null)
    const alive = (): boolean => !controller.signal.aborted && current === generation.current
    const superseded = (id: string, seq: number): boolean => Boolean(latestObservedTurn && latestObservedTurn.id !== id &&
      (latestObservedTurn.seq === undefined || seq < latestObservedTurn.seq))
    const read = async (): Promise<ThreadDetail | undefined> => {
      if (reading) { again = true; return }
      reading = true
      try {
        const detail = await provider.getThreadDetail(workerId, { signal: controller.signal, priority: 'background' })
        if (!alive()) return
        const lastTurn = detail.latestTurnId
        const completed = detail.latestTurnStatus === 'completed' && !workerTurnRunning(detail) && lastTurn
        const observedCompletion = terminal?.id === lastTurn && (terminal?.seq === undefined || detail.latestSeq >= terminal.seq)
        const transitioned = previous && workerTurnRunning(previous) &&
          (previous.activeTurn?.id ?? previous.latestTurnId) === lastTurn
        setSnapshot((current) => ({ workerId, detail: {
          ...detail,
          blocks: mergeBlocks(history.current, detail.blocks),
          ...historyPage.current
        }, predictionTurnId: completed && !superseded(completed, detail.latestSeq) &&
          (observedCompletion || transitioned || (current?.workerId === workerId && current.predictionTurnId === completed))
          ? completed : undefined }))
        previous = detail
        setError(null)
        return detail
      } catch (cause) {
        if (alive()) setError(formatRuntimeError(cause))
        return undefined
      } finally {
        reading = false
        if (alive()) {
          setLoading(false)
          if (again) { again = false; schedule() }
        }
      }
    }
    let due = 0
    const schedule = (): void => {
      if (!alive() || refreshTimer !== undefined) return
      const delay = urgent ? 32 : cadence.current ?? 600
      due = performance.now() + delay
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined
        if (!reading) urgent = false
        void read()
      }, delay)
    }
    const expedite = (): void => {
      if (!alive()) return
      if (cadence.current !== undefined && !urgent) {
        urgent = true
        clearTimeout(refreshTimer)
        refreshTimer = undefined
      }
      schedule()
    }
    // Returning to overview can promote dozens of cards together. Only shorten
    // an outstanding deadline; never restart a regular timer on repeated zoom.
    promote.current = () => {
      if (refreshTimer === undefined || urgent || cadence.current === undefined) return
      const delay = cadence.current
      if (delay <= 250) { expedite(); return }
      if (due <= performance.now() + delay) return
      clearTimeout(refreshTimer)
      refreshTimer = undefined
      schedule()
    }
    refreshLive.current = () => {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
      urgent = reading && cadence.current !== undefined
      if (alive()) void read()
    }
    // Keep the current transcript on screen until the refetch replaces it;
    // only its stale paging cursor is dropped so "load earlier" cannot mix
    // pre-reset history into the new snapshot.
    const resetHistory = (): void => {
      if (!alive()) return
      history.current = []
      historyPage.current = null
      setSnapshot((previous) => previous?.workerId === workerId ? { ...previous, detail: {
        ...previous.detail, hasMoreHistory: false, historyCursor: undefined
      } } : previous)
      schedule()
    }
    const sink: ThreadEventSink = {
      // The live row's "no new output" notice reads this thread's last event.
      onSeq: () => noteThreadLiveActivity(workerId), onDeltas: schedule, onAssistantItem: schedule,
      onUserMessage: (event, seq) => {
        if (!alive()) return
        if (event.turnId && (seq === undefined || seq > (previous?.latestSeq ?? 0))) {
          latestObservedTurn = { id: event.turnId, seq }
          setSnapshot((current) => current?.workerId === workerId && current.predictionTurnId &&
            current.predictionTurnId !== event.turnId ? { ...current, predictionTurnId: undefined } : current)
        }
        expedite()
      },
      onTool: schedule,
      onCompaction: resetHistory,
      onThreadUpdated: resetHistory,
      onApproval: expedite, onApprovalStatus: expedite, onUserInput: expedite,
      onUserInputStatus: expedite, onGoal: schedule, onRuntimeStatus: schedule,
      onTurnComplete: (event) => {
        if (!alive()) return
        if (event && (event.child || (event.threadId && event.threadId !== workerId))) return
        if (event?.turnId && (event.seq === undefined || event.seq > (previous?.latestSeq ?? 0))) {
          if (event.seq === undefined || latestObservedTurn?.seq === undefined || event.seq >= latestObservedTurn.seq) {
            latestObservedTurn = { id: event.turnId, seq: event.seq }
          }
          terminal = event.status === 'completed' ? { id: event.turnId, seq: event.seq } : undefined
        }
        expedite()
      },
      onError: (cause) => { if (alive()) setError(formatRuntimeError(cause)) }
    }
    void read().then((detail) => {
      if (!detail || !alive() || !provider.subscribeThreadEvents) return
      return provider.subscribeThreadEvents(workerId, detail.latestSeq, sink, controller.signal)
    }).catch((cause: unknown) => { if (alive()) setError(formatRuntimeError(cause)) })
    return () => {
      promote.current = () => {}
      controller.abort()
      clearTimeout(refreshTimer)
      refreshLive.current = () => undefined
      generation.current += 1
    }
  }, [workerId, refresh, fallbackStamp, provider])

  const detail = snapshot?.workerId === workerId ? snapshot.detail : null
  const loadOlder = useCallback(async (): Promise<void> => {
    if (loadingOlder || !detail?.hasMoreHistory || !detail.historyCursor) return
    const current = generation.current
    setLoadingOlder(true)
    try {
      const older = await provider.getThreadDetail(workerId, {
        before: detail.historyCursor, signal: scope.current?.signal, priority: 'background'
      })
      if (current !== generation.current) return
      history.current = mergeBlocks(older.blocks, detail.blocks)
      historyPage.current = { historyCursor: older.historyCursor, hasMoreHistory: older.hasMoreHistory }
      setSnapshot((previous) => previous?.workerId === workerId ? { ...previous, detail: {
        ...previous.detail, blocks: mergeBlocks(older.blocks, previous.detail.blocks),
        historyCursor: older.historyCursor, hasMoreHistory: older.hasMoreHistory
      } } : previous)
    } catch (cause) {
      if (current === generation.current) setError(formatRuntimeError(cause))
    } finally {
      if (current === generation.current) setLoadingOlder(false)
    }
  }, [detail, loadingOlder, provider, workerId])

  const predictionTurnId = snapshot?.workerId === workerId ? snapshot.predictionTurnId : undefined
  return { detail, predictionTurnId, loading, loadingOlder, error, loadOlder, refreshLive: () => refreshLive.current(),
    refresh: () => { setSnapshot(null); setRefresh((value) => value + 1) } }
}

export function workerTurnRunning(detail: ThreadDetail): boolean {
  return detail.activeTurn !== undefined
    ? Boolean(detail.activeTurn)
    : threadSnapshotLooksRunning(detail.blocks, detail.threadStatus, detail.latestTurnStatus)
}
