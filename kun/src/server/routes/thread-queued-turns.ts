import { QueuedTurnsResponseSchema } from '../../contracts/turns.js'
import { isQueueExecutionBlocked } from '../../domain/queue-execution-state.js'
import type { ThreadService } from '../../services/thread-service.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import { loadThreadMetadata } from './thread-projection.js'

/**
 * List the durable turns still waiting in a thread's queue. The renderer uses
 * this to reconcile locally-persisted rows after a crash between admission and
 * local persistence: each row matched by clientRequestId (or turn id) is
 * promoted back to in_flight so cancel/reorder keeps working.
 */
export async function getQueuedTurns(
  service: ThreadService,
  threadId: string
): Promise<JsonResponse> {
  const thread = await loadThreadMetadata(service, threadId)
  if (!thread) {
    return jsonResponse(
      { code: 'not_found', message: `thread not found: ${threadId}` },
      404
    )
  }
  const queuedTurns = thread.turns
    .filter((turn) => turn.status === 'queued' && !turn.admissionPending)
    .map((turn, index) => {
      // Phone admissions have no desktop draft. Keep other ordinary prompts private.
      if (!turn.scheduledFor && turn.clientSurface === 'api' && /^mobile-[a-f0-9]{64}$/.test(turn.clientRequestId ?? '')) {
        return { turnId: turn.id, clientRequestId: turn.clientRequestId, position: index,
          createdAt: turn.createdAt, displayText: turn.prompt }
      }
      if (!turn.scheduledFor) {
        return {
          turnId: turn.id,
          ...(turn.clientRequestId ? { clientRequestId: turn.clientRequestId } : {}),
          position: index,
          createdAt: turn.createdAt
        }
      }
      const userItem = turn.items.find((item) => item.kind === 'user_message')
      const displayText = userItem && 'displayText' in userItem && typeof userItem.displayText === 'string'
        ? userItem.displayText
        : undefined
      return {
        turnId: turn.id,
        ...(turn.clientRequestId ? { clientRequestId: turn.clientRequestId } : {}),
        position: index,
        createdAt: turn.createdAt,
        scheduledFor: turn.scheduledFor,
        ...(turn.scheduleTimeZone ? { scheduleTimeZone: turn.scheduleTimeZone } : {}),
        ...(turn.scheduleMissedPolicy ? { scheduleMissedPolicy: turn.scheduleMissedPolicy } : {}),
        ...(turn.scheduleMissedAt ? { scheduleMissedAt: turn.scheduleMissedAt } : {}),
        ...(turn.prompt ? { prompt: turn.prompt } : {}),
        ...(displayText ? { displayText } : {}),
        ...(turn.model ? { model: turn.model } : {}),
        ...(turn.mode ? { mode: turn.mode } : {})
      }
    })
  const pendingAdmissions = thread.turns.filter((turn) => turn.admissionPending)
    .map((turn) => ({ turnId: turn.id, clientRequestId: turn.clientRequestId, createdAt: turn.createdAt }))
  const settledTurns = thread.turns.filter((turn) => turn.status !== 'queued' && !turn.admissionPending && turn.clientRequestId)
    .map((turn) => ({ turnId: turn.id, clientRequestId: turn.clientRequestId, status: turn.status, terminalCode: turn.terminalCode }))
  const queueBlocked = isQueueExecutionBlocked(thread)
  const queuePauseReason = thread.queueControl?.reason
  return jsonResponse(QueuedTurnsResponseSchema.parse({ queuedTurns,
    ...(queueBlocked ? { queueBlocked: true } : {}),
    ...(queuePauseReason ? { queuePauseReason } : {}),
    ...(pendingAdmissions.length ? { pendingAdmissions } : {}),
    ...(settledTurns.length ? { settledTurns } : {})
  }))
}
