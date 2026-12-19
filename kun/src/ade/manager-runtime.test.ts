import { managerRuntimeFixtureNow as NOW, turnRecord, childRunRecord, workspaceRecord } from './manager-runtime-fixtures.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerRecord } from '../contracts/ade.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import type { Turn } from '../contracts/turns.js'
import type { ChildRunRecord } from '../delegation/delegation-runtime-contracts.js'
import type { HarnessStatus } from '../contracts/harness.js'
import { FileDelegationStore } from '../delegation/delegation-runtime-contracts.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { createThreadRecord } from '../domain/thread.js'
import { BUILTIN_HARNESSES, KUN_NATIVE_CAPABILITIES } from '../harness/builtin-harnesses.js'
import { FileDispatchStore } from './dispatch-store.js'
import { FileTeamStore } from './team-store.js'
import { FileQuestionStore } from './question-store.js'
import { FileWorkerNoticeStore } from './worker-notice-store.js'
import { renderWorkerUpdates } from './notice-render.js'
import { DispatchDeliverer, type DelivererDelegation } from './dispatch-deliverer.js'
import { ManagerRuntime, type ManagerRuntimeDeps, type ManagerToolContext } from './manager-runtime.js'
import { shouldAdvertiseManagerTools } from '../domain/manager-tools.js'

let dataDir: string
let teams: FileTeamStore
let dispatches: FileDispatchStore
let questions: FileQuestionStore
let notices: FileWorkerNoticeStore
let childRuns: FileDelegationStore
let threads: InMemoryThreadStore

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'kun-ade-manager-'))
  teams = new FileTeamStore(dataDir, () => NOW)
  dispatches = new FileDispatchStore(dataDir, () => NOW)
  questions = new FileQuestionStore(dataDir, () => NOW)
  notices = new FileWorkerNoticeStore(dataDir, () => NOW)
  childRuns = new FileDelegationStore(join(dataDir, 'child-runs'))
  threads = new InMemoryThreadStore()
})

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

function managerThread(): ThreadRecord {
  return createThreadRecord({
    id: 'thr_mgr',
    title: 'manager',
    workspaceMode: 'ade',
    workspace: '/repo',
    model: 'model-x',
    providerId: 'prov-1'
  })
}

function readyStatus(harnessId: string): HarnessStatus {
  return { harnessId: harnessId as HarnessStatus['harnessId'], installed: 'yes', login: 'signed-in', checkedAt: NOW }
}

function managerCtx(overrides: Partial<ManagerToolContext> = {}): ManagerToolContext {
  return {
    threadId: 'thr_mgr',
    turnId: 'turn_mgr_1',
    workspace: '/repo',
    authority: { kunPermissionMode: 'full-access', interactive: false },
    signal: new AbortController().signal,
    awaitApproval: vi.fn(async () => 'deny' as const),
    ...overrides
  }
}

function makeRuntime(opts: {
  workspaceState?: TaskWorkspaceRecord['state']
  runChild?: (input: { childId?: string; prompt?: string }) => Promise<ChildRunRecord>
  capabilities?: typeof KUN_NATIVE_CAPABILITIES
  teamLimits?: ManagerRuntimeDeps['teamLimits']
  selector?: ManagerRuntimeDeps['selector']
  providerPool?: ManagerRuntimeDeps['providerPool']
  probedModels?: ManagerRuntimeDeps['probedModels']
  harnessDefaults?: ManagerRuntimeDeps['harnessDefaults']
} = {}) {
  const workspace = workspaceRecord(opts.workspaceState ?? 'ready')
  const runChild = vi.fn(opts.runChild ?? (async (input: { childId?: string }) =>
    childRunRecord({ id: input.childId ?? 'wrk_1' })))
  const resumeChild = vi.fn(async (input: { childId: string }) =>
    childRunRecord({ id: input.childId, resumeCount: 1 }))
  const delegation: DelivererDelegation = { runChild, resumeChild }
  const taskWorkspaces = {
    resolveParallelStart: vi.fn(async () => ({ sha: 'a'.repeat(40) })),
    create: vi.fn(async (_input: { isolation?: string }, _signal?: AbortSignal, pin?: import('./manager-worker-baseline.js').ParallelWorkerPin) => {
      if (pin) Object.assign(workspace, { parallelGroupId: pin.parallelGroupId, baseRevision: pin.sha })
      return workspace
    }),
    get: vi.fn(() => workspace),
    onChange: vi.fn(() => () => {}),
    registerAdeOwnership: vi.fn(async (_id: string, _owner: NonNullable<TaskWorkspaceRecord['adeOwnership']>) => workspace),
    bindUnit: vi.fn((_id: string, _workerId: string) => workspace),
    withReclaimUse: async <T>(_id: string, operation: () => T | Promise<T>) => operation(),
    captureForDispatch: vi.fn(async () => ({
      record: workspace,
      stat: { changedFiles: 1, insertions: 3, deletions: 2 }
    }))
  }
  const activity = { register: vi.fn(), apply: vi.fn(), get: vi.fn(() => undefined) }
  const turns = { getTurn: vi.fn(async () => null) }
  const deliverer = new DispatchDeliverer({
    teams,
    dispatches,
    taskWorkspaces: taskWorkspaces as never,
    delegation,
    childRuns,
    threads,
    turns: { interruptTurn: vi.fn(async () => ({ status: 'aborted' as const })) } as never,
    language: () => 'en'
  })
  const runtime = new ManagerRuntime({
    teams,
    dispatches,
    questions,
    notices,
    threads,
    turns: turns as never,
    sessionStore: { loadItems: vi.fn(async () => []) } as never,
    taskWorkspaces: taskWorkspaces as never,
    activity: activity as never,
    delegation,
    childRuns,
    catalog: {
      get: (id: string) => BUILTIN_HARNESSES.find((def) => def.id === id),
      list: () => BUILTIN_HARNESSES,
      isDisabled: () => false
    } as never,
    detector: { status: async (id: string) => readyStatus(id) } as never,
    capabilitiesForRoute: async () => opts.capabilities ?? KUN_NATIVE_CAPABILITIES,
    deliverer,
    ids: (() => { let seq = 0; return { next: (prefix: string) => `${prefix}_${(seq += 1)}` } })(),
    nowIso: () => NOW,
    language: () => 'en',
    allowUnattendedFullAccess: () => false,
    teamLimits: opts.teamLimits,
    providerPool: opts.providerPool,
    probedModels: opts.probedModels,
    harnessDefaults: opts.harnessDefaults,
    ...(opts.selector ? { selector: opts.selector } : {})
  })
  return { runtime, deliverer, runChild, resumeChild, taskWorkspaces, activity, turns, workspace }
}

const TOOL_CONTEXT = { workspace: '/repo' } as never

// These manager unit fixtures use a virtual checkout; real filesystem coverage
// lives in dispatch-deliverer.test.ts.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: (path: string) => path === '/repo/.worktrees/fix-login'
    ? Promise.resolve({ isDirectory: () => true }) : actual.stat(path) }
})

describe('shouldAdvertiseManagerTools', () => {
  it('advertises only on native-loop ADE threads that are not workers or rooms', () => {
    expect(shouldAdvertiseManagerTools({
      workspaceMode: 'ade', harnessId: 'kun'
    })).toBe(true)
    expect(shouldAdvertiseManagerTools({
      workspaceMode: 'ade', harnessId: 'claude-code'
    })).toBe(false)
    expect(shouldAdvertiseManagerTools({
      workspaceMode: 'ade', harnessId: 'kun', executionUnitKind: 'worker'
    })).toBe(false)
    expect(shouldAdvertiseManagerTools({
      workspaceMode: 'ade', harnessId: 'kun', roomAgent: true
    })).toBe(false)
    expect(shouldAdvertiseManagerTools({
      workspaceMode: 'code', harnessId: 'kun'
    })).toBe(false)
  })
})

describe('ManagerRuntime.createWorker', () => {
  beforeEach(async () => {
    await threads.upsert(managerThread())
  })

  it('creates worker, registers activity, persists dispatch and delivers it', async () => {
    const { runtime, runChild, taskWorkspaces, activity } = makeRuntime()
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'repair login redirect'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    expect(result.dispatched).toBe(true)
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.workerId).toBe(result.workerId)
    expect(worker.control).toBe('manager')
    // The worker write root is the task workspace, not the manager's checkout.
    expect(worker.securitySnapshot.allowedWritePaths).toEqual(['/repo/.worktrees/fix-login'])
    expect(taskWorkspaces.create).toHaveBeenCalledTimes(1)
    expect(taskWorkspaces.registerAdeOwnership).toHaveBeenCalledWith(result.taskWorkspaceId, {
      kind: 'worker', ownerId: result.workerId, reusable: false
    })
    expect(activity.register).toHaveBeenCalledWith(
      expect.objectContaining({ unitId: result.workerId, kind: 'worker', teamId: 'thr_mgr' })
    )
    // The preallocated child id is the worker thread id AND the run id.
    const runInput = runChild.mock.calls[0]![0] as Record<string, unknown>
    expect(runInput.childId).toBe(result.workerId)
    expect(runInput.clientRequestId).toBe(result.dispatchId)
    expect(result.userReport).toContain('fixer')
  })

  it.each([true, false])('reuses a workspace without assigning new ADE ownership (registered: %s)', async (registered) => {
    const { runtime, taskWorkspaces, workspace } = makeRuntime()
    if (registered) workspace.adeOwnership = { kind: 'worker', ownerId: 'wrk_original', closedAt: NOW }
    const result = await runtime.createWorker(managerCtx(), {
      label: 'follow-up', task: 'continue', workspace: { reuseTaskWorkspaceId: workspace.workspaceId }
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    expect(taskWorkspaces.create).not.toHaveBeenCalled()
    expect(taskWorkspaces.bindUnit).toHaveBeenCalledWith(workspace.workspaceId, result.workerId)
    if (registered) {
      expect(taskWorkspaces.registerAdeOwnership).toHaveBeenCalledWith(workspace.workspaceId, {
        kind: 'worker', ownerId: 'wrk_original', reusable: true
      })
    } else {
      expect(taskWorkspaces.registerAdeOwnership).not.toHaveBeenCalled()
    }
  })

  it('does not create a worker if reclamation wins reuse admission', async () => {
    const { runtime, taskWorkspaces, workspace, runChild } = makeRuntime()
    taskWorkspaces.withReclaimUse = async () => { throw new Error('reclaiming') }
    const result = await runtime.createWorker(managerCtx(), {
      label: 'follow-up', task: 'continue', workspace: { reuseTaskWorkspaceId: workspace.workspaceId }
    }, TOOL_CONTEXT)
    expect(result).toMatchObject({ ok: false, refusal: 'workspace_unavailable' })
    expect(taskWorkspaces.bindUnit).not.toHaveBeenCalled()
    expect(await dispatches.list('thr_mgr')).toEqual([])
    expect(runChild).not.toHaveBeenCalled()
  })

  it('scopes the snapshot to the settled worktree path, not the provisional source root', async () => {
    // Regression: `create` returns before the checkout exists — its `path`
    // still points at the manager workspace. The snapshot must wait for
    // settlement or the worker can write nowhere.
    const { runtime, runChild, taskWorkspaces } = makeRuntime()
    taskWorkspaces.create.mockResolvedValue({ ...workspaceRecord('creating'), path: '/repo' })
    taskWorkspaces.get.mockReturnValueOnce(workspaceRecord('ready'))
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'repair login redirect'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.securitySnapshot.sandboxRoot).toBe('/repo/.worktrees/fix-login')
    expect(worker.securitySnapshot.allowedWritePaths).toEqual(['/repo/.worktrees/fix-login'])
    expect(runChild).toHaveBeenCalled()
  })

  it('refuses worker creation when the task workspace fails to materialize', async () => {
    const { runtime, runChild, taskWorkspaces } = makeRuntime()
    taskWorkspaces.create.mockResolvedValue({ ...workspaceRecord('creating'), path: '/repo' })
    taskWorkspaces.get.mockReturnValueOnce({
      ...workspaceRecord('failed'), lastError: 'source is not a git repository'
    })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'repair login redirect'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('workspace_unavailable')
    expect(result.userReport).toContain('not a git repository')
    expect((await teams.get('thr_mgr'))!.workers).toHaveLength(0)
    expect(runChild).not.toHaveBeenCalled()
  })

  it('routes omitted-agent creates through the selector and persists its decision', async () => {
    const { runtime, runChild } = makeRuntime({
      selector: {
        profiles: async () => [{
          kind: 'profile' as const,
          id: 'reviewer',
          source: 'configured' as const,
          profile: {
            mode: 'subagent' as const,
            toolPolicy: 'inherit' as const,
            name: 'Reviewer',
            description: 'reviews diffs',
            delegationNotes: 'login redirect specialist',
            harnessId: 'claude-code' as const,
            credentialMode: 'native-login' as const,
            model: 'claude-sonnet-5'
          }
        }],
        quota: async () => null,
        agentOrder: () => [],
        modelCostTier: () => 0 as const
      }
    })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', role: 'reviewer', task: 'repair login redirect'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    expect(result.selection?.reason.length).toBeLessThanOrEqual(2_000)
    const team = await teams.get('thr_mgr')
    expect(team).not.toBeNull()
    const worker = team!.workers[0]!
    expect(worker.route).toMatchObject({
      harnessId: 'claude-code',
      credentialMode: 'native-login',
      model: 'claude-sonnet-5'
    })
    expect(worker.profileId).toBe('reviewer')
    expect(worker.selection).toMatchObject({ reason: expect.stringContaining('Reviewer') })
    expect(worker.selection!.score).toBeCloseTo(1, 5)
    expect(worker.selection!.alternatives.length).toBeGreaterThan(0)
    expect(result.selection?.reason).toBe(worker.selection!.reason)
    expect(result.userReport).toContain('Selected Reviewer')
    const runInput = runChild.mock.calls[0]![0] as Record<string, unknown>
    expect(runInput.profile).toBe('reviewer')
    expect(runInput.routing).toMatchObject({
      method: 'worker-selector',
      selectedKind: 'profile',
      selectedId: 'reviewer'
    })
    expect((runInput.routing as { candidates: unknown[] }).candidates.length)
      .toBeGreaterThan(0)
  })

  it('keeps the manager-route fallback when selector inputs are absent', async () => {
    const { runtime } = makeRuntime()
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.route).toMatchObject({
      harnessId: 'kun', model: 'model-x', providerId: 'prov-1', credentialMode: 'provider'
    })
    expect(worker.profileId).toBeUndefined()
    expect(worker.selection).toBeUndefined()
  })

  it('returns a refusal when the selector finds no eligible route', async () => {
    const { runtime, taskWorkspaces } = makeRuntime({
      selector: {
        profiles: async () => [],
        quota: async () => null,
        agentOrder: () => [],
        modelCostTier: () => 0 as const
      },
      capabilities: {
        statuses: {},
        facts: { sandbox: 'none', usageReporting: 'none', compactionOwner: 'harness' }
      } as never
    })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('invalid_agent')
    expect(taskWorkspaces.create).not.toHaveBeenCalled()
  })

  it('refuses at the hard worker limit without touching workspaces', async () => {
    const { runtime, taskWorkspaces, runChild } = makeRuntime({
      teamLimits: () => ({ hardWorkers: 1 })
    })
    await teams.ensure('thr_mgr', { hardWorkers: 1 })
    await teams.upsertWorker('thr_mgr', {
      workerId: 'wrk_busy',
      label: 'busy',
      route: { harnessId: 'kun', model: 'model-x', credentialMode: 'provider' },
      permissionMode: 'default',
      lifecycle: 'persistent',
      securitySnapshot: { sandboxRoot: '/repo', memoryEnabled: false },
      control: 'manager',
      state: 'active',
      createdAt: NOW
    } as WorkerRecord)
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('worker_limit')
    expect(taskWorkspaces.create).not.toHaveBeenCalled()
    expect(runChild).not.toHaveBeenCalled()
  })

  it('refuses admission when the harness misses required capabilities', async () => {
    const missing = structuredClone(KUN_NATIVE_CAPABILITIES)
    missing.statuses.structuredStreaming = {
      supported: false, reason: 'not-implemented', message: 'no stream'
    }
    const { runtime, taskWorkspaces } = makeRuntime({ capabilities: missing })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task', agent: { harnessId: 'kun' }
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('admission')
    expect(result.admission && !result.admission.ok && result.admission.missing.length).toBeTruthy()
    expect(taskWorkspaces.create).not.toHaveBeenCalled()
  })

  it('rejects a model outside the harness static model list', async () => {
    const { runtime } = makeRuntime()
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task',
      agent: { harnessId: 'claude-code', model: 'not-a-model' }
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('invalid_agent')
    expect(result.userReport).toContain('not-a-model')
  })

  it('dispatches claude-code on a kun/<provider>/<model> gateway route', async () => {
    const { runtime } = makeRuntime({
      providerPool: async (providerId) =>
        providerId === 'deepseek'
          ? { kind: 'http', gatewayExportable: true, models: ['deepseek-chat', 'deepseek-reasoner'] }
          : undefined
    })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task',
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'kun-gateway',
        model: 'kun/deepseek/deepseek-chat'
      }
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.route).toMatchObject({
      harnessId: 'claude-code',
      credentialMode: 'kun-gateway',
      providerId: 'deepseek',
      model: 'kun/deepseek/deepseek-chat'
    })
  })

  it('rejects a gateway route whose provider is not configured', async () => {
    const { runtime, taskWorkspaces } = makeRuntime({
      providerPool: async () => undefined
    })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task',
      agent: {
        harnessId: 'claude-code',
        credentialMode: 'kun-gateway',
        model: 'kun/ghost/some-model'
      }
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('invalid_agent')
    expect(result.userReport).toContain('"ghost"')
    expect(taskWorkspaces.create).not.toHaveBeenCalled()
  })

  it('applies harnesses.defaults for isolation and permission on a pin', async () => {
    const { runtime, taskWorkspaces } = makeRuntime({
      // A natively-sandboxed harness so 'local' isolation is admissible.
      capabilities: {
        ...KUN_NATIVE_CAPABILITIES,
        facts: { ...KUN_NATIVE_CAPABILITIES.facts, sandbox: 'native' }
      },
      harnessDefaults: (id) =>
        id === 'claude-code'
          ? { isolation: 'local', permissionMode: 'acceptEdits', model: 'claude-opus-5' }
          : undefined
    })
    const result = await runtime.createWorker(
      // Interactive so a full-access-mapped mode is admissible.
      managerCtx({ authority: { kunPermissionMode: 'full-access', interactive: true } }),
      { label: 'fixer', task: 'task', agent: { harnessId: 'claude-code' } },
      TOOL_CONTEXT
    )
    expect(result.ok, JSON.stringify(result)).toBe(true)
    // defaults.isolation='local' → the task workspace is still created but
    // records a local (non-worktree) working directory.
    expect(taskWorkspaces.create).toHaveBeenCalledTimes(1)
    expect(taskWorkspaces.create.mock.calls[0]![0]).toMatchObject({ isolation: 'local' })
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.route.model).toBe('claude-opus-5')
    // defaults.permissionMode='acceptEdits' survives the full-access
    // authority clamp; without the default the fallback would be 'default'.
    expect(worker.permissionMode).toBe('acceptEdits')
    expect(result.permissionMode).toMatchObject({
      effective: 'acceptEdits',
      downgraded: false
    })
  })

  it('explicit worker_create fields win over harnesses.defaults', async () => {
    const { runtime, taskWorkspaces } = makeRuntime({
      harnessDefaults: (id) =>
        id === 'claude-code'
          ? { isolation: 'local', permissionMode: 'acceptEdits', model: 'claude-opus-5' }
          : undefined
    })
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task',
      workspace: { isolation: 'worktree' },
      permissionMode: 'default',
      agent: { harnessId: 'claude-code', model: 'claude-sonnet-5' }
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    // Explicit worktree request beats the 'local' default.
    expect(taskWorkspaces.create).toHaveBeenCalledTimes(1)
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.permissionMode).toBe('default')
    expect(worker.route).toMatchObject({ model: 'claude-sonnet-5' })
  })

  it('clamps a requested permission mode past the manager authority', async () => {
    const { runtime, runChild } = makeRuntime()
    const result = await runtime.createWorker(
      managerCtx({ authority: { kunPermissionMode: 'approve-for-me', interactive: false } }),
      { label: 'fixer', task: 'task', permissionMode: 'full-access' },
      TOOL_CONTEXT
    )
    expect(result.ok).toBe(true)
    expect(result.permissionMode).toEqual({
      requested: 'full-access', effective: 'approve-for-me', downgraded: true
    })
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.permissionMode).toBe('approve-for-me')
    // Non-interactive turns never ask; the downgrade is silent.
    const runInput = runChild.mock.calls[0]![0] as Record<string, unknown>
    expect(runInput.childId).toBe(worker.workerId)
  })

  it('asks the user for full-access escalation and refuses when declined', async () => {
    const awaitApproval = vi.fn(async () => 'deny' as const)
    const { runtime, taskWorkspaces, runChild } = makeRuntime()
    const result = await runtime.createWorker(
      managerCtx({
        authority: { kunPermissionMode: 'approve-for-me', interactive: true },
        awaitApproval
      }),
      { label: 'fixer', task: 'task', permissionMode: 'full-access' },
      TOOL_CONTEXT
    )
    expect(result.ok).toBe(false)
    expect(result.refusal).toBe('escalation_declined')
    expect(awaitApproval).toHaveBeenCalledTimes(1)
    expect(taskWorkspaces.create).not.toHaveBeenCalled()
    expect(runChild).not.toHaveBeenCalled()
    expect(await teams.get('thr_mgr')).toMatchObject({ workers: [] })
  })

  it('runs at the requested mode once the user confirms escalation', async () => {
    const awaitApproval = vi.fn(async () => 'allow' as const)
    const { runtime } = makeRuntime()
    const result = await runtime.createWorker(
      managerCtx({
        authority: { kunPermissionMode: 'approve-for-me', interactive: true },
        awaitApproval
      }),
      { label: 'fixer', task: 'task', permissionMode: 'full-access' },
      TOOL_CONTEXT
    )
    expect(result.ok).toBe(true)
    expect(result.permissionMode?.effective).toBe('full-access')
    expect(result.permissionMode?.downgraded).toBe(false)
    const worker = (await teams.get('thr_mgr'))!.workers[0]!
    expect(worker.permissionMode).toBe('full-access')
  })

  it('reports workspace-pending and delivers once the workspace is ready', async () => {
    const { runtime, taskWorkspaces, runChild } = makeRuntime({ workspaceState: 'creating' })
    // createWorker settles the snapshot on the final path (first get → ready);
    // the store can still report mid-creation state when the deliverer looks
    // the workspace up.
    taskWorkspaces.get.mockReturnValueOnce(workspaceRecord('ready'))
    const result = await runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task'
    }, TOOL_CONTEXT)
    expect(result.ok).toBe(true)
    expect(result.dispatched).toBe(false)
    expect(result.deliveryPending).toBe('workspace')
    expect(runChild).not.toHaveBeenCalled()
    // Workspace resolves → onChange → handleWorkspaceChange retries delivery.
    taskWorkspaces.get.mockReturnValue({ ...workspaceRecord('ready') })
    await runtime.handleWorkspaceChange(workspaceRecord('ready'))
    expect(runChild).toHaveBeenCalledTimes(1)
    expect((await dispatches.get('thr_mgr', result.dispatchId!))?.state).toBe('accepted')
  })

  it('keeps batch accounting: requested = created + failed + skipped', async () => {
    const { runtime } = makeRuntime({ teamLimits: () => ({ hardWorkers: 2 }) })
    await teams.ensure('thr_mgr', { hardWorkers: 2 })
    const result = await runtime.createWorkerBatch(managerCtx(), {
      items: [
        { label: 'a', task: 'ta' },
        { label: 'b', task: 'tb' },
        { label: 'c', task: 'tc' },
        { label: 'd', task: 'td' }
      ]
    }, TOOL_CONTEXT)
    expect(result.requested).toBe(4)
    expect(result.created).toBe(2)
    expect(result.failed).toBe(1)
    expect(result.skipped).toBe(1)
    expect(result.items[2]).toMatchObject({ index: 2, label: 'c' })
    expect(result.items[2]!.result).not.toBe('skipped')
    expect(result.items[3]).toEqual({ index: 3, label: 'd', result: 'skipped' })
    expect(result.requested).toBe(result.created + result.failed + result.skipped)
  })
})

describe('ManagerRuntime worker terminal handling', () => {
  beforeEach(async () => {
    await threads.upsert(managerThread())
  })

  async function createAndDeliver(opts: Parameters<typeof makeRuntime>[0] = {}) {
    const helpers = makeRuntime(opts)
    const result = await helpers.runtime.createWorker(managerCtx(), {
      label: 'fixer', task: 'task'
    }, TOOL_CONTEXT)
    return { ...helpers, result }
  }

  /** A delivered worker's own thread with one turn attached. */
  function upsertWorkerThread(workerId: string, turn: Partial<Turn>) {
    const record = createThreadRecord({
      id: workerId,
      title: 'worker',
      workspace: '/repo/.worktrees/fix-login',
      model: 'model-x',
      relation: 'side',
      parentThreadId: 'thr_mgr',
      executionUnit: {
        kind: 'worker', teamId: 'thr_mgr', managerThreadId: 'thr_mgr',
        label: 'fixer', lifecycle: 'persistent', control: 'manager'
      }
    })
    record.turns = [turnRecord({ id: 'turn_w1', threadId: workerId, ...turn })]
    return threads.upsert(record)
  }

  it('completes the dispatch, stores the capture stat and enqueues a notice', async () => {
    const { runtime, result } = await createAndDeliver()
    const workerId = result.workerId!
    await upsertWorkerThread(workerId, {
      status: 'completed', clientRequestId: result.dispatchId
    })
    await dispatches.update('thr_mgr', result.dispatchId!, { workerReport: {
      summary: 'Found a preview bug. '.repeat(150), outcome: 'partial', submittedAt: NOW,
      checks: [{ name: 'packaged UI', status: 'failed', detail: 'External browser still opens' }],
      risks: ['Not fixed yet']
    } })
    await runtime.handleWorkerTurnTerminal(workerId, 'turn_w1', 'completed')
    const dispatch = await dispatches.get('thr_mgr', result.dispatchId!)
    expect(dispatch?.state).toBe('completed')
    expect(dispatch?.outcome).toBe('completed')
    expect(dispatch?.turnId).toBe('turn_w1')
    expect(dispatch?.capture).toEqual({ changedFiles: 1, insertions: 3, deletions: 2 })
    const pending = await notices.pending('thr_mgr')
    expect(pending).toHaveLength(1)
    expect(pending[0]!.kind).toBe('dispatch_completed')
    expect(pending[0]!.dispatchId).toBe(result.dispatchId)
    const prompt = renderWorkerUpdates(pending, 'en').prompt
    expect(prompt).toContain('Found a preview bug.')
    expect(prompt).toContain('[failed] packaged UI: External browser still opens')
    expect(prompt).toContain('Not fixed yet')
    expect(prompt).toContain('self-contained final answer')
    await runtime.handleWorkerTurnTerminal(workerId, 'turn_w1', 'completed')
    expect(await notices.pending('thr_mgr')).toHaveLength(1)
  })

  it('runs a captured checkout again after review and reports the second completion', async () => {
    const { runtime, result, taskWorkspaces, workspace, resumeChild } = await createAndDeliver()
    const workerId = result.workerId!
    await upsertWorkerThread(workerId, { status: 'completed', clientRequestId: result.dispatchId })
    await runtime.handleWorkerTurnTerminal(workerId, 'turn_w1', 'completed')
    workspace.state = 'captured'
    await dispatches.update('thr_mgr', result.dispatchId!, { verdict: { status: 'needs_changes', checks: [] } })
    await childRuns.upsert(childRunRecord({ id: workerId, status: 'completed' }))
    const next = await runtime.controls.workerSend(managerCtx(), { workerId, task: 'repair review findings' })
    expect(next).toMatchObject({ ok: true, dispatched: true })
    expect(resumeChild).toHaveBeenCalledTimes(1)
    expect((await dispatches.get('thr_mgr', next.dispatchId!))?.verdict?.status).toBe('pending')
    await upsertWorkerThread(workerId, { id: 'turn_w2', status: 'completed', clientRequestId: next.dispatchId })
    await runtime.handleWorkerTurnTerminal(workerId, 'turn_w2', 'completed')
    expect(taskWorkspaces.captureForDispatch).toHaveBeenCalledTimes(2)
    expect((await dispatches.get('thr_mgr', result.dispatchId!))?.verdict?.status).toBe('needs_changes')
    expect((await notices.pending('thr_mgr')).map((notice) => notice.dispatchId)).toEqual([result.dispatchId, next.dispatchId])
  })

  it('ignores user-originated worker turns that carry no dispatch', async () => {
    const { runtime, result } = await createAndDeliver()
    await upsertWorkerThread(result.workerId!, {
      id: 'turn_manual', status: 'completed'
    })
    await runtime.handleWorkerTurnTerminal(result.workerId!, 'turn_manual', 'completed')
    expect((await dispatches.get('thr_mgr', result.dispatchId!))?.state).toBe('accepted')
    expect(await notices.pending('thr_mgr')).toHaveLength(0)
  })

  it('backfills turnId on turn_started via the event observer', async () => {
    const { runtime, result } = await createAndDeliver()
    const workerId = result.workerId!
    await upsertWorkerThread(workerId, {
      status: 'running', clientRequestId: result.dispatchId
    })
    // The delegate is sync fire-and-forget; drive the async backfill directly.
    await (runtime as unknown as {
      lifecycle: { backfillDispatchTurnId(t: string, id: string): Promise<void> }
    }).lifecycle.backfillDispatchTurnId(workerId, 'turn_w1')
    expect(await notices.pending('thr_mgr')).toHaveLength(0)
    expect((await dispatches.get('thr_mgr', result.dispatchId!))?.turnId).toBe('turn_w1')
  })

  it('reconcileOnStartup replays terminal handling for already-finished turns', async () => {
    const { runtime, result } = await createAndDeliver()
    const workerId = result.workerId!
    // Simulate crash: turn completed while the host was down, dispatch still
    // `accepted` without the terminal write.
    await upsertWorkerThread(workerId, {
      status: 'completed', clientRequestId: result.dispatchId
    })
    await runtime.reconcileOnStartup()
    const dispatch = await dispatches.get('thr_mgr', result.dispatchId!)
    expect(dispatch?.state).toBe('completed')
    expect(await notices.pending('thr_mgr')).toHaveLength(1)
  })
})
