import type { RuntimeQueuedTurnsSnapshot } from './queued-message-persistence'

/**
 * A lightweight reference to one durable queued turn, as returned by the
 * runtime's `GET /v1/threads/:id/queued-turns` endpoint.
 */
export type RuntimeQueuedTurnRef = {
  turnId: string
  clientRequestId?: string
  position?: number
  status?: string
  terminalCode?: string
  queueBlocked?: boolean
  scheduledFor?: string
  scheduleTimeZone?: string
  scheduleMissedPolicy?: 'pause' | 'send_immediately'
  scheduleMissedAt?: string
  prompt?: string
  displayText?: string
  model?: string
  mode?: string
}

/**
 * Best-effort fetch of the runtime queue for a thread. Returns `undefined` when
 * the provider does not support queue lookup or the call fails, so callers can
 * fall back to evidence-based reconciliation without blocking thread loading.
 */
export async function fetchRuntimeQueuedTurnsBestEffort(
  provider: {
    getQueuedTurns?: (threadId: string) => Promise<{
      queuedTurns: readonly RuntimeQueuedTurnRef[]; settledTurns?: readonly RuntimeQueuedTurnRef[]
      pendingAdmissions?: readonly RuntimeQueuedTurnRef[]
      queueBlocked?: boolean
    }>
  },
  threadId: string
): Promise<RuntimeQueuedTurnsSnapshot | undefined> {
  if (typeof provider.getQueuedTurns !== 'function') return undefined
  try {
    const response = await provider.getQueuedTurns(threadId)
    const queued = response.queueBlocked
      ? response.queuedTurns.map((turn) => ({ ...turn, queueBlocked: true }))
      : response.queuedTurns
    const combined: RuntimeQueuedTurnRef[] = [
      ...queued,
      ...(response.settledTurns ?? []),
      ...(response.pendingAdmissions ?? []).map((turn) => ({ ...turn, status: 'admission_pending' }))
    ]
    return response.queueBlocked
      ? Object.assign(combined, { queueBlocked: true as const })
      : combined
  } catch {
    return undefined
  }
}
