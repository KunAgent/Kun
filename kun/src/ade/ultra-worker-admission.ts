import { z } from 'zod'
import { scopePath } from '../contracts/ultra-plan.js'
import type { AgentDispatchIntent } from '../contracts/agent-dispatch-intents.js'
import type { WorkerCapacity } from '../contracts/ade.js'
import type { ManagerRuntimeDeps } from './manager-runtime-deps.js'
import { WorkerCreateInputSchema, type WorkerCreateInput } from './manager-worker-inputs.js'
import { assignmentFallbacks, workerDispatchIds } from './worker-dispatch-ids.js'
import { ULTRA_CALL_PREFIX } from './ultra-quality.js'

const marker = 'Ultra: isolated implementation'
export function hasUltraMarker(input: WorkerCreateInput): boolean {
  return input.context?.constraints?.includes(marker) === true
}
export function ultraCall(id?: string): boolean {
  return id?.startsWith(ULTRA_CALL_PREFIX) === true
}

// Only admitted assignments go on the approval card. Never persist a duplicate of
// the original prompt or infer a write grant from the task description.
export const UltraHandoffSchema = z.object({
  label: z.string().min(1).max(64), scope: z.array(z.string().min(1).max(256)).min(1).max(64),
  acceptance: z.string().min(1).max(32_000)
})
export type UltraHandoff = z.infer<typeof UltraHandoffSchema>
export function ultraHandoff(input: WorkerCreateInput): UltraHandoff {
  // Preserve multiline acceptance without copying the planner's original request.
  const header = `${input.label}\nAcceptance: `
  const end = input.task.indexOf('\nWrite scope: ', header.length)
  const acceptance = input.task.startsWith(header) && end >= 0
    ? input.task.slice(header.length, end).trim()
    : input.task.match(/^Acceptance: (.+)$/m)?.[1]?.trim() ??
      input.context?.constraints?.find(text => text.startsWith('Acceptance: '))?.slice(12).trim()
  return UltraHandoffSchema.parse({ label: input.label, scope: paths(input.context?.files),
    acceptance: acceptance || input.context?.constraints?.find(text => text !== marker) || input.task })
}
export const UltraBatchSchema = z.object({
  omitted: z.array(UltraHandoffSchema).max(6).optional(),
  // Older cards recorded labels only. Never invent scope or acceptance for them.
  skippedLabels: z.array(z.string().min(1).max(64)).max(6).optional()
})
export const PARENT_OWNED = 'parent_owned: '
const assignments = z.array(z.object({ input: WorkerCreateInputSchema })).min(1).max(16)

export function isUltraIntent(intent: AgentDispatchIntent): boolean {
  return intent.kind === 'worker' && intent.payload.ultra !== undefined
}

function paths(files?: string[]): string[] {
  if (!files?.length) throw new Error('Parallel implementation requires known write scopes; a worker has unknown scope.')
  return files.map(file => {
    const path = scopePath(file)
    if (!path || /[[\]{}]/.test(path)) throw new Error('Workers require concrete repository-relative write scopes.')
    return path
  })
}

function disjointPaths(occupied: ReadonlySet<string>, files?: string[]) {
  const keys = paths(files).map(path => path.toLowerCase())
  for (const key of keys) {
    for (const other of occupied) {
      if (key === other || key.startsWith(other + '/') || other.startsWith(key + '/')) {
        throw new Error('Worker write scopes overlap another worker assignment.')
      }
    }
  }
  return keys
}

/** Validate every original item before any capacity truncation. Never downgrade a mixed batch. */
export function ultraBatchInputs(items: WorkerCreateInput[]): WorkerCreateInput[] {
  if (items.length < 1 || items.length > 6 || items.some(input => !hasUltraMarker(input) || input.taskKind !== 'implement' ||
      input.agentSelection !== 'auto' || input.workspace?.isolation !== 'worktree' || input.workspace.reuseTaskWorkspaceId)) {
    throw new Error('Ultra requires 1–6 automatic implementation assignments with independent worktrees.')
  }
  return items.map(input => {
    const files = paths(input.context?.files)
    if (files.some(file => /(?:^|\/)\.(?:git|kun)(?:\/|$)|\.(?:\/|$)/i.test(file))) throw new Error('Unsafe Ultra write scope.')
    return { ...input, context: { ...input.context, files } }
  })
}

export function ultraSlots(capacity: WorkerCapacity, reservations: { pending: number; ultra: number }): number {
  return Math.max(0, Math.min(2 - reservations.ultra, capacity.available - reservations.pending))
}

/** Worker slots, concurrent Ultra assignments, and outstanding write ranges have
 * different lifetimes. Count a card/dispatch/worker only once, even during start. */
export async function checkWorkerScopes(
  deps: ManagerRuntimeDeps, teamId: string, inputs: WorkerCreateInput[], self?: { intentId: string; workerId?: string }
) {
  const requested = new Set<string>()
  const writers = inputs.filter(input => input.taskKind !== 'research')
  // A lone Autopilot writer may have no paths yet, but must then run alone.
  const exclusive = writers.length === 1 && !writers[0].context?.files?.length && !hasUltraMarker(writers[0])
  if (!exclusive) for (const input of writers) {
    for (const path of disjointPaths(requested, input.context?.files)) requested.add(path)
  }
  const check = (files?: string[]) => {
    if (exclusive) throw new Error('Autopilot needs disjoint write scopes while another worker holds a range.')
    disjointPaths(requested, files)
  }
  const [team, records, intents] = await Promise.all([
    deps.teams.get(teamId, true), deps.dispatches.list(teamId, true), deps.agentDispatchService!.list(teamId)
  ])
  const workers = new Map(team?.workers.map(worker => [worker.workerId, worker]))
  const ultraIds = new Set(intents.filter(isUltraIntent).map(intent => intent.intentId))
  const pending = new Set<string>()
  const ultra = new Set<string>()
  const seen = new Set<string>()
  const recorded = new Set(records.map(record => record.dispatchId))
  const workspaces = new Map<string, import('../contracts/task-workspace.js').TaskWorkspaceRecord>()
  for (const workspace of deps.taskWorkspaces?.list?.({ ownerThreadId: teamId }) ?? []) {
    if (workspace.unitId) workspaces.set(workspace.unitId, workspace)
    if (workspace.adeOwnership?.kind === 'worker') workspaces.set(workspace.adeOwnership.ownerId, workspace)
  }
  for (const record of records.reverse()) {
    const id = record.workerId
    if (record.prelaunchDisposition || id === self?.workerId || (self && !self.workerId && record.dispatchIntentId === self.intentId)) continue
    const worker = workers.get(id)
    const open = ['pending', 'delivering', 'uncertain', 'accepted'].includes(record.state)
    const active = worker?.state === 'active'
    const latest = !seen.has(id)
    seen.add(id)
    if (open) {
      if (!active) pending.add(id)
      if (ultraIds.has(record.dispatchIntentId ?? '') || ultraIds.has(worker?.dispatchIntentId ?? '') ||
          record.context?.constraints?.includes(marker)) ultra.add(id)
    }
    if (worker?.reviewOf || (record.taskKind ?? worker?.taskKind) === 'research') continue
    const workspace = worker?.taskWorkspaceId ? deps.taskWorkspaces?.get(worker.taskWorkspaceId) : workspaces.get(id)
    if (!open) {
      // Passing a verdict, closing a worker or making it dormant does not deliver its changes.
      if (workspace?.state === 'integrated' || workspace?.state === 'removed') continue
      const retained = workspace?.isolation === 'worktree' && (record.state === 'completed' ||
        workspace.changedFiles.length > 0 || workspace.patchArtifactId || ['captured', 'conflict', 'preserved'].includes(workspace.state))
      if (!(active && latest) && !retained && !record.capture?.changedFiles && !record.workerReport?.filesChanged?.length &&
          !(worker?.taskWorkspaceId && !workspace && record.state === 'completed')) continue
    }
    check(record.context?.files)
    if (workspace?.changedFiles.length) check(workspace.changedFiles)
    if (record.workerReport?.filesChanged?.length) check(record.workerReport.filesChanged)
  }
  for (const intent of intents) {
    if (intent.kind !== 'worker' || intent.intentId === self?.intentId ||
        ['completed', 'cancelled', 'failed', 'awaiting_parent'].includes(intent.state)) continue
    const parsed = assignments.safeParse(intent.payload.items)
    if (!parsed.success) throw new Error('A pending worker has unknown write scope.')
    const fallbacks = assignmentFallbacks(intent)
    for (const [index, { input }] of parsed.data.entries()) {
      const ids = workerDispatchIds(intent, index, fallbacks[index])
      if (recorded.has(ids.dispatchId)) continue
      if (input.taskKind !== 'research') check(input.context?.files)
      seen.add(ids.workerId)
      if (workers.get(ids.workerId)?.state !== 'active') pending.add(ids.workerId)
      if (isUltraIntent(intent)) ultra.add(ids.workerId)
    }
  }
  for (const [id, worker] of workers) {
    if (seen.has(id) || id === self?.workerId || (self && !self.workerId && worker.dispatchIntentId === self.intentId) ||
        worker.reviewOf || worker.taskKind === 'research') continue
    const workspace = worker.taskWorkspaceId ? deps.taskWorkspaces?.get(worker.taskWorkspaceId) : workspaces.get(id)
    if (workspace?.state === 'integrated' || workspace?.state === 'removed') continue
    if (worker.state === 'active' || workspace?.changedFiles.length || workspace?.patchArtifactId) {
      throw new Error('A worker has unknown write scope.')
    }
  }
  return { pending: pending.size, ultra: ultra.size }
}
