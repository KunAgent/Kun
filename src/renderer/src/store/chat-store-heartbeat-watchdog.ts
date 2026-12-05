import i18n from '../i18n'
import { getProvider } from '../agent/registry'
import type { ChatState } from './chat-store-types'
import { settlePendingRuntimeWorkAfterInterrupt } from './chat-store-runtime-helpers'
import { BUSY_WATCHDOG_MS, MAX_BUSY_RECOVERY_ATTEMPTS } from './chat-store-runtime-notifications'
import { finalizeTurnTiming, flushLiveBlocks } from './chat-store-runtime-projection-support'
import { armBusyWatchdog as armBusyWatchdogImpl } from './chat-store-schedulers'

const QUEUE_BLOCKING_RUNTIME_ERROR_CODES = new Set([
  'owner_lease_expired',
  'orphaned_after_restart'
])

export function isQueueBlockingRuntimeErrorCode(code: string | null | undefined): boolean {
  return Boolean(code && QUEUE_BLOCKING_RUNTIME_ERROR_CODES.has(code))
}

export function armBusyWatchdog(
  set: (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void,
  get: () => ChatState
): void {
  armBusyWatchdogImpl(set, get, {
    timeoutMs: BUSY_WATCHDOG_MS,
    maxAttempts: MAX_BUSY_RECOVERY_ATTEMPTS,
    finalizeBusyState: finalizeTurnTiming,
    // Settle stuck running/pending blocks alongside the live flush: a
    // timed-out turn that leaves a tool block "running" keeps
    // hasPendingRuntimeWork true, which queues every later message
    // forever ("queued, sends after current reply") with nothing to
    // drain it.
    flushLiveBlocks: (state, base) => {
      const flushed = flushLiveBlocks(state, base)
      const blocks = settlePendingRuntimeWorkAfterInterrupt(flushed.blocks ?? state.blocks)
      return { ...flushed, blocks }
    },
    busyTimeoutMessage: () => i18n.t('common:busyTimeout', { minutes: Math.round((BUSY_WATCHDOG_MS * MAX_BUSY_RECOVERY_ATTEMPTS) / 60_000) })
  })
}

/**
 * Pure heartbeats prove SSE transport liveness without proving the turn is
 * still executing. After a full watchdog window with only heartbeats and zero
 * real turn events, quietly probe `/state`: if the backend has no active turn,
 * settle the stuck projection without flashing a recovery error banner.
 */
export function createHeartbeatStaleBusyProbe(input: {
  threadId: string
  timeoutMs: number
  get: () => ChatState
  isCurrentStream: () => boolean
  reconcileIdle: () => void
}): {
  noteRealActivity: () => void
  onHeartbeat: () => void
} {
  let lastRealActivityAtMs = Date.now()
  let lastProbeAtMs = 0
  let probing = false

  return {
    noteRealActivity: () => {
      lastRealActivityAtMs = Date.now()
    },
    onHeartbeat: () => {
      if (!input.threadId || !input.isCurrentStream()) return
      if (!input.get().busy || probing) return
      const now = Date.now()
      if (now - lastRealActivityAtMs < input.timeoutMs) return
      if (lastProbeAtMs > 0 && now - lastProbeAtMs < input.timeoutMs) return
      const provider = getProvider()
      if (typeof provider.getThreadState !== 'function') return
      probing = true
      lastProbeAtMs = now
      void provider.getThreadState(input.threadId)
        .then((runtimeState) => {
          if (!input.isCurrentStream() || !input.get().busy) return
          if (runtimeState.activeTurn === null) {
            input.reconcileIdle()
          }
        })
        .catch(() => undefined)
        .finally(() => {
          probing = false
        })
    }
  }
}
