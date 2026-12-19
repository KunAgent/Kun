import { describe, expect, it } from 'vitest'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import { MGR, teamOverview } from './worker-test-fixtures'
import { parallelGroups, reportedCount } from './parallel-results'

function fixture() {
  const overview = teamOverview()
  const dispatch = overview.dispatches[0]
  dispatch.state = 'completed'
  dispatch.createdAt = '2026-01-01T00:00:00Z'
  dispatch.dispatchIntentId = 'batch'
  overview.team.workers[0].taskWorkspaceId = 'ws'
  const workspace: TaskWorkspaceRecord = {
    workspaceId: 'ws', ownerThreadId: MGR, unitId: dispatch.workerId, isolation: 'worktree',
    path: '/work', sourceRoot: '/src', state: 'captured', changedFiles: [], createdAt: 'x', updatedAt: 'x'
  }
  return { overview, workspace, dispatch }
}

describe('parallel dispatch results', () => {
  it('includes a failed prelaunch without a roster entry beside its successful peer', () => {
    const { overview, dispatch, workspace } = fixture()
    overview.dispatches.push({ ...dispatch, dispatchId: 'failed', workerId: 'missing', state: 'failed', prelaunchDisposition: 'refused' })
    const groups = parallelGroups(overview, [{ ...workspace, parallelGroupId: 'batch' }])
    expect(groups.size).toBe(1)
    expect(groups.get('intent:batch')).toMatchObject([
      { workspace: { workspaceId: 'ws' }, reviewable: true },
      { dispatch: { dispatchId: 'failed' }, workspace: undefined, reviewable: false }
    ])
  })

  it('keeps legacy parent turns separate from intent IDs and unrelated teams', () => {
    const { overview, dispatch, workspace } = fixture()
    overview.dispatches.push({ ...dispatch, workerId: 'wrk_2', dispatchId: 'legacy', dispatchIntentId: undefined, parentTurnId: 'batch' },
      { ...dispatch, teamId: 'other' })
    const groups = parallelGroups(overview, [workspace])
    expect([...groups.keys()]).toEqual(['intent:batch', 'turn:batch'])
    expect(groups.get('intent:batch')?.[0].reviewable).toBe(true)
  })

  it('does not offer an earlier checkout after redispatch even when the latest attempt was cancelled', () => {
    const { overview, dispatch, workspace } = fixture()
    overview.dispatches.unshift({ ...dispatch, dispatchId: 'retry', state: 'cancelled', createdAt: '2026-01-02T00:00:00Z' })
    expect(parallelGroups(overview, [workspace]).get('intent:batch')).toMatchObject([
      { dispatch: { dispatchId: 'retry' }, reviewable: false },
      { dispatch: { dispatchId: 'dsp_1' }, workspace: undefined, reviewable: false }
    ])
  })

  it('requires a matching capture before reviewing a reused legacy workspace', () => {
    const { overview, dispatch, workspace } = fixture()
    overview.dispatches.push({ ...dispatch, dispatchId: 'retry', createdAt: '2026-01-02T00:00:00Z',
      capture: { changedFiles: 1, insertions: 1, deletions: 0, patchArtifactId: 'retry-patch' } })
    const actions = () => parallelGroups(overview, [workspace]).get('intent:batch')!.map(row => row.reviewable)
    expect(actions()).toEqual([false, false])
    workspace.patchArtifactId = 'retry-patch'
    expect(actions()).toEqual([true, false])
  })

  it('does not break ties using array order or the last update time', () => {
    const { overview, dispatch, workspace } = fixture()
    overview.dispatches.push({ ...dispatch, dispatchId: 'retry', updatedAt: '2026-02-01' })
    const rows = parallelGroups(overview, [workspace]).get('intent:batch')!
    expect(rows.map(row => row.reviewable)).toEqual([false, false])
  })

  it('keeps the old group visible without associating a mismatched new dispatch', () => {
    const { overview, dispatch, workspace } = fixture()
    overview.dispatches.push({ ...dispatch, dispatchId: 'retry', dispatchIntentId: 'other', createdAt: '2026-01-02T00:00:00Z' })
    const groups = parallelGroups(overview, [{ ...workspace, parallelGroupId: 'batch' }])
    expect(groups.get('intent:batch')).toMatchObject([{ workspace, reviewable: false }])
    expect(groups.get('intent:other')).toMatchObject([{ workspace: undefined, reviewable: false }])
  })

  it('never offers ambiguous, foreign, removed or reclaiming checkouts', () => {
    const { overview, workspace } = fixture()
    const cases: TaskWorkspaceRecord[][] = [[], [workspace, workspace], [{ ...workspace, ownerThreadId: 'other' }],
      [{ ...workspace, unitId: 'other' }], [{ ...workspace, state: 'removed' }], [{ ...workspace, reclamation: { status: 'reclaiming' } }]]
    for (const records of cases) expect(parallelGroups(overview, records).get('intent:batch')?.[0].reviewable).toBe(false)
  })

  it('distinguishes measured zero from missing or invalid stats', () => {
    expect([0, 3, undefined, -1, NaN, Infinity, 1.5].map(reportedCount)).toEqual([0, 3, undefined, undefined, undefined, undefined, undefined])
  })
})
