import { isQuotaFailure } from '../../../../kun/src/contracts/quota-coordination'
import type { CoreModelRequestFailureJson } from '../agent/kun-contract-runtime'
import type { ChatState } from './chat-store-types'
import type { PreparedThreadSend } from './chat-store-thread-send-direct-types'

/** A saved choice names an exact subscription and model, not a row index or a provider brand. */
export type QuotaChoice = { id: string; agent: string; preset: string; model: string }
export type QuotaOrder = {
  enabled: boolean
  plans: QuotaChoice[]
  agents: (QuotaChoice | 'kun')[]
  policy: 'confirm' | 'notify'
  fallback: 'wait' | 'pause' | 'background'
  strategy?: import('../../../../kun/src/contracts/quota-coordination').QuotaStrategy
}

/** Memory only. An automatic continuation can only consume the tail of the original order. */
export type QuotaContinuation = {
  owner: string
  order: QuotaOrder
  remaining: QuotaChoice[]
  recovered: boolean
  summaryOnly: boolean
  /** Only these admission constraints go to the host, never the list of backups. */
  lease?: string
  expectedLatestTurnId: string | null
}

export type QuotaTurn = {
  threadId: string
  turnId: string
  harnessId: string
  providerId: string
  accountId: string
  credentialMode: string
  model: string
  mode: string
  execution: Partial<NonNullable<ChatState['composerExecutionSettings']>>
  continuation?: QuotaContinuation
}

// Bind to the event stream opened by a successful local send, never history,
// an imported thread, a background task, another window, or a replay sink.
export function quotaAdmission(input: PreparedThreadSend, threadId: string, turnId: string): QuotaTurn | undefined {
  const message = input.submittedMessageForQueue
  if (input.context.get().route !== 'chat' || input.queued || input.orchestration !== 'direct' ||
      input.composerGatewayBinding || input.messageSource || input.guiDesignMode || input.guiDesignCanvas ||
      input.guiExcalidrawCanvas || input.writeContext || message.paperContext || message.guiPlan || message.planBuild ||
      message.subagentResume || (input.requestedAgentSurface && input.requestedAgentSurface !== 'code') ||
      (input.mode && input.mode !== 'agent' && input.mode !== 'auto')) return undefined
  const { approvalPolicy, sandboxMode, approvalReviewer } = message
  return {
    threadId, turnId, model: input.composerModel, harnessId: input.composerHarnessId,
    providerId: input.composerProviderId, accountId: input.composerAccountId, credentialMode: input.composerCredentialMode,
    mode: input.mode || 'agent', execution: { approvalPolicy, sandboxMode, approvalReviewer },
    continuation: input.overrides?.quotaContinuation
  }
}

export function quotaExhausted(turn: QuotaTurn, state: ChatState, turnId: string | undefined, error: unknown): boolean {
  if (!turnId || turnId !== turn.turnId || turnId !== state.currentTurnId || !state.busy ||
      state.activeThreadId !== turn.threadId || state.route !== 'chat' || state.threadLoadingId ||
      state.queuedMessages.length || state.currentTurnOrchestration === 'graph') return false
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  let terminal: { code?: string; message?: string; modelRequestFailure?: CoreModelRequestFailureJson } = {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') terminal = parsed
  } catch { terminal.message = raw }
  // Only an empty terminal can inherit a previous error. An earlier failed
  // attempt in the same turn must not override a later cancellation or 429.
  const generic = !terminal.message || terminal.message === 'Kun turn failed'
  let detail: Extract<ChatState['blocks'][number], { kind: 'system' }> | undefined
  if (generic && !terminal.modelRequestFailure) {
    for (let i = state.blocks.length - 1; i >= 0; i--) {
      const item = state.blocks[i]
      if (item.kind === 'system' && item.runtimeError && item.turnId === turnId &&
          item.severity !== 'warning' && item.severity !== 'info') {
        detail = item
        break
      }
    }
  }
  const code = terminal.code || detail?.code || ''
  return isQuotaFailure(code, generic ? detail?.text || '' : terminal.message!,
    terminal.modelRequestFailure ?? detail?.modelRequestFailure, turn.harnessId, turn)
}

const listeners = new Set<(turn: QuotaTurn) => void>()
export function subscribeQuotaFailures(listener: (turn: QuotaTurn) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function publishQuotaFailure(turn: QuotaTurn): void {
  for (const listener of listeners) listener(turn)
}
