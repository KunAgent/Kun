import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileArtifactStore } from '../artifacts/artifact-store.js'
import { GRAPH_CONTRACT_VERSION, GraphNodeAttemptV1Schema } from '../contracts/graph.js'
import type { ChildRunRecord, DelegationRuntime } from '../delegation/delegation-runtime.js'
import { GraphControlService } from './graph-control-service.js'
import { GraphRecoveryService } from './graph-recovery-service.js'
import { FileGraphRunStore } from './graph-run-store.js'
import {
  testAssignmentSnapshot,
  testCompletedChild,
  testGraphConfig,
  testGraphPlan
} from './graph-test-fixtures.test-support.js'
import { FileGraphWriteCoordinator } from './graph-write-coordinator.js'
import { effectiveRunAttemptCount } from './graph-scheduler-policy.js'

const roots: string[] = []
const execFileAsync = promisify(execFile)

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('GraphRecoveryService', () => {
  it.each([true, false])('records orphan cleanup and respects retry permission: %s', async allowRetry => {
    const root = await mkdtemp(join(tmpdir(), 'kun-graph-recovery-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    const config = testGraphConfig({
      scheduler: { maxAttemptsPerNode: 1 }
    })
    let id = 0
    const nextId = (prefix: string) => `${prefix}_${++id}`
    const store = new FileGraphRunStore({
      rootDir: join(root, 'graphs'),
      artifactStore: new FileArtifactStore(join(root, 'artifacts')),
      config: () => config,
      nextId
    })
    const control = new GraphControlService({ store, config: () => config, nextId })
    await control.create({
      runId: 'run_1',
      threadId: 'thread_1',
      projectId: 'project_1',
      sourceTurnId: 'turn_1',
	      plan: testGraphPlan({
	        workspaceRoot: workspace,
	        nodes: testGraphPlan().nodes.map((node) => ({
	          ...node,
	          maxAttempts: 1
	        })),
	        budget: {
	          ...testGraphPlan().budget,
	          maxAttemptsPerNode: 1
	        }
	      }),
      commandId: 'create_1',
      idempotencyKey: 'create_1',
      start: true
    })
    let run = (await store.get('run_1'))!
    run = (await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'ready_1',
      idempotencyKey: 'ready_1',
      event: {
        type: 'node_status_changed',
        payload: { nodeId: 'research', from: 'pending', to: 'ready' }
      }
    })).state
    const attempt = GraphNodeAttemptV1Schema.parse({
      version: GRAPH_CONTRACT_VERSION,
      id: 'attempt_1',
      runId: run.id,
      nodeId: 'research',
      revision: 1,
      attemptNumber: 1,
      iteration: 0,
      commandId: 'attempt_command_1',
      idempotencyKey: 'attempt_1',
      status: 'queued',
      assignment: {
        ...testAssignmentSnapshot(),
        workspaceRoot: workspace
      },
      childThreadId: 'child_1',
      queuedAt: new Date().toISOString(),
      tokenUsage: 0,
      elapsedMs: 0
    })
    run = (await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'attempt_created_1',
      idempotencyKey: 'attempt_created_1',
      event: { type: 'attempt_created', payload: { attempt } }
    })).state
    const signal = vi.fn()
    const canDelegate = vi.fn(async () => allowRetry)
    const delegation = {
      reconcileOrphanedChildRuns: vi.fn(async () => 1)
    } as unknown as DelegationRuntime
    const recovery = new GraphRecoveryService({
      store,
      config: () => config,
      writes: new FileGraphWriteCoordinator({
        rootDir: join(root, 'writes'),
        config: () => config,
        nextId
      }),
      delegation: () => delegation,
      canDelegate,
      supervision: () => ({ signal }),
      nextId
    })

    const report = await recovery.reconcile()
    expect(canDelegate).toHaveBeenCalledWith(expect.objectContaining({ id: run.id }), 'retry')
    const recovered = (await store.get('run_1'))!
    expect(report).toMatchObject({
      runsInspected: 1,
      orphanedAttempts: 1,
      retriedNodes: allowRetry ? 1 : 0,
      orphanedChildRuns: 1
    })
    expect(recovered.nodes.research.status).toBe(allowRetry ? 'ready' : 'failed')
    expect(recovered.nodes.research.attempts[0]?.status).toBe('orphaned')
    expect(effectiveRunAttemptCount(recovered)).toBe(0)
    expect(recovered.cleanup).toEqual([
      expect.objectContaining({
        resourceKind: 'worker',
        resourceId: 'child_1',
        state: 'orphaned'
      })
    ])
    expect(signal).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'recovery',
      nodeIds: ['research']
    }))
  })

  it('recovers a persisted completed child exactly once instead of orphaning it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-graph-recovery-complete-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    const config = testGraphConfig()
    let id = 0
    const nextId = (prefix: string) => `${prefix}_${++id}`
    const store = new FileGraphRunStore({
      rootDir: join(root, 'graphs'),
      artifactStore: new FileArtifactStore(join(root, 'artifacts')),
      config: () => config,
      nextId
    })
    const control = new GraphControlService({ store, config: () => config, nextId })
    await control.create({
      runId: 'run_completed_child',
      threadId: 'thread_1',
      projectId: 'project_1',
      sourceTurnId: 'turn_1',
      plan: testGraphPlan({ workspaceRoot: workspace }),
      commandId: 'create_completed_child',
      idempotencyKey: 'create_completed_child',
      start: true
    })
    let run = (await store.get('run_completed_child'))!
    run = (await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'ready_completed_child',
      idempotencyKey: 'ready_completed_child',
      event: {
        type: 'node_status_changed',
        payload: { nodeId: 'research', from: 'pending', to: 'ready' }
      }
    })).state
    const attempt = GraphNodeAttemptV1Schema.parse({
      version: GRAPH_CONTRACT_VERSION,
      id: 'attempt_completed_child',
      runId: run.id,
      nodeId: 'research',
      revision: 1,
      attemptNumber: 1,
      iteration: 0,
      commandId: 'attempt_completed_child',
      idempotencyKey: 'attempt_completed_child',
      status: 'queued',
      assignment: {
        ...testAssignmentSnapshot(),
        workspaceRoot: workspace
      },
      childThreadId: 'child_completed',
      queuedAt: new Date().toISOString(),
      tokenUsage: 0,
      elapsedMs: 0
    })
    run = (await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'attempt_created_completed',
      idempotencyKey: 'attempt_created_completed',
      event: { type: 'attempt_created', payload: { attempt } }
    })).state
    const child = {
      id: 'child_completed',
      parentThreadId: 'thread_1',
      parentTurnId: 'turn_1',
      prompt: 'bounded',
      status: 'completed',
      summary: '审'.repeat(4_311),
      evidence: undefined,
      usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12 },
      durationMs: 25,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      returnFormat: 'summary'
    } as ChildRunRecord
    const delegation = {
      reconcileOrphanedChildRuns: vi.fn(async () => 0),
      diagnostics: vi.fn(async () => ({
        enabled: true,
        active: 0,
        childRuns: [child],
        aggregates: []
      }))
    } as unknown as DelegationRuntime
    const recovery = new GraphRecoveryService({
      store,
      config: () => config,
      writes: new FileGraphWriteCoordinator({
        rootDir: join(root, 'writes'),
        config: () => config,
        nextId
      }),
      delegation: () => delegation,
      nextId
    })

    const first = await recovery.reconcile()
    const recovered = (await store.get(run.id))!
    expect(first).toMatchObject({
      completedChildrenRecovered: 1,
      orphanedAttempts: 0
    })
    expect(recovered.nodes.research.status).toBe('submitted')
    expect(recovered.nodes.research.attempts[0]).toMatchObject({
      status: 'submitted',
      tokenUsage: 12,
      elapsedMs: 25
    })
    expect(recovered.nodes.research.attempts[0]?.result?.summary).toHaveLength(4_096)
    expect(recovered.nodes.research.attempts[0]?.result?.evidence[0]).toHaveLength(4_096)
    expect(recovered.budget.totalTokens).toBe(12)

    const recoveredSeq = recovered.lastEventSeq
    const second = await recovery.reconcile()
    expect(second.completedChildrenRecovered).toBe(0)
    expect((await store.get(run.id))?.lastEventSeq).toBe(recoveredSeq)
  })

  it('uses the live Host finalizer to recover files and verified checks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-graph-recovery-finalize-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    await mkdir(join(workspace, 'src'), { recursive: true })
    await writeFile(join(workspace, 'src', 'base.txt'), 'base\n')
    await git(workspace, ['init'])
    await git(workspace, ['config', 'user.email', 'graph-test@example.test'])
    await git(workspace, ['config', 'user.name', 'Graph Test'])
    await git(workspace, ['add', '.'])
    await git(workspace, ['commit', '-m', 'test: base'])
    const config = testGraphConfig({
      writeIsolation: { mode: 'serialize', allowWorktrees: false }
    })
    let id = 0
    const nextId = (prefix: string) => `${prefix}_${++id}`
    const store = new FileGraphRunStore({
      rootDir: join(root, 'graphs'),
      artifactStore: new FileArtifactStore(join(root, 'artifacts')),
      config: () => config,
      nextId
    })
    const base = testGraphPlan()
    const source = base.nodes[0]!
    if (source.assignment?.kind !== 'ephemeral') {
      throw new Error('expected ephemeral test assignment')
    }
    const writableSource = {
      ...source,
      assignment: { ...source.assignment, toolPolicy: 'inherit' as const },
      completion: {
        ...source.completion,
        requiredResultFields: ['summary' as const],
        review: {
          ...source.completion.review,
          deterministicChecks: ['verification']
        }
      },
      readScopes: ['.'],
      writeScopes: ['src']
    }
    const control = new GraphControlService({ store, config: () => config, nextId })
    await control.create({
      runId: 'run_recovery_finalize',
      threadId: 'thread_1',
      projectId: 'project_1',
      sourceTurnId: 'turn_1',
      plan: testGraphPlan({
        workspaceRoot: workspace,
        nodes: [writableSource],
        edges: [],
        completionNodeIds: [writableSource.id]
      }),
      commandId: 'create_recovery_finalize',
      idempotencyKey: 'create_recovery_finalize',
      start: true
    })
    let run = (await store.get('run_recovery_finalize'))!
    run = (await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'ready_recovery_finalize',
      idempotencyKey: 'ready_recovery_finalize',
      event: {
        type: 'node_status_changed',
        payload: { nodeId: writableSource.id, from: 'pending', to: 'ready' }
      }
    })).state
    const writes = new FileGraphWriteCoordinator({
      rootDir: join(root, 'writes'),
      config: () => config,
      nextId
    })
    const claim = await writes.acquire({
      runId: run.id,
      nodeId: writableSource.id,
      attemptId: 'attempt_recovery_finalize',
      workspaceRoot: workspace,
      scopes: ['src']
    })
    if (!claim.acquired) throw new Error('expected write claim')
    const attempt = GraphNodeAttemptV1Schema.parse({
      version: GRAPH_CONTRACT_VERSION,
      id: 'attempt_recovery_finalize',
      runId: run.id,
      nodeId: writableSource.id,
      revision: run.currentRevision,
      attemptNumber: 1,
      iteration: 0,
      commandId: 'attempt_recovery_finalize',
      idempotencyKey: 'attempt_recovery_finalize',
      status: 'queued',
      assignment: {
        ...testAssignmentSnapshot(),
        workspaceRoot: claim.workspaceRoot,
        readScopes: ['.'],
        writeScopes: ['src'],
        toolPolicy: 'inherit',
        sandboxMode: 'workspace-write'
      },
      childThreadId: 'child_recovery_finalize',
      queuedAt: new Date().toISOString(),
      tokenUsage: 0,
      elapsedMs: 0
    })
    await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'persist_recovery_finalize',
      idempotencyKey: 'persist_recovery_finalize',
      event: { type: 'attempt_created', payload: { attempt } }
    })
    await writeFile(join(workspace, 'src', 'result.txt'), 'worker result\n')
    const child = testCompletedChild('child_recovery_finalize', 'Recovered result.')
    const delegation = {
      reconcileOrphanedChildRuns: vi.fn(async () => 0),
      diagnostics: vi.fn(async () => ({
        enabled: true,
        active: 0,
        childRuns: [child],
        aggregates: []
      }))
    } as unknown as DelegationRuntime
    const verifyChecks = vi.fn(async () => [{
      name: 'verification',
      status: 'passed' as const,
      summary: 'Host verification passed.',
      artifactRefs: [],
      command: ['git', 'diff', '--check', 'HEAD'],
      exitCode: 0,
      workspaceRevision: 'test-revision',
      outputSummary: 'No output.'
    }])
    const recovery = new GraphRecoveryService({
      store,
      config: () => config,
      writes,
      delegation: () => delegation,
      verifyChecks,
      nextId
    })

    await recovery.reconcile()
    const recovered = (await store.get(run.id))!
    const recoveredAttempt = recovered.nodes.research.attempts[0]!
    expect(verifyChecks).toHaveBeenCalledOnce()
    expect(recoveredAttempt.result).toMatchObject({
      changedFiles: ['src/result.txt'],
      verifiedChecks: [expect.objectContaining({
        name: 'verification',
        status: 'passed'
      })]
    })
    expect(recoveredAttempt.validation).toMatchObject({ valid: true })
    expect(recoveredAttempt.status).toBe('submitted')
  })

  it('finishes a fenced cancellation before considering a persisted child result', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-graph-recovery-cancel-'))
    roots.push(root)
    const config = testGraphConfig()
    let id = 0
    const nextId = (prefix: string) => `${prefix}_${++id}`
    const store = new FileGraphRunStore({
      rootDir: join(root, 'graphs'),
      artifactStore: new FileArtifactStore(join(root, 'artifacts')),
      config: () => config,
      nextId
    })
    const control = new GraphControlService({
      store,
      config: () => config,
      cancelActive: async () => {
        throw new Error('simulated process exit after cancellation fence')
      },
      nextId
    })
    await control.create({
      runId: 'run_cancel_recovery',
      threadId: 'thread_1',
      projectId: 'project_1',
      sourceTurnId: 'turn_1',
      plan: testGraphPlan(),
      commandId: 'create_cancel_recovery',
      idempotencyKey: 'create_cancel_recovery',
      start: true
    })
    let run = (await store.get('run_cancel_recovery'))!
    run = (await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'ready_cancel_recovery',
      idempotencyKey: 'ready_cancel_recovery',
      event: {
        type: 'node_status_changed',
        payload: { nodeId: 'research', from: 'pending', to: 'ready' }
      }
    })).state
    const attempt = GraphNodeAttemptV1Schema.parse({
      version: GRAPH_CONTRACT_VERSION,
      id: 'attempt_cancel_recovery',
      runId: run.id,
      nodeId: 'research',
      revision: run.currentRevision,
      attemptNumber: 1,
      iteration: 0,
      commandId: 'attempt_cancel_recovery',
      idempotencyKey: 'attempt_cancel_recovery',
      status: 'queued',
      assignment: testAssignmentSnapshot(),
      childThreadId: 'child_cancel_recovery',
      queuedAt: new Date().toISOString(),
      tokenUsage: 0,
      elapsedMs: 0
    })
    await store.append(run.id, {
      expectedSeq: run.lastEventSeq,
      graphRevision: run.currentRevision,
      commandId: 'persist_cancel_recovery',
      idempotencyKey: 'persist_cancel_recovery',
      event: { type: 'attempt_created', payload: { attempt } }
    })
    await expect(control.cancel(run.id, {
      commandId: 'cancel_recovery',
      idempotencyKey: 'cancel_recovery'
    })).rejects.toThrow(/simulated process exit/)
    expect(await store.get(run.id)).toMatchObject({
      status: 'pausing',
      pendingControlIntent: 'cancel'
    })

    const child = testCompletedChild('child_cancel_recovery', 'Late completed result.')
    const delegation = {
      reconcileOrphanedChildRuns: vi.fn(async () => 0),
      diagnostics: vi.fn(async () => ({
        enabled: true,
        active: 0,
        childRuns: [child],
        aggregates: []
      }))
    } as unknown as DelegationRuntime
    const signal = vi.fn(async () => undefined)
    const recovery = new GraphRecoveryService({
      store,
      config: () => config,
      writes: new FileGraphWriteCoordinator({
        rootDir: join(root, 'writes'),
        config: () => config,
        nextId
      }),
      delegation: () => delegation,
      supervision: () => ({ signal }),
      nextId
    })

    const first = await recovery.reconcile()
    const cancelled = (await store.get(run.id))!
    expect(first).toMatchObject({
      runsInspected: 1,
      cancelledRuns: 1,
      pausedRuns: 0,
      completedChildrenRecovered: 0,
      retriedNodes: 0
    })
    expect(cancelled).toMatchObject({ status: 'cancelled' })
    expect(cancelled.pendingControlIntent).toBeUndefined()
    expect(cancelled.nodes.research).toMatchObject({ status: 'cancelled' })
    expect(cancelled.nodes.research.attempts[0]?.status).toBe('cancelled')
    expect(cancelled.nodes.research.attempts[0]?.result).toBeUndefined()
    expect(cancelled.cleanup).toEqual(expect.arrayContaining([
      expect.objectContaining({
        resourceKind: 'worker',
        resourceId: 'child_cancel_recovery',
        state: 'orphaned'
      }),
      expect.objectContaining({
        resourceKind: 'journal',
        resourceId: run.id,
        state: 'completed'
      })
    ]))
    expect(signal).toHaveBeenCalledOnce()
    expect(signal).toHaveBeenCalledWith(expect.objectContaining({
      runId: run.id,
      reason: 'completion'
    }))
    await expect(control.resume(run.id, {
      commandId: 'resume_cancelled',
      idempotencyKey: 'resume_cancelled'
    })).rejects.toThrow(/cannot start GraphRun .* from cancelled/)

    const recoveredSeq = cancelled.lastEventSeq
    const eventCount = (await store.events(run.id)).length
    const second = await recovery.reconcile()
    expect(second).toMatchObject({ runsInspected: 0, cancelledRuns: 0 })
    expect((await store.get(run.id))?.lastEventSeq).toBe(recoveredSeq)
    expect(await store.events(run.id)).toHaveLength(eventCount)
    expect(signal).toHaveBeenCalledOnce()
  })

  it('recovers an interrupted pause as paused and clears its pending intent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kun-graph-recovery-pause-'))
    roots.push(root)
    const config = testGraphConfig()
    let id = 0
    const nextId = (prefix: string) => `${prefix}_${++id}`
    const store = new FileGraphRunStore({
      rootDir: join(root, 'graphs'),
      artifactStore: new FileArtifactStore(join(root, 'artifacts')),
      config: () => config,
      nextId
    })
    const control = new GraphControlService({
      store,
      config: () => config,
      pauseActive: async () => {
        throw new Error('simulated process exit after pause fence')
      },
      nextId
    })
    await control.create({
      runId: 'run_pause_recovery',
      threadId: 'thread_1',
      projectId: 'project_1',
      sourceTurnId: 'turn_1',
      plan: testGraphPlan(),
      commandId: 'create_pause_recovery',
      idempotencyKey: 'create_pause_recovery',
      start: true
    })
    await expect(control.pause('run_pause_recovery', {
      commandId: 'pause_recovery',
      idempotencyKey: 'pause_recovery'
    })).rejects.toThrow(/simulated process exit/)
    expect(await store.get('run_pause_recovery')).toMatchObject({
      status: 'pausing',
      pendingControlIntent: 'pause'
    })
    const recovery = new GraphRecoveryService({
      store,
      config: () => config,
      writes: new FileGraphWriteCoordinator({
        rootDir: join(root, 'writes'),
        config: () => config,
        nextId
      }),
      delegation: () => undefined,
      nextId
    })

    expect(await recovery.reconcile()).toMatchObject({
      pausedRuns: 1,
      cancelledRuns: 0
    })
    const paused = (await store.get('run_pause_recovery'))!
    expect(paused.status).toBe('paused')
    expect(paused.pendingControlIntent).toBeUndefined()
  })


})

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
}
