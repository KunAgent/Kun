import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewRevision } from '../contracts/review-revision.js'
import { captureReviewRevision } from '../workspace-tasks/review-revision.js'
import { runWorkspaceChecks } from './check-runner.js'
import { makeHarness, managerCtx, NOW, seedDispatch, seedWorker, setupAdeStores, teardownAdeStores, type AdeStores } from './manager-controls-test-support.js'
import { WorkspaceIntegrations } from './workspace-integrate.js'

vi.mock('../process/verification-memory.js', () => ({ verificationMemoryPressure: async () => false }))
vi.mock('../workspace-tasks/review-revision.js', () => ({ captureReviewRevision: vi.fn() }))

let stores: AdeStores
const full = managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: true } })
const workspaceId = 'tws_1'
const teamId = 'thr_mgr'
const dispatchId = 'dsp_ultra'
const workerId = 'wrk_1'

afterEach(async () => { if (stores) await teardownAdeStores(stores) })

async function fixture(toolCallId = 'call_kun_ultra_workers_42') {
  stores = await setupAdeStores()
  await seedWorker(stores)
  let time = Date.parse(NOW)
  const live: ReviewRevision = {
    version: 1, target: { kind: 'task-workspace', workspaceId }, headRevision: 'a'.repeat(40),
    contentHash: 'b'.repeat(64), completeness: 'complete', fileCount: 1, capturedAt: NOW
  }
  vi.mocked(captureReviewRevision).mockImplementation(async () => ({ ...live, capturedAt: new Date(++time).toISOString() }))
  await seedDispatch(stores, { dispatchId, dispatchIntentId: 'adi_ultra', state: 'completed', revision: live })
  const { deps, verdicts, taskWorkspaces } = makeHarness(stores)
  Object.assign(taskWorkspaces, { integratePreview: async () => ({ previewToken: live.contentHash, targetRevision: live }) })
  const get = vi.fn(async (id: string) => id === 'adi_ultra' ? { source: { toolCallId } } : null)
  deps.agentDispatchService = { get } as never
  const approved = ['lint', 'unit'].map(name => ({ name, command: 'test', args: [name], timeoutMs: 1000 }))
  const state = { exit: 0, autopilot: false }
  deps.isAutopilot = () => state.autopilot
  const spawn = vi.fn(async () => {
    const child = new EventEmitter()
    setImmediate(() => child.emit('close', state.exit))
    return child
  })
  deps.checks = { approvedChecks: async () => approved, spawn: spawn as never }
  const checks = (names?: string[], target = workerId) => runWorkspaceChecks({ ...deps, ...deps.checks! }, { teamId, workerId: target, names })
  const pass = (id = dispatchId) => verdicts.workerVerdict(full, { dispatchId: id, status: 'passed' })
  const integrate = (ctx = full) => new WorkspaceIntegrations(deps).integrate(ctx, { workspaceId })
  return { deps, checks, pass, integrate, taskWorkspaces, approved, state, live, get, spawn, verdicts }
}

describe('Ultra workspace acceptance', () => {
  it('does not infer Ultra from a substring or from the worker identity', async () => {
    const f = await fixture('other_call_kun_ultra_workers_42')
    expect((await f.integrate()).ok).toBe(true)
    expect(f.get).toHaveBeenCalledWith('adi_ultra')
  })

  it('cannot approve unconfigured checks, a subset, failed checks or worker self-reports', async () => {
    const f = await fixture()
    const steps = f.approved.splice(0)
    expect(await f.checks()).toMatchObject({ refusal: 'no_approved_checks', userReport: expect.stringContaining('worktree.checks') })
    expect(await f.pass()).toMatchObject({ ok: false, refusal: 'checks_failed' })
    expect(await f.integrate()).toMatchObject({ ok: false, userReport: expect.stringContaining('workspace_run_checks') })
    expect(f.spawn).not.toHaveBeenCalled()
    f.approved.push(...steps)
    await stores.dispatches.update(teamId, dispatchId, { verdict: { status: 'pending', checks: [
      { name: 'unit', source: 'worker', status: 'passed', revision: f.live }
    ] } })
    await f.checks(['lint'])
    expect(await f.pass()).toMatchObject({ refusal: 'checks_failed', userReport: expect.stringContaining('unit') })
    f.state.exit = 1
    await f.checks(['unit'])
    expect(await f.pass()).toMatchObject({ refusal: 'checks_failed', userReport: expect.stringContaining('worker_send') })
    expect((await stores.dispatches.get(teamId, dispatchId))?.verdict?.status).toBe('pending')
    expect(f.taskWorkspaces.integrate).not.toHaveBeenCalled()
  })

  it('requires explicit parent acceptance after the last checks and passes the reviewed token to integration', async () => {
    const f = await fixture()
    Object.assign(f.taskWorkspaces, { integratePreview: async () => ({ previewToken: 'c'.repeat(64), targetRevision: f.live }) })
    await f.checks()
    expect(await f.integrate()).toMatchObject({ refusal: 'verdict_required', userReport: expect.stringContaining('worker_verdict') })
    expect((await f.pass()).ok).toBe(true)
    await f.checks()
    expect((await f.integrate()).refusal).toBe('verdict_required')
    expect((await f.pass()).ok).toBe(true)
    expect((await f.integrate(managerCtx())).refusal).toBe('pending_user')
    const ask = managerCtx({ authority: { kunPermissionMode: 'ask-for-approval', interactive: true } })
    expect((await f.integrate(ask)).refusal).toBe('user_declined')
    expect(f.taskWorkspaces.integrate).not.toHaveBeenCalled()
    f.state.autopilot = true
    expect((await f.integrate(managerCtx())).ok).toBe(true)
    expect(f.taskWorkspaces.integrate).toHaveBeenCalledWith(workspaceId, 'apply-patch', 'c'.repeat(64))
  })

  it('blocks stale, incomplete and changed approvals, even with a previously passed verdict', async () => {
    const f = await fixture()
    await f.checks()
    expect((await f.pass()).ok).toBe(true)
    f.approved[0].args = ['new-command']
    expect((await f.integrate()).refusal).toBe('checks_failed')
    f.approved[0].args = ['lint']
    f.live.completeness = 'incomplete'
    expect((await f.integrate()).refusal).toBe('verdict_required')
    f.live.completeness = 'complete'
    const ask = managerCtx({ authority: { kunPermissionMode: 'ask-for-approval', interactive: true },
      awaitApproval: async () => { f.live.contentHash = 'd'.repeat(64); return 'allow' } })
    expect((await f.integrate(ask)).refusal).toBe('verdict_required')
    expect((await f.pass()).ok).toBe(false)
    expect(f.taskWorkspaces.integrate).not.toHaveBeenCalled()
  })

  it('does not integrate when acceptance is revoked during preview', async () => {
    const f = await fixture()
    await f.checks()
    expect((await f.pass()).ok).toBe(true)
    Object.assign(f.taskWorkspaces, { integratePreview: async () => {
      await f.verdicts.setVerdict({ teamId, dispatchId, decidedBy: 'user', status: 'rejected' })
      return { previewToken: 'd'.repeat(64), targetRevision: f.live }
    } })
    expect((await f.integrate()).refusal).toBe('verdict_required')
    expect(f.taskWorkspaces.integrate).not.toHaveBeenCalled()
  })

  it('requires user reacceptance after a user rejection and rechecks approval on integration', async () => {
    const f = await fixture()
    await f.verdicts.setVerdict({ teamId, dispatchId, decidedBy: 'user', status: 'rejected' })
    expect((await f.pass()).refusal).toBe('user_verdict_locked')
    f.live.contentHash = 'e'.repeat(64)
    await seedDispatch(stores, { dispatchId: 'fix', state: 'completed', revision: f.live })
    await f.checks()
    expect((await f.pass('fix')).ok).toBe(false)
    expect((await f.verdicts.setVerdict({ teamId, dispatchId: 'fix', decidedBy: 'user', status: 'passed' })).ok).toBe(true)
    f.approved.splice(0)
    expect(await f.integrate()).toMatchObject({ refusal: 'checks_failed', userReport: expect.stringContaining('approve') })
    expect(f.taskWorkspaces.integrate).not.toHaveBeenCalled()
  })

  it('rejects skipped checks and a reviewer-only verdict even in Autopilot', async () => {
    const f = await fixture()
    f.state.autopilot = true
    const { checks } = await f.checks()
    const verdict = { status: 'passed' as const, decidedBy: 'reviewer' as const, decidedAt: NOW, checks: checks!, revision: { ...f.live, capturedAt: '2026-09-26T00:00:01.000Z' } }
    await stores.dispatches.update(teamId, dispatchId, { verdict })
    expect((await f.integrate()).refusal).toBe('verdict_required')
    verdict.checks[0].status = 'skipped'
    await stores.dispatches.update(teamId, dispatchId, { verdict: { ...verdict, decidedBy: 'manager' } })
    expect((await f.integrate()).refusal).toBe('checks_failed')
    expect(f.taskWorkspaces.integrate).not.toHaveBeenCalled()
  })

  it.each([workerId, 'wrk_rebound'])('does not reset a rejection by redispatching to %s', async target => {
    const f = await fixture()
    await f.verdicts.workerVerdict(full, { dispatchId, status: 'rejected' })
    if (target !== workerId) {
      await seedWorker(stores, { workerId: target, taskWorkspaceId: workspaceId })
      f.taskWorkspaces.get().unitId = target
    }
    await seedDispatch(stores, { dispatchId: 'dsp_retry', workerId: target, state: 'accepted' })
    expect((await f.integrate()).refusal).toBe('verdict_required')
    await stores.dispatches.update(teamId, 'dsp_retry', { state: 'completed' })
    await f.checks(undefined, target)
    expect(await f.pass('dsp_retry')).toMatchObject({ ok: false, userReport: expect.stringContaining(dispatchId) })
    expect((await f.integrate()).ok).toBe(false)
    f.live.contentHash = 'e'.repeat(64)
    expect((await f.pass('dsp_retry')).ok).toBe(false)
    await f.checks(undefined, target)
    expect((await f.pass('dsp_retry')).ok).toBe(true)
    expect((await f.integrate()).ok).toBe(true)
  })
})
