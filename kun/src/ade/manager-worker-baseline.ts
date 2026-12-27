import { z } from 'zod'
import type { ManagerRuntimeDeps, ManagerToolContext } from './manager-runtime-deps.js'
import type { WorkerCreateInput } from './manager-worker-inputs.js'

// Private intent payload, never part of the model-facing workspace schema.
export const WorkerBaselineSchema = z.object({
  sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  targetBranch: z.string().min(1).max(256).optional(),
  warning: z.string().optional()
})
export type WorkerBaseline = z.infer<typeof WorkerBaselineSchema>

export type ParallelWorkerPin = WorkerBaseline & { parallelGroupId: string; replacement?: boolean }

export function isolatedBatchItem(item: WorkerCreateInput): WorkerCreateInput {
  if (item.workspace?.reuseTaskWorkspaceId || item.workspace?.isolation === 'local') {
    throw new Error('Parallel workers require independent worktrees; local isolation and workspace reuse are not supported.')
  }
  return { ...item, workspace: { ...item.workspace, isolation: 'worktree' } }
}

export async function resolveWorkerBaselines(deps: ManagerRuntimeDeps, ctx: ManagerToolContext, items: WorkerCreateInput[]) {
  const service = deps.taskWorkspaces
  if (!service?.resolveParallelStart) throw new Error('Isolated batch baseline service is unavailable.')
  service.assertWorktreeCapacity?.(items.length)
  const pins = new Map<string, WorkerBaseline>()
  const result: WorkerBaseline[] = []
  for (const item of items) {
    const selector = item.workspace?.startFrom ?? { kind: 'default-branch' as const }
    const key = JSON.stringify(selector)
    let pin = pins.get(key)
    if (!pin) {
      pin = WorkerBaselineSchema.parse(await service.resolveParallelStart(ctx.workspace, selector, ctx.signal))
      pins.set(key, pin)
    }
    result.push(pin)
  }
  return result
}
