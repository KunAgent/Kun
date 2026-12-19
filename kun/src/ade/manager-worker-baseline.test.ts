import { expect, it } from 'vitest'
import { CreateTaskWorkspaceRequestSchema } from '../contracts/task-workspace.js'
import { setup, startNow } from './manager-worker-dispatch-fixtures.js'

it('pins each distinct selector once, even across replay, overriding local harness defaults', async () => {
  const f = await setup('full-access', 'kun', 8, () => ({ isolation: 'local' }))
  f.workspace.path = f.root
  const main = { sha: 'a'.repeat(40), targetBranch: 'main' }
  const other = { sha: 'b'.repeat(40), targetBranch: 'other' }
  f.taskWorkspaces.resolveParallelStart.mockResolvedValueOnce(main).mockResolvedValueOnce(other)
    .mockRejectedValue(new Error('unexpected extra resolution'))
  const item = { ...f.assignment, workspace: undefined, agent: { harnessId: 'kun', credentialMode: 'provider', providerId: 'test', model: 'main-model' } }
  const input = { items: [item, { ...item, label: 'B', workspace: { startFrom: { kind: 'branch', name: 'other' } } },
    { ...item, label: 'C', workspace: { startFrom: { kind: 'default-branch' } } }] }
  const [result, concurrent] = await Promise.all([f.runtime.createWorkerBatch(f.ctx, input, f.context),
    f.runtime.createWorkerBatch(f.ctx, input, f.context)])
  expect(concurrent.dispatchIntentId).toBe(result.dispatchIntentId)
  await startNow(f, result.dispatchIntentId!)
  const replay = await f.runtime.createWorkerBatch(f.ctx, input, f.context)
  expect(replay.dispatchIntentId).toBe(result.dispatchIntentId)
  expect(f.taskWorkspaces.resolveParallelStart).toHaveBeenCalledTimes(2)
  expect(f.taskWorkspaces.create.mock.calls.map(([request, , pin]) => [request.isolation, request.startFrom, pin]))
    .toEqual([main, other, main].map(pin => ['worktree', { kind: 'commit', sha: pin.sha },
      expect.objectContaining({ ...pin, parallelGroupId: result.dispatchIntentId })]))
  expect(f.runChild).toHaveBeenCalledTimes(3)
  expect(new Set(f.runChild.mock.calls.map(([args]) => (args as { workspace?: string }).workspace)).size).toBe(3)
})

it.each([{ isolation: 'local' }, { reuseTaskWorkspaceId: 'tws_12345678' }])('rejects batch isolation bypass: %j', async workspace => {
  const f = await setup('full-access')
  const result = await f.runtime.createWorkerBatch(f.ctx, { items: [f.assignment, { ...f.assignment, workspace }] }, f.context)
  expect(result).toMatchObject({ created: 0, failed: 2, userReport: expect.stringContaining('independent worktrees') })
  expect(f.taskWorkspaces.create).not.toHaveBeenCalled()
})

it('never accepts a caller-provided group or target branch', async () => {
  const f = await setup('full-access')
  const forged = { parallelGroupId: 'forge', targetBranch: 'other' }
  await expect(f.runtime.createWorkerBatch(f.ctx, { items: [{ ...f.assignment, workspace: forged }] }, f.context)).rejects.toThrow()
  const parsed = CreateTaskWorkspaceRequestSchema.safeParse({ ownerThreadId: 'parent', sourceRoot: '/repo', isolation: 'worktree', ...forged })
  if (parsed.success) {
    expect(parsed.data).not.toHaveProperty('parallelGroupId')
    expect(parsed.data).not.toHaveProperty('targetBranch')
  }
})

it('refuses the entire proposal when a later selector cannot resolve', async () => {
  const f = await setup('full-access')
  f.taskWorkspaces.resolveParallelStart.mockResolvedValueOnce({ sha: 'a'.repeat(40), targetBranch: 'main' })
    .mockRejectedValueOnce(new Error('unknown branch'))
  const result = await f.runtime.createWorkerBatch(f.ctx, { items: [f.assignment,
    { ...f.assignment, workspace: { startFrom: { kind: 'branch', name: 'missing' } } }] }, f.context)
  expect(result).toMatchObject({ created: 0, failed: 2, userReport: 'unknown branch' })
  expect(f.taskWorkspaces.create).not.toHaveBeenCalled()
  expect(f.runChild).not.toHaveBeenCalled()
})
