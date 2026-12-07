import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileTopicBriefStore } from '../adapters/file/file-topic-brief-store.js'
import { TopicBriefService } from '../services/topic-brief-service.js'
import type { DispatchRecord } from '../contracts/ade.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import { WorkspaceIntegrations } from './workspace-integrate.js'
import { setup as setupDispatchFixture } from './manager-worker-dispatch-fixtures.js'
import {
  makeHarness,
  managerCtx,
  NOW,
  setupAdeStores,
  teardownAdeStores,
  workerRecord,
  type AdeStores
} from './manager-controls-test-support.js'

let stores: AdeStores | undefined
let seq = 0
const ids = { next: (prefix: string) => `${prefix}_${++seq}` }

function makeTopicBriefs(s: AdeStores): TopicBriefService {
  return new TopicBriefService({
    store: new FileTopicBriefStore({ dataDir: s.dataDir, nowIso: () => NOW }),
    threadStore: s.threads,
    ids,
    nowIso: () => NOW
  })
}

function workspace(overrides: Partial<TaskWorkspaceRecord> = {}): TaskWorkspaceRecord {
  return {
    workspaceId: 'tws_1',
    ownerThreadId: 'thr_mgr',
    unitId: 'wrk_1',
    label: 'implement wishing well',
    isolation: 'worktree',
    sourceRoot: '/repo',
    repositoryRoot: '/repo',
    path: '/repo/.worktrees/wishing-well',
    startFrom: { kind: 'default-branch' },
    baseRevision: 'b'.repeat(40),
    branch: 'kun/wishing-well-tws_1',
    targetBranch: 'develop',
    state: 'ready',
    setup: { status: 'skipped' },
    changedFiles: ['src/feature.ts'],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  } as TaskWorkspaceRecord
}

function completedDispatch(overrides: Partial<DispatchRecord> = {}): DispatchRecord {
  return {
    dispatchId: 'dsp_1',
    teamId: 'thr_mgr',
    workerId: 'wrk_1',
    parentTurnId: 'turn_mgr_1',
    title: 'implement wishing well',
    task: 'Implement wishing well feature',
    mode: 'queue',
    state: 'completed',
    outcome: 'completed',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  } as DispatchRecord
}

beforeEach(() => {
  delete process.env.KUN_MANAGER_BASE_URL
})

afterEach(async () => {
  if (stores) await teardownAdeStores(stores)
  stores = undefined
})

describe('WorkspaceIntegrations Autopilot (Option B) quality gate', () => {
  it('refuses unattended integration with verdict_required before worker_verdict passed is recorded', async () => {
    stores = await setupAdeStores()
    await stores.teams.upsertWorker('thr_mgr', workerRecord({ dispatchIntentId: 'adi_1' }))
    await stores.dispatches.create(completedDispatch())

    const topicBriefs = makeTopicBriefs(stores)
    await topicBriefs.patch('thr_mgr', { autopilot: true, goal: 'Ship wishing well' })

    const { deps } = makeHarness(stores)
    deps.topicBriefs = topicBriefs
    const integrateSpy = vi.fn(async () => ({ outcome: 'applied' as const, record: workspace() }))
    deps.taskWorkspaces = {
      get: vi.fn(() => workspace()),
      list: vi.fn(() => [workspace()]),
      integrate: integrateSpy
    } as never

    const integrations = new WorkspaceIntegrations(deps)
    const awaitApproval = vi.fn(async () => 'allow' as const)
    const result = await integrations.integrate(
      managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: false }, awaitApproval }),
      { workspaceId: 'tws_1' }
    )

    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('verdict_required')
    expect(awaitApproval).not.toHaveBeenCalled()
    expect(integrateSpy).not.toHaveBeenCalled()
  })

  it('refuses auto-integration with checks_failed when any check in the passed verdict failed', async () => {
    stores = await setupAdeStores()
    await stores.teams.upsertWorker('thr_mgr', workerRecord())
    await stores.dispatches.create(completedDispatch({
      verdict: {
        status: 'passed',
        decidedBy: 'manager',
        decidedAt: NOW,
        checks: [
          { name: 'typecheck', source: 'host', status: 'passed' },
          { name: 'unit-tests', source: 'host', status: 'failed', detail: '1 test failed' }
        ]
      }
    }))

    const topicBriefs = makeTopicBriefs(stores)
    await topicBriefs.patch('thr_mgr', { autopilot: true })

    const { deps } = makeHarness(stores)
    deps.topicBriefs = topicBriefs
    const integrateSpy = vi.fn(async () => ({ outcome: 'applied' as const, record: workspace() }))
    deps.taskWorkspaces = {
      get: vi.fn(() => workspace()),
      list: vi.fn(() => [workspace()]),
      integrate: integrateSpy
    } as never

    const integrations = new WorkspaceIntegrations(deps)
    const result = await integrations.integrate(
      managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: false } }),
      { workspaceId: 'tws_1' }
    )

    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('checks_failed')
    expect(result.userReport).toContain('unit-tests')
    expect(integrateSpy).not.toHaveBeenCalled()
  })

  it('auto-integrates into local branch without interactive approval once verdict is passed and checks succeed', async () => {
    stores = await setupAdeStores()
    await stores.teams.upsertWorker('thr_mgr', workerRecord({ dispatchIntentId: 'adi_7' }))
    await stores.dispatches.create(completedDispatch({
      verdict: {
        status: 'passed',
        decidedBy: 'manager',
        decidedAt: NOW,
        checks: [
          { name: 'typecheck', source: 'host', status: 'passed' },
          { name: 'cross-review', source: 'reviewer', status: 'passed' }
        ]
      }
    }))

    const topicBriefs = makeTopicBriefs(stores)
    await topicBriefs.patch('thr_mgr', { autopilot: true, goal: 'Ship wishing well' })
    await topicBriefs.recordDispatch('thr_mgr', {
      dispatchIntentId: 'adi_7',
      taskSeq: 7,
      title: 'implement wishing well'
    })

    const { deps } = makeHarness(stores)
    deps.topicBriefs = topicBriefs
    const integrateSpy = vi.fn(async () => ({ outcome: 'applied' as const, record: workspace() }))
    deps.taskWorkspaces = {
      get: vi.fn(() => workspace()),
      list: vi.fn(() => [workspace()]),
      integrate: integrateSpy
    } as never

    const integrations = new WorkspaceIntegrations(deps)
    const awaitApproval = vi.fn(async () => 'deny' as const)
    const result = await integrations.integrate(
      managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: false }, awaitApproval }),
      { workspaceId: 'tws_1', mode: 'apply-patch' }
    )

    expect(result.ok).toBe(true)
    expect(result.outcome).toBe('applied')
    expect(awaitApproval).not.toHaveBeenCalled()
    expect(integrateSpy).toHaveBeenCalledWith('tws_1', 'apply-patch')

    const brief = await topicBriefs.get('thr_mgr')
    expect(brief.recentCompleted).toHaveLength(1)
    expect(brief.recentCompleted[0]).toMatchObject({
      title: 'implement wishing well',
      dispatchIntentId: 'adi_7',
      integrated: true
    })
  })

  it('skips the 60-second countdown and prefixes #seq when dispatching under Autopilot', async () => {
    const f = await setupDispatchFixture('full-access')
    const worktreeDir = join(f.root, 'worktree')
    await mkdir(join(worktreeDir, 'src'), { recursive: true })
    f.workspace.path = worktreeDir
    f.runtimeDeps.isAutopilot = () => true
    f.runtimeDeps.ensureDispatchSeq = async () => 5

    const result = await f.runtime.createWorker(f.ctx, f.assignment, f.context)
    expect(result.ok).toBe(true)
    expect(result.taskSeq).toBe(5)
    expect(result.userReport.startsWith('#5 ')).toBe(true)
    const afterCreate = await f.service.get(result.dispatchIntentId!)
    expect(['queued', 'starting', 'running']).toContain(afterCreate?.state)

    // Without advancing clock by 60_000ms, reconcile starts the worker immediately!
    await f.service.reconcile()
    await vi.waitFor(() => expect(f.runChild).toHaveBeenCalledTimes(1))
    const afterReconcile = await f.service.get(result.dispatchIntentId!)
    expect(afterReconcile?.state).toBe('running')
  })

  it('blocks stale passed verdict when a newer revision dispatch failed or has mismatched commit sha', async () => {
    stores = await setupAdeStores()
    await stores.teams.upsertWorker('thr_mgr', workerRecord())
    await stores.dispatches.create(completedDispatch({
      dispatchId: 'dsp_old_passed',
      createdAt: '2026-09-26T00:00:00.000Z',
      updatedAt: '2026-09-26T00:01:00.000Z',
      verdict: { status: 'passed', decidedBy: 'manager', decidedAt: NOW, checks: [] }
    }))
    await stores.dispatches.create(completedDispatch({
      dispatchId: 'dsp_newer_failed',
      state: 'failed',
      outcome: 'failed',
      createdAt: '2026-09-26T00:05:00.000Z',
      updatedAt: '2026-09-26T00:06:00.000Z'
    }))

    const topicBriefs = makeTopicBriefs(stores)
    await topicBriefs.patch('thr_mgr', { autopilot: true })

    const { deps } = makeHarness(stores)
    deps.topicBriefs = topicBriefs
    const integrateSpy = vi.fn(async () => ({ outcome: 'applied' as const, record: workspace() }))
    deps.taskWorkspaces = {
      get: vi.fn(() => workspace()),
      list: vi.fn(() => [workspace()]),
      integrate: integrateSpy
    } as never

    const integrations = new WorkspaceIntegrations(deps)
    const blockedByNewer = await integrations.integrate(
      managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: false } }),
      { workspaceId: 'tws_1' }
    )
    expect(blockedByNewer.ok).toBe(false)
    expect(blockedByNewer.refusal).toBe('verdict_required')
    expect(integrateSpy).not.toHaveBeenCalled()

    // Also block when verdict revision is stale relative to workerReport revision.
    await stores.dispatches.create(completedDispatch({
      dispatchId: 'dsp_head_mismatch',
      createdAt: '2026-09-26T00:10:00.000Z',
      updatedAt: '2026-09-26T00:11:00.000Z',
      workerReport: {
        summary: 'Updated implementation',
        outcome: 'succeeded',
        submittedAt: NOW,
        revision: {
          version: 1,
          target: { kind: 'task-workspace', workspaceId: 'tws_1' },
          headRevision: '2'.repeat(40),
          contentHash: 'b'.repeat(64),
          completeness: 'complete',
          fileCount: 2,
          capturedAt: NOW
        }
      },
      verdict: {
        status: 'passed',
        decidedBy: 'manager',
        decidedAt: NOW,
        checks: [],
        revision: {
          version: 1,
          target: { kind: 'task-workspace', workspaceId: 'tws_1' },
          headRevision: '1'.repeat(40),
          contentHash: 'a'.repeat(64),
          completeness: 'complete',
          fileCount: 2,
          capturedAt: NOW
        }
      }
    }))
    const blockedBySha = await integrations.integrate(
      managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: false } }),
      { workspaceId: 'tws_1' }
    )
    expect(blockedBySha.ok).toBe(false)
    expect(blockedBySha.refusal).toBe('verdict_required')
    expect(integrateSpy).not.toHaveBeenCalled()
  })
})
