import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { setup as setupDispatch, startNow } from './manager-worker-dispatch-fixtures.js'
import { workerCreateBatch } from './tools/worker-create.js'

const item = (label: string, files: string[]) => ({
  label, task: `${label}\nAcceptance: verify ${label}\nWrite scope: ${JSON.stringify(files)}`, workspace: { isolation: 'worktree' as const },
  taskKind: 'implement' as const, agentSelection: 'auto' as const,
  context: { files, constraints: ['Keep existing contracts', 'Ultra: isolated implementation'] }
})
const pair = [item('api', ['src/api']), item('ui', ['src/ui'])]
async function setup(...args: Parameters<typeof setupDispatch>) {
  const f = await setupDispatch(...args)
  f.workspace.path = f.root
  return f
}
type Fixture = Awaited<ReturnType<typeof setup>>
function batch(f: Fixture, activeToolCallId = 'automatic', items = pair) {
  return workerCreateBatch(f.runtime, f.ctx, { items }, { ...f.context,
    activeToolCallId: activeToolCallId && 'call_kun_ultra_workers_' + activeToolCallId })
}
function ordinary(f: Fixture, files?: string[]) {
  return f.runtime.createWorker(f.ctx, { ...f.assignment, context: { files } }, f.context)
}

describe('Ultra automatic implementation admission', () => {
  it('keeps the approval window, frozen baseline, scoped checkouts and one intent per source turn', async () => {
    const f = await setup('ask-for-approval')
    f.runtimeDeps.isAutopilot = () => true
    const [first, duplicate] = await Promise.all([batch(f), batch(f, 'concurrent')])
    expect(first).toMatchObject({ requested: 2, pending: 2, skipped: 0, created: 0, dispatched: 0 })
    expect(first.dispatchIntentId).toBeTruthy()
    expect(duplicate.dispatchIntentId).toBe(first.dispatchIntentId)
    expect(first.dispatchIntent?.recommendation).toMatchObject({ permissionMode: 'ask-for-approval', agentSelection: 'auto',
      assignments: [{ label: 'api', workspaceIsolation: 'worktree' }, { label: 'ui', workspaceIsolation: 'worktree' }] })
    expect(['countdown', 'pending_confirmation']).toContain(first.dispatchIntent?.state)
    expect(f.taskWorkspaces.create).not.toHaveBeenCalled()
    expect(f.runChild).not.toHaveBeenCalled()
    await startNow(f, first.dispatchIntentId!)
    const replay = await batch(f, 'replayed')
    expect(replay).toMatchObject({ dispatchIntentId: first.dispatchIntentId, created: 2, dispatched: 2, pending: 0 })
    expect(await f.service.list('parent')).toHaveLength(1)
    expect(f.taskWorkspaces.resolveParallelStart).toHaveBeenCalledTimes(1)
    expect(f.runChild).toHaveBeenCalledTimes(2)
    const workers = (await f.teams.get('parent'))!.workers
    expect(new Set(workers.map(worker => worker.taskWorkspaceId)).size).toBe(2)
    for (const [index, worker] of workers.entries()) {
      const workspace = f.taskWorkspaces.get(worker.taskWorkspaceId!)
      expect(workspace).toMatchObject({ isolation: 'worktree', baseRevision: 'a'.repeat(40) })
      expect(worker.securitySnapshot.allowedWritePaths).toEqual([join(workspace.path, pair[index].context.files[0])])
    }
  })

  it('retains capacity skips across approval, replay and a later limit increase', async () => {
    const f = await setup('ask-for-approval', 'kun', 1)
    const first = await batch(f)
    expect(first).toMatchObject({ requested: 2, pending: 1, created: 0, failed: 0, skipped: 1 })
    expect(first.userReport).toMatch(/parent-owned.*capacity.*ui/i)
    expect(first.dispatchIntent?.recommendation.assignments).toHaveLength(1)
    expect(first.items[1]).toEqual({ index: 1, label: 'ui', state: 'parent_owned', result: 'parent_owned', scope: ['src/ui'], acceptance: 'verify ui' })
    f.runtimeDeps.teamLimits = () => ({ hardWorkers: 4 })
    await startNow(f, first.dispatchIntentId!)
    expect(await batch(f, 'retry')).toMatchObject({ dispatchIntentId: first.dispatchIntentId, requested: 2,
      pending: 0, created: 1, failed: 0, skipped: 1, items: [{ label: 'api' }, first.items[1]] })
    expect(f.runChild).toHaveBeenCalledTimes(1)
    expect(await f.dispatches.list('parent')).toHaveLength(1)
  })

  it.each([false, true])('reserves disjoint work once (started=%s) and respects segment boundaries', async started => {
    const f = await setup('ask-for-approval', 'kun', 2)
    const other = await ordinary(f, ['src/api-v2'])
    if (started) await startNow(f, other.dispatchIntentId!)
    expect(await batch(f)).toMatchObject({ pending: 1, skipped: 1, failed: 0 })
  })

  it.each([false, true])('blocks overlapping and unknown ordinary scopes (started=%s)', async started => {
    for (const files of [undefined, ['.'], ['src'], ['.\\SRC\\Api/foo.ts'], ['src/other', 'src/ui/']]) {
      const f = await setup('ask-for-approval')
      const other = await ordinary(f, files)
      if (started) await startNow(f, other.dispatchIntentId!)
      const result = await batch(f)
      expect(result.dispatchIntentId).toBeUndefined()
      expect(result.userReport).toMatch(/scope/i)
      expect(await f.service.list('parent')).toHaveLength(1)
    }
  })

  it('persists a zero-slot handoff without creating a team or retrying after capacity returns', async () => {
    const f = await setup('ask-for-approval', 'kun', 1)
    await ordinary(f, ['src/other'])
    const task = 'api\nAcceptance: lint\nrun tests\nWrite scope: ["src/api"]\nOriginal request for context only: private'
    const first = await batch(f, 'automatic', [{ ...pair[0], task }, pair[1]])
    expect(first.items[0].acceptance).toBe('lint\nrun tests')
    expect(first).toMatchObject({ failed: 0, parentOwned: 2, skipped: 2, created: 0, pending: 0, userReport: expect.stringMatching(/capacity/) })
    f.runtimeDeps.teamLimits = () => ({ hardWorkers: 8 })
    expect((await batch(f, 'other', [item('new', ['src/new'])])).items).toEqual(first.items)
    expect(await f.service.list()).toHaveLength(1)
    expect(await f.teams.get('parent')).toBeNull()
    expect(f.taskWorkspaces.resolveParallelStart).not.toHaveBeenCalled()
  })

  it('checks pending dispatch rows without an intent or worker and ignores terminal history', async () => {
    const f = await setup('ask-for-approval')
    await f.dispatches.create({ teamId: 'parent', dispatchId: 'legacy', workerId: 'other',
      parentTurnId: 'previous', title: 'Other', task: 'Other task', mode: 'queue', state: 'pending',
      createdAt: f.runtimeDeps.nowIso(), updatedAt: f.runtimeDeps.nowIso() })
    expect((await batch(f)).userReport).toMatch(/unknown scope/)
    await f.dispatches.update('parent', 'legacy', { state: 'cancelled' })
    expect((await batch(f)).pending).toBe(2)
  })

  it('reports a late capacity skip without failing the admitted sibling or waiting for a missing worker', async () => {
    const f = await setup('ask-for-approval')
    const first = await batch(f)
    expect(first.pending).toBe(2)
    f.runtimeDeps.teamLimits = () => ({ hardWorkers: 1, softWorkers: 1 })
    await startNow(f, first.dispatchIntentId!)
    const result = await batch(f)
    expect(result).toMatchObject({ pending: 0, created: 1, dispatched: 1, failed: 0, skipped: 1,
      items: [{ label: 'api' }, { label: 'ui', state: 'parent_owned', scope: ['src/ui'], acceptance: 'verify ui' }] })
    expect(result.dispatchIntent?.target?.workerIds).toHaveLength(1)
    await f.dispatches.update('parent', result.items[0].dispatchId!, { state: 'completed' })
    await f.service.reconcile()
    expect((await f.service.get(first.dispatchIntentId!))?.state).toBe('awaiting_parent')
    expect(f.taskWorkspaces.create).toHaveBeenCalledTimes(1)
  })

  it('rejects unknown, unsafe, intersecting and mixed pairs even with just one slot', async () => {
    const f = await setup('ask-for-approval', 'kun', 1)
    for (const second of [item('bad', []), item('bad', ['src/../ui']), item('bad', ['/src/ui']),
      item('bad', ['src/*']), item('bad', ['src/API/foo']), item('bad', ['src']),
      { ...pair[1], workspace: { isolation: 'local' } }, f.assignment]) {
      const result = await f.runtime.createWorkerBatch(f.ctx, { items: [pair[0], second] },
        { ...f.context, activeToolCallId: 'call_kun_ultra_workers_invalid' })
      expect(result).toMatchObject({ pending: 0, created: 0, failed: 2 })
    }
    expect(await f.service.list()).toHaveLength(0)
    expect(f.taskWorkspaces.resolveParallelStart).not.toHaveBeenCalled()
  })

  it('never falls back to direct creation or a local checkout', async () => {
    const f = await setup('ask-for-approval')
    expect((await batch(f, '')).userReport).toMatch(/intent/i)
    f.taskWorkspaces.resolveParallelStart.mockRejectedValueOnce(new Error('Git repository unavailable'))
    expect((await batch(f)).userReport).toMatch(/Git repository/)
    f.runtimeDeps.taskWorkspaces = undefined
    expect((await batch(f)).userReport).toMatch(/worktree/)
    expect(await f.service.list()).toHaveLength(0)
    expect(f.runChild).not.toHaveBeenCalled()
  })

  it('rechecks a pending conflict after approval without starting a checkout', async () => {
    const f = await setup('ask-for-approval')
    const first = await batch(f)
    expect((await ordinary(f, ['src/ui'])).ok).toBe(true)
    await startNow(f, first.dispatchIntentId!)
    expect(await f.service.get(first.dispatchIntentId!)).toMatchObject({ state: 'failed', error: expect.stringMatching(/overlap/) })
    expect(f.taskWorkspaces.create).not.toHaveBeenCalled()
    expect((await batch(f, 'retry')).dispatchIntentId).toBe(first.dispatchIntentId)
  })

  it.each([1, 6])('admits %s original items through the real card, never more than two workers', async count => {
    const f = await setup('ask-for-approval')
    const items = Array.from({ length: count }, (_, i) => item(`part${i}`, [`src/p${i}`]))
    const first = await batch(f, 'original', items)
    const admitted = Math.min(2, count)
    expect(first).toMatchObject({ requested: count, pending: admitted, parentOwned: count - admitted, failed: 0 })
    const saved = await f.service.get(first.dispatchIntentId!)
    expect(saved?.payload.items).toHaveLength(admitted)
    expect(saved?.payload.baselines).toHaveLength(admitted)
    expect(saved?.payload.ultra).toEqual({ omitted: items.slice(admitted).map(({ label, context }) =>
      ({ label, scope: context.files, acceptance: `verify ${label}` })) })
    await startNow(f, first.dispatchIntentId!)
    const replay = await batch(f, 'replay', [item('changed', ['src/changed'])])
    expect(replay).toMatchObject({ requested: count, created: admitted, dispatched: admitted, pending: 0 })
    expect(replay.items.slice(admitted)).toEqual(first.items.slice(admitted))
    expect(f.runChild).toHaveBeenCalledTimes(admitted)
    expect(await f.dispatches.list('parent')).toHaveLength(admitted)
  })

  it('rejects spoofed markers, missing markers and unsafe tails before freezing or starting', async () => {
    const f = await setup('ask-for-approval')
    expect((await workerCreateBatch(f.runtime, f.ctx, { items: pair }, f.context)).failed).toBe(2)
    expect((await workerCreateBatch(f.runtime, f.ctx, { items: [f.assignment] },
      { ...f.context, activeToolCallId: 'call_kun_ultra_workers_bad' })).failed).toBe(1)
    expect((await batch(f, 'unsafe', [...pair, item('bad', ['src/API/foo'])])).failed).toBe(3)
    expect((await batch(f, 'large', Array.from({ length: 7 }, (_, i) => item(`p${i}`, [`p${i}`])))).failed).toBe(7)
    expect(await f.service.list()).toHaveLength(0)
    expect(f.taskWorkspaces.resolveParallelStart).not.toHaveBeenCalled()
  })

  it.each([false, true])('counts other Ultra reservations once across source turns (started=%s)', async started => {
    const f = await setup('ask-for-approval')
    const first = await batch(f, 'previous', [item('other', ['src/other'])])
    if (started) await startNow(f, first.dispatchIntentId!)
    f.source.turns.push({ ...f.source.turns[0], id: 'next' })
    await f.threads.upsert(f.source)
    const second = await workerCreateBatch(f.runtime, { ...f.ctx, turnId: 'next' }, { items: pair },
      { ...f.context, turnId: 'next', activeToolCallId: 'call_kun_ultra_workers_next' })
    expect(second).toMatchObject({ pending: 1, parentOwned: 1 })
    await startNow(f, second.dispatchIntentId!)
    if (!started) await startNow(f, first.dispatchIntentId!)
    expect(f.runChild).toHaveBeenCalledTimes(2)
  })

  it('hands off every slot lost after approval without a phantom target or retry', async () => {
    const f = await setup('ask-for-approval', 'kun', 2)
    const first = await batch(f)
    await f.runtime.createWorkerBatch(f.ctx, { items: ['x', 'y'].map(path => ({ ...f.assignment, context: { files: [path] } })) }, f.context)
    await startNow(f, first.dispatchIntentId!)
    await f.service.reconcile()
    const replay = await batch(f)
    expect(replay).toMatchObject({ created: 0, dispatched: 0, pending: 0, parentOwned: 2, skipped: 2,
      dispatchIntent: { state: 'failed', target: { workerIds: [] } } })
    expect((await f.notices.pending('parent')).map(notice => notice.detail)).toEqual([
      expect.stringMatching(/parent_owned.*src\/api.*verify api/), expect.stringMatching(/parent_owned.*src\/ui.*verify ui/)
    ])
    expect(f.runChild).not.toHaveBeenCalled()
  })

  it.each(['integrated', 'removed'] as const)('releases only idle %s scopes and guards dormant worktrees', async state => {
    const f = await setup('ask-for-approval')
    const other = await ordinary(f, ['src/api'])
    await startNow(f, other.dispatchIntentId!)
    const [row] = await f.dispatches.list('parent')
    f.workspace.state = state
    expect((await batch(f)).userReport).toMatch(/overlap/)
    await f.dispatches.update('parent', row.dispatchId, { state: 'completed', verdict: { status: 'passed', checks: [] } })
    f.workspace.state = 'captured'
    f.workspace.changedFiles = ['src/api/file']
    await f.teams.updateWorker('parent', row.workerId, { state: 'released' })
    expect((await batch(f)).userReport).toMatch(/overlap/)
    f.runtimeDeps.isAutopilot = () => true
    const propose = () => f.runtime.createWorker(f.ctx, { ...f.assignment, taskKind: 'implement', context: { files: ['src/API'] } },
      { ...f.context, activeToolCallId: 'autopilot' })
    expect((await propose()).userReport).toMatch(/overlap/)
    await f.teams.updateWorker('parent', row.workerId, { state: 'active' })
    f.workspace.state = state
    expect((await batch(f)).pending).toBe(2)
    expect((await propose()).userReport).toMatch(/overlap/)
  })

  it('checks again under the team lock if unscoped work appears during checkout', async () => {
    const f = await setup('ask-for-approval')
    const first = await batch(f)
    const create = f.taskWorkspaces.create.getMockImplementation()!
    f.taskWorkspaces.create.mockImplementationOnce(async (...args) => {
      await ordinary(f)
      return create(...args)
    })
    await startNow(f, first.dispatchIntentId!)
    await vi.waitFor(async () => expect(await f.service.get(first.dispatchIntentId!)).toMatchObject({ state: 'failed' }))
    expect(f.runChild).not.toHaveBeenCalled()
    expect((await f.teams.get('parent'))!.workers).toHaveLength(0)
  })
})
