import { confirmsExecution } from '../shared/execution-intent.js'
import type { TurnItem } from '../contracts/items.js'
import type { SteeringEntry, Turn } from '../contracts/turns.js'
import type { ModelToolSpec } from '../ports/model-client.js'
import { isVerificationCommand } from '../process/verification-command.js'
import {
  delegationRestriction, executionConstraints, usesDelegationGuard, WORKER_ASSIGNMENT_TOOLS,
  type ExecutionConstraints
} from '../shared/ultra-routing.js'

/** Only user-authored messages in this turn can tighten the initial request.
 * Pending entries cover steering accepted while the provider was streaming. */
export function turnExecutionPolicy(turn: Turn, history: readonly TurnItem[], pending: readonly SteeringEntry[] = []) {
  if (!usesDelegationGuard(turn)) return
  const policy = executionConstraints(turn.prompt)
  function apply({ text, messageSource, attachmentIds }: SteeringEntry, delivered = false) {
    const next = executionConstraints(text)
    policy.sensitive ||= next.sensitive
    // Host notifications (e.g. “no live worker”) aren't user instructions.
    if (messageSource) return
    // Only delivered messages have a durable order. Pending guidance may
    // restrict a streaming call but must never authorize it retroactively.
    if (delivered && policy.requireConfirmation && !attachmentIds?.length && confirmsExecution(text)) {
      policy.requireConfirmation = false
      return
    }
    policy.allowRetries &&= next.allowRetries
    policy.allowDelegation &&= next.allowDelegation
    policy.allowParallelExecution &&= next.allowParallelExecution
    policy.allowTools &&= next.allowTools
    policy.allowShell &&= next.allowShell
    policy.allowTests &&= next.allowTests
    policy.allowEdits &&= next.allowEdits
    policy.requireConfirmation ||= next.requireConfirmation
  }
  for (const item of history) {
    if (item.turnId === turn.id && item.kind === 'user_message') apply(item, true)
  }
  for (const receipt of turn.steeringDeliveries ?? []) if (!receipt.delivered) apply(receipt)
  for (const entry of pending) apply(entry)
  return policy
}

const fanOut = new Set<string>([...WORKER_ASSIGNMENT_TOOLS, 'ultra_plan', 'delegate_task', 'fast_context',
  'generate_subagent', 'design_component', 'task_graph', 'graph_create_run', 'graph_define_plan',
  'graph_patch_run', 'graph_review_node'])
const checks = new Set(['verify_changes', 'workspace_run_checks'])
const mutations = new Set(['edit', 'write', 'apply_patch', 'workspace_integrate'])
const observation = new Map([
  ['graph_control_run', ['inspect', 'pause', 'cancel']],
  ['graph_supervise_node', ['overview', 'inspect', 'wait']]
])

function restrictedActions(policy: ExecutionConstraints, name: string) {
  if (delegationRestriction(policy)) return observation.get(name)
  if (!policy.allowRetries && name === 'graph_control_run') return ['inspect', 'pause', 'resume', 'cancel']
}

type Tool = Pick<ModelToolSpec, 'name' | 'toolKind'>
export function toolAllowed(policy: ExecutionConstraints, tool: Tool): boolean {
  const { name, toolKind } = tool
  if (!policy.allowTools) return false
  if (delegationRestriction(policy) && fanOut.has(name)) return false
  if ((!policy.allowTests || !policy.allowShell || policy.requireConfirmation) && checks.has(name)) return false
  if ((!policy.allowEdits || policy.requireConfirmation) && (mutations.has(name) || toolKind === 'file_change')) return false
  if (name === 'bash' || name === 'background_shell' || toolKind === 'command_execution') {
    return policy.allowShell && policy.allowEdits && !policy.requireConfirmation
  }
  return true
}

export function callAllowed(policy: ExecutionConstraints, tool: Tool, args: Record<string, unknown>): boolean {
  if (!toolAllowed(policy, tool)) return false
  const actions = restrictedActions(policy, tool.name)
  if (actions) return typeof args.action === 'string' && actions.includes(args.action)
  if (!policy.allowTests) {
    if (tool.name === 'background_shell' && args.action === 'write') return false
    if (tool.name === 'bash' || tool.toolKind === 'command_execution') {
      return typeof args.command === 'string' && !isVerificationCommand(args.command)
    }
  }
  return true
}

/** Narrow the model-facing schema without mutating the frozen catalog. Calls
 * are independently checked even when a provider ignores its schema. */
export function policyTools<T extends ModelToolSpec>(tools: readonly T[], policy?: ExecutionConstraints): T[] {
  if (!policy) return [...tools]
  return tools.filter(tool => toolAllowed(policy, tool)).map(tool => {
    const actions = restrictedActions(policy, tool.name)
    if (!actions) return tool
    const properties = tool.inputSchema.properties as Record<string, unknown> | undefined
    return { ...tool, description: `Only ${actions.join(', ')} are available for this turn.`,
      inputSchema: { ...tool.inputSchema, properties: { ...properties, action: { type: 'string', enum: actions } } } }
  })
}
