import { afterEach, expect, it, vi } from 'vitest'
import { cleanupSchedulerHarnesses, schedulerHarness } from '../../tests/graph-scheduler-test-harness.js'
import type { TurnItem } from '../contracts/items.js'
import type { DelegationRuntime } from '../delegation/delegation-runtime.js'
import { makeUserItem } from '../domain/item.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { SteeringQueue } from '../loop/steering-queue.js'
import { callAllowed } from '../loop/turn-execution-policy.js'
import { executionConstraints } from '../shared/ultra-routing.js'
import { GraphControlService } from './graph-control-service.js'
import { GraphExecutionPolicy } from './graph-execution-policy.js'
import { testGraphConfig, testGraphPlan } from './graph-test-fixtures.test-support.js'

afterEach(cleanupSchedulerHarnesses)

async function fixture() {
  const threadId = 'thread_harness', turnId = 'turn_harness'
  const history: TurnItem[] = []
  const steering = new SteeringQueue()
  const thread = createThreadRecord({ id: threadId, title: 'Test', workspace: '/repo', model: 'test' })
  thread.turns.push(createTurnRecord({ id: turnId, threadId, status: 'running', orchestration: 'graph', prompt: '/swarm 对比前后端' }))
  const policy = new GraphExecutionPolicy({ threadStore: { get: async () => thread }, sessionStore: { loadItems: async () => history }, steering })
  const runChild = vi.fn()
  const harness = await schedulerHarness(testGraphPlan(), () => ({ enabled: () => true, runChild }) as unknown as DelegationRuntime,
    {}, { canDelegate: policy.canDelegate.bind(policy) })
  const control = new GraphControlService({ store: harness.store, config: () => testGraphConfig(), authorizeDispatch: policy.assertDispatch.bind(policy) })
  const run = await control.get('run_harness')
  return { ...harness, history, steering, policy, runChild, control, run, threadId, turnId }
}

it('keeps pending and restored opt-outs effective at both scheduler and durable control boundaries', async () => {
  const { scheduler, store, history, steering, runChild, control, run, threadId, turnId } = await fixture()
  const text = '不要再委派，也不要重试任何节点'
  steering.enqueue(turnId, { text })
  await scheduler.tick()
  expect(runChild).not.toHaveBeenCalled()
  const ready = await control.get(run.id)
  const nodeId = Object.values(ready.nodes).find(n => n.status === 'ready')!.node.id
  const failed = (await store.append(run.id, {
    expectedSeq: ready.lastEventSeq, graphRevision: ready.currentRevision, commandId: 'fail', idempotencyKey: 'fail',
    event: { type: 'node_status_changed', payload: { nodeId, from: 'ready', to: 'failed', reason: 'test' } }
  })).state
  steering.drain(turnId)
  history.push(makeUserItem({ threadId, turnId, id: 'steer', text }))
  const command = (id: string) => ({ commandId: id, idempotencyKey: id })
  await expect(control.retryNode(run.id, nodeId, command('retry'))).rejects.toThrow(/delegation disabled/)
  expect((await control.get(run.id)).lastEventSeq).toBe(failed.lastEventSeq)
  expect((await control.get(run.id)).nodes[nodeId]!.status).toBe('failed')
  expect((await control.pause(run.id, command('pause'))).status).toBe('paused')
  await expect(control.resume(run.id, command('resume'))).rejects.toThrow(/delegation disabled/)
  expect((await control.cancel(run.id, command('cancel'))).status).toBe('cancelled')
})

it('blocks retry independently of fresh work and resume', async () => {
  const { policy, control, run, history, threadId, turnId, steering } = await fixture()
  const text = '不要重试任何节点'
  steering.enqueue(turnId, { text })
  expect(await policy.canDelegate(run)).toBe(true)
  expect(await policy.canDelegate(run, 'retry')).toBe(false)
  steering.drain(turnId)
  history.push(makeUserItem({ threadId, turnId, id: 'ban', text }))
  const command = (id: string) => ({ commandId: id, idempotencyKey: id })
  await expect(control.retryNode(run.id, 'research', command('retry'))).rejects.toThrow(/retries disabled/)
  await control.pause(run.id, command('pause'))
  expect((await control.resume(run.id, command('resume'))).status).toBe('running')
})

it('replays delivered confirmation without lifting independent restrictions', async () => {
  const { policy, run, history, threadId, turnId, steering } = await fixture()
  const text = '我已确认，继续执行'
  history.push(makeUserItem({ threadId, turnId, id: 'hold', text: '先等我确认，不要重试，不要写代码' }),
    makeUserItem({ threadId, turnId, id: 'signal', text, messageSource: 'graph_runtime' }))
  steering.enqueue(turnId, { text })
  expect(await policy.canDelegate(run)).toBe(false)
  steering.drain(turnId)
  history.push(makeUserItem({ threadId, turnId, id: 'approval', text }))
  expect(await policy.canDelegate(run)).toBe(true)
  expect(await policy.canDelegate(run, 'retry')).toBe(false)
})

it('allows comparison while preventing verification in Lead, workers, and host recovery', async () => {
  const { policy, run, history, threadId, turnId } = await fixture()
  const text = '对比前后端逻辑，不要运行测试命令'
  history.push(makeUserItem({ threadId, turnId, id: 'steer', text }))
  const constraints = executionConstraints(text)
  expect(constraints).toMatchObject({ allowTests: false, allowShell: true, allowDelegation: true })
  expect(callAllowed(constraints, { name: 'bash' }, { command: 'git status' })).toBe(true)
  expect(callAllowed(constraints, { name: 'bash' }, { command: 'cd app && npm run test' })).toBe(false)
  expect(await policy.canDelegate(run)).toBe(true)
  const authority = await policy.workerAuthority(run, {
    workspaceRoot: '/repo', model: 'test', providerId: 'default', reasoningEffort: 'off', approvalPolicy: 'auto', sandboxMode: 'workspace-write',
    allowedTools: ['read', 'bash', 'verify_changes', 'edit'], blockedTools: ['other'], allowedSkills: [], blockedSkills: [],
    allowedMcpServers: [], blockedMcpServers: [], readScopes: ['.'], writeScopes: ['.'], networkAllowed: false
  })
  expect(authority.allowedTools).toEqual(['read', 'edit'])
  expect(authority.blockedTools).toEqual(expect.arrayContaining(['other', 'bash', 'verify_changes']))
  const verifier = vi.fn(async () => [])
  const guarded = policy.guardChecks(verifier)
  const result = await guarded({ run, node: run.nodes.research!, attempt: {} as never, checkNames: ['verification'] })
  expect(verifier).not.toHaveBeenCalled()
  expect(result).toMatchObject([{ name: 'verification', status: 'not_run' }])
})
