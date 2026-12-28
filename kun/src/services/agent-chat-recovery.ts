import { z } from 'zod'
import type { ThreadRecord } from '../contracts/threads.js'
import type { StartTurnRequest, Turn } from '../contracts/turns.js'
import { restartSourceIsCurrent } from '../domain/queue-execution-state.js'
import { looksLikeUpstreamStreamDisconnect } from '../loop/stream-disconnection-failure.js'
import { isRuntimeInterruption, isTransportDisconnect } from '../workbench-bridge/disconnect-recovery.js'
import { classifyRecoverableUsageLimit } from '../workbench-bridge/usage-limit-wait.js'
import { TurnConflictError } from './turn-conflict-error.js'
import type { TurnService } from './turn-service.js'

export const AgentRecoveryChoice = z.object({
  sourceTurnId: z.string().min(1).max(256), revision: z.number().int().nonnegative(),
  action: z.enum(['continue', 'when_ready'])
}).strict()
export type AgentRecoveryChoice = z.infer<typeof AgentRecoveryChoice>

// This is a new instruction in the same session, never a retry of the old input,
// attachments, pending tool calls, steering messages or approval decisions.
export const AGENT_RECOVERY_PROMPT = [
  'Continue the interrupted task in this conversation. Review the existing results and verify current state first.',
  'Do not repeat completed actions or replay tool calls. If a side effect is uncertain or context is missing, stop and ask the user.'
].join(' ')

/** Also used by the unattended restart coordinator, even for non-recoverable errors. */
export function isExternalChat(thread: ThreadRecord, turn: Turn): boolean {
  return !!turn.harnessId && turn.harnessId !== 'kun' && turn.clientSurface === 'gui' &&
    !thread.executionUnit && !thread.workbenchOrigin && !thread.taskOrigin && !thread.ownerExtensionId &&
    (thread.roomContext ? thread.roomContext.kind === 'conversation' : ['primary', 'fork'].includes(thread.relation)) &&
    (!turn.agentSurface || turn.agentSurface === 'code') && !turn.paperContext && !turn.sessionWatch &&
    !turn.messageSource && !turn.scheduledFor && !turn.planBuild && turn.orchestration !== 'graph' &&
    !turn.clientRequestId?.startsWith('canvas-browser:')
}

function failure(turn: Turn, end: number) {
  const code = turn.terminalCode ?? ''
  const message = turn.error ?? ''
  if (/abort|cancel|user_stop|policy_denied|auth|permission|billing|insufficient|credit/i.test(code) ||
    /\b(?:401|402|403|cancelled|canceled|aborted|billing)\b|insufficient[_ ](?:quota|balance|credit)|余额不足|欠费|用户取消/i.test(message)) return null
  if (isRuntimeInterruption(turn)) return { reason: 'restart' as const, readyAt: end }
  const claudeLimit = turn.harnessId === 'claude-code' && /\bhit your (?:session |weekly )?limit\b.{0,32}\bresets?\b/i.test(message)
  const limit = classifyRecoverableUsageLimit(claudeLimit ? `usage limit reached: ${message}` : message, code, end)
  if (limit) return { reason: limit.reason, readyAt: end + limit.waitMs }
  if (isTransportDisconnect(turn) || code === 'harness_crashed' || looksLikeUpstreamStreamDisconnect(message) ||
    /\b(?:ECONNRESET|EPIPE|connection (?:reset|closed unexpectedly)|websocket disconnected)\b/i.test(message)) {
    return { reason: 'disconnect' as const, readyAt: end + 15_000 }
  }
  return null
}

/** Derived only from persisted terminal metadata. Reopening never restarts a countdown or authorizes work. */
export function agentChatRecovery(thread: ThreadRecord | null, roomId?: string) {
  const turn = thread?.turns.at(-1)
  if (!thread || !turn || thread.roomContext?.roomId !== roomId || !isExternalChat(thread, turn) ||
    thread.status !== 'idle' || thread.goal?.status === 'active' || thread.pendingExecutionConfig ||
    !restartSourceIsCurrent(thread, turn.id) || thread.turns.some(t => t.status === 'running' || t.status === 'queued') ||
    turn.admissionPending || turn.steering.length || turn.steeringDeliveries?.length || turn.steeredToTurnId ||
    !turn.model || !turn.credentialMode || !turn.approvalPolicy || !turn.sandboxMode || !turn.approvalReviewer ||
    thread.approvalPolicy !== turn.approvalPolicy || thread.sandboxMode !== turn.sandboxMode ||
    thread.approvalReviewer !== turn.approvalReviewer || (thread.harnessId && thread.harnessId !== turn.harnessId)) return null
  const end = Date.parse(turn.finishedAt ?? '')
  const state = Number.isFinite(end) && failure(turn, end)
  return state ? { ...state, sourceTurnId: turn.id, revision: thread.revision ?? 0 } : null
}

export function checkRecovery(state: ReturnType<typeof agentChatRecovery>, input: AgentRecoveryChoice) {
  if (!state || state.sourceTurnId !== input.sourceTurnId || state.revision !== input.revision ||
    (input.action === 'when_ready' && Date.now() < state.readyAt)) throw new TurnConflictError('Stale or premature Agent continuation')
}

export async function continueAgentChat(thread: ThreadRecord, input: AgentRecoveryChoice, turns: TurnService,
  run: (threadId: string, turnId: string) => void) {
  checkRecovery(agentChatRecovery(thread), input)
  const source = thread.turns.at(-1)!
  const request: StartTurnRequest = {
    prompt: AGENT_RECOVERY_PROMPT, clientRequestId: `agent-recovery:${source.id}`,
    interruptedResume: { sourceTurnId: source.id }, enqueueIfBusy: false, clientSurface: 'gui',
    harnessId: source.harnessId, model: source.model, credentialMode: source.credentialMode,
    providerId: source.providerId, accountId: source.accountId, gatewayBinding: source.gatewayBinding,
    harnessAgentId: source.harnessAgentId, harnessSettings: source.harnessSettings,
    reasoningEffort: source.reasoningEffort, serviceTier: source.serviceTier,
    agentSurface: source.agentSurface, mode: source.mode, disableUserInput: source.disableUserInput,
    approvalPolicy: source.approvalPolicy, sandboxMode: source.sandboxMode, approvalReviewer: source.approvalReviewer
  }
  return turns.startTurn({ threadId: thread.id, request }, {
    expectedLatestFailedTurnId: source.id, expectedRecoveryRevision: input.revision,
    onAdmitted: ({ threadId, turnId }) => { run(threadId, turnId) }
  })
}
