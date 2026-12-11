import { z } from 'zod'
import { HarnessCredentialModeSchema, HarnessIdSchema } from './harness.js'

/**
 * How far a private Agent may reach into the user's Code and Work modes.
 * Ordinary Code tasks follow the source conversation's dispatch permission.
 * `confirm` and `auto` retain their legacy behavior for the other workbench
 * operations; `off` always disables that surface.
 */
export const WorkbenchCodePolicySchema = z.enum(['off', 'confirm', 'auto'])
export const WorkbenchWorkPolicySchema = z.enum(['off', 'read', 'confirm', 'auto'])

export const WORKBENCH_MAX_ACTIVE_TASKS_LIMIT = 5

/** Optional preferred Code Agent route applied when a Kun Agent omits execution.model on compatible tasks. */
export const WorkbenchDefaultCodeRouteSchema = z.object({
  harnessId: HarnessIdSchema,
  model: z.string().min(1).max(512),
  credentialMode: HarnessCredentialModeSchema.optional(),
  providerId: z.string().min(1).max(128).optional(),
  accountId: z.string().min(1).max(128).optional()
}).strict()
export type WorkbenchDefaultCodeRoute = z.infer<typeof WorkbenchDefaultCodeRouteSchema>

export const AgentWorkbenchPolicySchema = z.object({
  code: WorkbenchCodePolicySchema.default('confirm'),
  work: WorkbenchWorkPolicySchema.default('read'),
  /** Unfinished Code/Work tasks one Agent may have in flight at the same time. */
  maxActiveTasks: z.number().int().min(1).max(WORKBENCH_MAX_ACTIVE_TASKS_LIMIT).default(3),
  defaultCodeRoute: WorkbenchDefaultCodeRouteSchema.optional()
}).strict()
export type AgentWorkbenchPolicy = z.infer<typeof AgentWorkbenchPolicySchema>

export const DEFAULT_WORKBENCH_POLICY: AgentWorkbenchPolicy = AgentWorkbenchPolicySchema.parse({})

/** Missing or malformed stored policy always resolves to the conservative defaults. */
export function resolveWorkbenchPolicy(value: unknown, engine: 'kun' | 'external' = 'kun'): AgentWorkbenchPolicy {
  const parsed = AgentWorkbenchPolicySchema.safeParse(value ?? {})
  const policy = parsed.success ? parsed.data : DEFAULT_WORKBENCH_POLICY
  if (engine !== 'external') return policy
  // Kun's default read is not an external grant. Only an explicitly saved read opts in.
  const explicitRead = parsed.success && typeof value === 'object' && value !== null && 'work' in value && value.work === 'read'
  const { defaultCodeRoute: _ignored, ...base } = policy
  return { ...base, work: explicitRead ? 'read' : 'off' }
}

/** Agent tool names by the capability that gates them. */
export const DAILY_NOTES_READ_TOOLS = ['read_daily_notes', 'list_daily_notes'] as const
export const DAILY_NOTES_WRITE_TOOLS = ['add_daily_note_task', 'set_daily_note_task_done', 'update_daily_note_task',
  'move_daily_note_tasks', 'rollover_daily_note_tasks', 'delete_daily_note_task'] as const
export const DAILY_NOTES_TOOL_NAMES = [...DAILY_NOTES_READ_TOOLS, ...DAILY_NOTES_WRITE_TOOLS] as const
export const WORKBENCH_READ_CODE_TOOLS = ['list_code_projects', 'list_code_harnesses', 'search_code_threads', 'read_code_thread'] as const
export const WORKBENCH_WRITE_CODE_TOOLS = ['create_code_task', 'get_code_task', 'message_code_task', 'stop_code_task', 'add_board_card'] as const
export const WORKBENCH_READ_WORK_TOOLS = ['list_work_spaces', 'search_work_documents', 'read_work_document'] as const
export const WORKBENCH_WRITE_WORK_TOOLS = ['create_work_document', 'propose_work_edit', 'create_work_task'] as const
export const WORKBENCH_TOOL_NAMES = [
  ...WORKBENCH_READ_CODE_TOOLS, ...WORKBENCH_WRITE_CODE_TOOLS,
  ...WORKBENCH_READ_WORK_TOOLS, ...WORKBENCH_WRITE_WORK_TOOLS
] as const
export type WorkbenchToolName = typeof WORKBENCH_TOOL_NAMES[number]

/** Tools whose successful result puts a durable card in front of the user. */
export const WORKBENCH_CARD_TOOL_NAMES = [
  'create_code_task', 'add_board_card', 'create_work_document', 'propose_work_edit', 'create_work_task'
] as const

/** Tool names to advertise for a policy, frozen into the private thread's ceiling. */
export function workbenchToolNamesForPolicy(policy: AgentWorkbenchPolicy): WorkbenchToolName[] {
  const names: WorkbenchToolName[] = []
  if (policy.code !== 'off') names.push(...WORKBENCH_READ_CODE_TOOLS, ...WORKBENCH_WRITE_CODE_TOOLS)
  if (policy.work !== 'off') names.push(...WORKBENCH_READ_WORK_TOOLS)
  if (policy.work === 'confirm' || policy.work === 'auto') names.push(...WORKBENCH_WRITE_WORK_TOOLS)
  return names
}
