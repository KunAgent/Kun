import type { NormalizedThread } from '../agent/types'
import { threadLooksRunning } from './chat-store-runtime-helpers'

type ThreadActivity = Pick<NormalizedThread, 'latestSeq' | 'turnCount' | 'latestTurnId' | 'latestTurnStatus' | 'status'> & {
  activeTurn?: { id: string; status: string } | null
}

function advanced(value?: number, previous?: number): boolean {
  return value !== undefined && previous !== undefined && value > previous
}

function withActivity(thread: NormalizedThread, activity: ThreadActivity): NormalizedThread {
  const running = threadLooksRunning(activity)
  const latestTurnStatus =
    activity.activeTurn === null && activity.latestTurnStatus?.trim().toLowerCase() === 'queued'
      ? undefined
      : activity.latestTurnStatus
  return {
    ...thread,
    status: thread.archived ? thread.status : running ? 'running' : 'idle',
    latestSeq: activity.latestSeq ?? thread.latestSeq,
    turnCount: activity.turnCount ?? thread.turnCount,
    latestTurnId: activity.latestTurnId,
    latestTurnStatus
  }
}

export function normalizeListedThreadActivity(listed: NormalizedThread, local?: NormalizedThread): NormalizedThread {
  if (local) {
    const stale = advanced(local.latestSeq, listed.latestSeq) || advanced(local.turnCount, listed.turnCount)
    const newTurn = advanced(listed.turnCount, local.turnCount)
    const differentId = listed.latestTurnId && local.latestTurnId && listed.latestTurnId !== local.latestTurnId
    // A cursor can advance on metadata alone. Without turn details or an increased
    // turn count, keep the confirmed activity until the separate state read lands.
    const missingDetails = !differentId && !listed.latestTurnStatus && local.latestTurnStatus
    const ambiguousId = differentId && !advanced(listed.latestSeq, local.latestSeq)
    const settled = local.latestTurnId && listed.latestTurnId === local.latestTurnId &&
      local.latestTurnStatus && !threadLooksRunning(local) && threadLooksRunning(listed)
    if (stale || settled || (!newTurn && (missingDetails || ambiguousId))) return withActivity(listed, local)
  }
  return !listed.archived && listed.status?.trim().toLowerCase() === 'running' && !threadLooksRunning(listed)
    ? { ...listed, status: 'idle' }
    : listed
}

/** Turn IDs are opaque. A different ID needs a newer cursor or a list row identifying the new turn. */
export function runtimeStateMatchesThread(state: ThreadActivity, current: ThreadActivity, listed?: ThreadActivity): boolean {
  if (advanced(current.latestSeq, state.latestSeq) || advanced(listed?.latestSeq, state.latestSeq)) return false
  const newerState = advanced(state.latestSeq, current.latestSeq)
  const newerListedTurn = advanced(listed?.turnCount, current.turnCount)
  if (current.latestTurnId && state.latestTurnId) {
    if (current.latestTurnId === state.latestTurnId) {
      if (newerListedTurn) return false // The read still describes the previous turn.
    } else {
      return newerState || newerListedTurn || (listed?.latestTurnId === state.latestTurnId &&
        !advanced(current.turnCount, listed.turnCount) && !advanced(current.latestSeq, listed.latestSeq))
    }
  }
  return !(current.latestTurnStatus && !threadLooksRunning(current) && threadLooksRunning(state) && !newerState)
}

export function applyThreadRuntimeState(thread: NormalizedThread, state: ThreadActivity): NormalizedThread {
  return withActivity(thread, { ...state, latestTurnId: state.latestTurnId ?? thread.latestTurnId })
}

export function collectRunningWatchTargets(
  threads: readonly NormalizedThread[],
  options: {
    activeThreadId: string | null
    watchTurnCompletion: Record<string, boolean>
    watchLimit: number
  }
): string[] {
  const capacity = Math.max(0, options.watchLimit - Object.keys(options.watchTurnCompletion).length)
  if (capacity === 0) return []
  return threads.flatMap((thread) => {
    if (
      thread.id === options.activeThreadId ||
      thread.archived === true ||
      options.watchTurnCompletion[thread.id] === true ||
      !threadLooksRunning(thread)
    ) return []
    return [thread.id]
  }).slice(0, capacity)
}
