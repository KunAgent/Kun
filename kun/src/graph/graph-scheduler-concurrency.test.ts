import { afterEach, describe, expect, it } from 'vitest'
import type { DelegationRuntime } from '../delegation/delegation-runtime.js'
import { graphCreateBudgetDefaults } from '../adapters/tool/graph-create-run-tool.js'
import { compileGraphPlanIntentV2, GraphPlanIntentV2Schema } from './graph-intent-compiler.js'
import { testGraphConfig, testGraphPlan } from './graph-test-fixtures.test-support.js'
import {
  cleanupSchedulerHarnesses,
  rejectWhenAborted,
  schedulerHarness,
  waitFor
} from '../../tests/graph-scheduler-test-harness.js'

afterEach(cleanupSchedulerHarnesses)

describe('GraphScheduler same-run concurrency', () => {
  it('admits both Swarm siblings but not the dependent report, even with a free slot', async () => {
    const limits = { maxConcurrentNodes: 3, maxConcurrentNodesPerRun: 3 }
    const config = testGraphConfig({ scheduler: limits })
    const audit = (key: string, dependsOn: string[] = []) => ({
      key, title: key, kind: 'work', objective: `Deliver ${key}`, dependsOn, dataFrom: [],
      acceptanceCriteria: [`${key} has findings`], readScopes: ['src'], writeScopes: []
    })
    const plan = compileGraphPlanIntentV2({
      intent: GraphPlanIntentV2Schema.parse({ title: 'Swarm audit', tasks: [
        audit('frontend'), audit('api'), audit('report', ['frontend', 'api'])
      ] }),
      goal: '/swarm Audit frontend and API, then report', workspaceRoot: '/workspace',
      nowIso: new Date().toISOString(), config, budgetDefaults: graphCreateBudgetDefaults(config)
    })
    let calls = 0
    const delegation = {
      enabled: () => true,
      runChild: async (input: Parameters<DelegationRuntime['runChild']>[0]) => {
        const id = `child_swarm_${++calls}`
        await input.onQueued?.(id)
        await input.onRunning?.(id)
        return rejectWhenAborted(input.signal)
      }
    } as unknown as DelegationRuntime
    const { scheduler, control } = await schedulerHarness(plan, () => delegation, { scheduler: limits })
    scheduler.start()
    try {
      await waitFor(async () => calls >= 2 ? calls : null)
      expect(scheduler.diagnostics().active.map(a => a.nodeId).sort()).toEqual(['api', 'frontend'])
      expect(calls).toBe(2)
    } finally {
      await control.cancel('run_harness', { commandId: 'stop_swarm', idempotencyKey: 'stop_swarm' })
      await scheduler.stop()
    }
  }, 15_000)

  it('keeps two independent ready nodes active at the same time', async () => {
    const base = testGraphPlan()
    const auditA = {
      ...base.nodes[0]!,
      id: 'audit-a',
      title: 'Audit A',
      objective: 'Inspect independent concern A.'
    }
    const auditB = {
      ...base.nodes[0]!,
      id: 'audit-b',
      title: 'Audit B',
      objective: 'Inspect independent concern B.'
    }
    const plan = testGraphPlan({
      nodes: [auditA, auditB],
      edges: [],
      completionNodeIds: ['audit-a', 'audit-b'],
      budget: {
        ...base.budget,
        maxConcurrentNodes: 2
      },
      autoStart: true
    })
    let calls = 0
    const delegation = {
      enabled: () => true,
      runChild: async (input: {
        onQueued?: (id: string) => Promise<void> | void
        onRunning?: (id: string) => Promise<void> | void
        signal?: AbortSignal
      }) => {
        calls += 1
        const childId = `child_parallel_${calls}`
        await input.onQueued?.(childId)
        await input.onRunning?.(childId)
        return rejectWhenAborted(input.signal)
      }
    } as unknown as DelegationRuntime
    const harness = await schedulerHarness(plan, () => delegation, {
      scheduler: {
        maxConcurrentNodes: 4,
        maxConcurrentNodesPerRun: 4
      }
    })
    harness.scheduler.start()

    const active = await waitFor(async () => {
      const attempts = harness.scheduler.diagnostics().active
      return attempts.length === 2 ? attempts : null
    })
    expect(calls).toBe(2)
    expect(active.map((attempt) => attempt.nodeId).sort()).toEqual(['audit-a', 'audit-b'])

    const cancelled = await harness.control.cancel('run_harness', {
      commandId: 'cancel_parallel',
      idempotencyKey: 'cancel_parallel'
    })
    expect(cancelled.status).toBe('cancelled')
    await harness.scheduler.stop()
  }, 15_000)
})
