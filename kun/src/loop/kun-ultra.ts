import type { ModelCapabilityMetadata, ModelReasoningEffort } from '../contracts/capabilities-core.js'
import { capabilityFieldKnown } from '../contracts/model-metadata-evidence.js'
import type { ToolResultTurnItem, TurnItem } from '../contracts/items.js'
import type { ModelToolSpec } from '../ports/model-client.js'

const DESCENDING_EFFORTS: readonly ModelReasoningEffort[] = ['max', 'xhigh', 'high', 'medium', 'low']

/** The agent strategy is resolved locally, including for a provider chosen during failover. */
export function highestSupportedModelEffort(capabilities: Pick<ModelCapabilityMetadata, 'supportsReasoning' | 'reasoning' | 'evidence'>): ModelReasoningEffort | undefined {
  const { reasoning } = capabilities
  if (capabilities.supportsReasoning === false || !reasoning || reasoning.requestProtocol === 'none' || !capabilityFieldKnown(capabilities, 'reasoning')) return undefined
  return DESCENDING_EFFORTS.find((effort) => reasoning.supportedEfforts.includes(effort))
}

export function supportsUltraParallelTools(capabilities: ModelCapabilityMetadata): boolean {
  return capabilities.supportsToolCalling && capabilities.parallelTools === true && capabilityFieldKnown(capabilities, 'parallelTools')
}

/** Assemble fresh guidance from this turn's visible results and the tools available on this step. */
export function kunUltraInstruction(input: {
  turnId: string
  history: readonly TurnItem[]
  tools: readonly Pick<ModelToolSpec, 'name'>[]
  unverifiedSourceChanges: boolean
}): string {
  const tools = new Set(input.tools.map((tool) => tool.name))
  let failedTool = false
  let receivedDelegation = false
  let checks = 0
  let reviewed = false
  let explored = false
  let verification: ToolResultTurnItem | undefined
  for (const item of input.history) {
    if (item.kind !== 'tool_result' || item.turnId !== input.turnId) continue
    if (item.isError) failedTool = true
    if (item.toolName === 'verify_changes') { verification = item; checks++ }
    if (item.callId.startsWith('call_kun_ultra_review_')) reviewed = true
    if (item.callId.startsWith('call_kun_ultra_alternatives_')) explored = true
    if (item.toolName === 'delegate_task') receivedDelegation = true
  }
  const instructions = [
    'Kun Ultra is active. Answer straightforward requests directly. For substantive tasks, identify the acceptance criteria, investigate the uncertainties that could change the result, and check the deliverable against those criteria.'
  ]
  if (explored) instructions.push('Compare the available alternatives against acceptance criteria and risk, choose a plan and avoid duplicating completed research.')
  if (reviewed) instructions.push('Inspect the independent review result. Resolve confirmed in-scope findings, check later edits separately, and disclose any review failure or remaining risks.')
  if (receivedDelegation) {
    instructions.push('A delegation response is available. Inspect what it actually completed, reconcile overlapping findings and verify material claims against the source. A queued child still needs a result.')
  } else if (tools.has('delegate_task')) {
    instructions.push('When independent workstreams would materially help, use delegate_task for bounded, non-overlapping work. Keep work on the critical path in the parent. Integrate the returned evidence before relying on it.')
  } else if (tools.has('fast_context')) {
    instructions.push('For repository investigation, group independent questions into one bounded fast_context request and verify the returned file evidence.')
  }
  if (input.unverifiedSourceChanges) {
    instructions.push(tools.has('verify_changes')
      ? 'Source files changed after the last recorded verify_changes attempt. Choose a relevant focused check, using verify_changes if appropriate, and inspect its outcome before claiming success.'
      : 'Source files changed. Check them against the available evidence and identify any validation that remains outstanding.')
  }
  if (verification) {
    const output = verification.output
    const status = output && typeof output === 'object' && 'status' in output ? output.status : undefined
    if (status === 'failed' && checks < 3 && !input.unverifiedSourceChanges) {
      instructions.push('Diagnose the failing check now. Repair only confirmed in-scope causes before finishing. Never weaken tests or change unrelated work. If blocked, report the failure and reason.')
    } else if (checks >= 3 && (status !== 'passed' || input.unverifiedSourceChanges)) {
      instructions.push('The Ultra verification budget is exhausted. Stop retrying, disclose unresolved failures or unverified edits and do not claim success.')
    } else if (verification.isError || status === 'failed' || status === 'skipped') {
      instructions.push('The latest verify_changes attempt failed or skipped checks. Resolve the gap within scope or report it explicitly.')
    }
  }
  if (failedTool) {
    instructions.push('A tool reported an error this turn. Reconcile it with subsequent evidence and distinguish recovered failures from outstanding ones.')
  }
  return instructions.join('\n')
}
