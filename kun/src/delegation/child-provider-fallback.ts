import type { HarnessGatewayBinding } from '../contracts/harness-gateway-binding.js'
import type { SubagentToolPolicy } from '../contracts/capabilities.js'
import type { ApprovalPolicy, ApprovalReviewer, SandboxMode } from '../contracts/policy.js'
import type { TurnClientSurface } from '../contracts/turns.js'
import type { HarnessCredentialMode, HarnessId } from '../contracts/harness.js'
import type { ThreadExecutionUnit } from '../contracts/threads.js'
import type { ChildExecutionState } from './delegation-runtime-base.js'
import type {
  ChildRunExecutor, ChildRunRecord, ChildReturnFormat, ChildRunLifecycleMetadata,
  ChildSourceEnvelope, ChildSecuritySnapshot
} from './delegation-runtime-contracts.js'
import { ChildResultExecutionError } from './child-result-materializer.js'

export type ChildExecutionArgs = {
  gatewayBinding?: HarnessGatewayBinding
  state: ChildExecutionState
  queuedAt: string
  profileName: string | undefined
  toolPolicy: SubagentToolPolicy
  resolvedModel: string | undefined
  resolvedProviderId: string | undefined
  resolvedAccountId: string | undefined
  resolvedSystemPrompt: string | undefined
  resolvedOmitBasePrompt: boolean
  resolvedAllowedTools: string[] | undefined
  resolvedBlockedTools: string[] | undefined
  resolvedBlockedMcpServers: string[] | undefined
  resolvedBlockedSkills: string[] | undefined
  skillsEnabled: boolean
  promptPreamble: string | undefined
  approvalPolicy: ApprovalPolicy | undefined
  sandboxMode: SandboxMode | undefined
  approvalReviewer: ApprovalReviewer
  clientSurface: TurnClientSurface | undefined
  agentSurface: 'code' | 'write' | 'design' | undefined
  guiDesignCanvas: boolean
  guiExcalidrawCanvas: boolean
  resolvedReasoningEffort: string | undefined
  resolvedServiceTier: 'priority' | undefined
  returnFormat: ChildReturnFormat
  ultraInvestigation?: boolean
  fastContext: boolean
  fastContextTasks: readonly import('./fast-context-evidence.js').FastContextTask[] | undefined
  fastContextHintPaths?: readonly string[] | undefined
  queueTimeoutMs: number | undefined
  workspace: string | undefined
  security: ChildSecuritySnapshot | undefined
  onRunning: ((childId: string, profile?: string, metadata?: ChildRunLifecycleMetadata) => Promise<void> | void) | undefined
  label: string | undefined
  parentThreadId: string
  parentTurnId: string
  prompt: string
  source: ChildSourceEnvelope | undefined
  clientRequestId: string | undefined
  harnessId: HarnessId | undefined
  credentialMode: HarnessCredentialMode | undefined
  /** Only meaningful on first delivery; resumes reuse the persisted thread. */
  executionUnit?: ThreadExecutionUnit
  controlPrompt: string | undefined
  resumeChild?: boolean
  signal: AbortSignal
}

type ParentRoute = NonNullable<ChildRunRecord['parentModelRoute']>

/** One host-owned continuation in the same session, after the provider's own retries. */
export async function executeWithProviderFallback(
  executor: ChildRunExecutor,
  input: Parameters<ChildRunExecutor>[0],
  record: ChildRunRecord,
  onFallback: (failure: ChildResultExecutionError, route: ParentRoute) => Promise<void>
): ReturnType<ChildRunExecutor> {
  try {
    return await executor(input)
  } catch (error) {
    const route = record.parentModelRoute
    if (
      input.signal.aborted || input.gatewayBinding || record.providerFallback || !route ||
      !(error instanceof ChildResultExecutionError) || error.failure?.source !== 'model' ||
      !fallbackRouteAllowed(route, input) ||
      (canonicalProvider(route.providerId) === canonicalProvider(input.providerId) &&
        route.model === input.model)
    ) throw error
    await onFallback(error, route)
    input.signal.throwIfAborted()
    // Append a turn instead of recreating the child: prior tool results and
    // mutations remain authoritative even if the provider failed mid-task.
    const continued = {
      ...input,
      ...route,
      accountId: route.accountId,
      reasoningEffort: route.reasoningEffort,
      serviceTier: route.serviceTier,
      resumeChild: true,
      providerFallbackContinuation: true,
      // The fallback turn appends a control prompt, so it is a distinct
      // request and must not reuse the original idempotency key.
      clientRequestId: undefined,
      controlPrompt: [
        input.controlPrompt,
        'The previous model provider failed. Continue the same task using the existing conversation and completed tool results. Do not repeat completed actions.'
      ].filter(Boolean).join('\n\n')
    }
    // Fast Context rebuilds one evidence pack over both turns, so its
    // execution count already includes the original provider's work.
    const total = (executed: number | undefined, current: number | undefined) =>
      executed ?? (error.toolInvocations ?? 0) + (current ?? 0)
    try {
      const result = await executor(continued)
      return { ...result, toolInvocations: total(result.evidencePack?.callStats?.executedCalls, result.toolInvocations) }
    } catch (fallbackError) {
      if (fallbackError instanceof ChildResultExecutionError) {
        throw new ChildResultExecutionError(fallbackError.message, fallbackError.result, {
          usage: fallbackError.usage ?? error.usage,
          toolInvocations: total(fallbackError.result.evidencePack?.callStats?.executedCalls, fallbackError.toolInvocations),
          failure: fallbackError.failure
        })
      }
      throw fallbackError
    }
  }
}

function fallbackRouteAllowed(
  route: ParentRoute,
  input: Parameters<ChildRunExecutor>[0]
): boolean {
  const security = input.security
  return (!security?.allowedModelProviderIds ||
    security.allowedModelProviderIds.some((id) => canonicalProvider(id) === canonicalProvider(route.providerId))) &&
    (!security?.allowedModelIds || security.allowedModelIds.includes(route.model))
}

function canonicalProvider(providerId: string | undefined): string {
  return providerId?.trim().toLowerCase() || 'default'
}
