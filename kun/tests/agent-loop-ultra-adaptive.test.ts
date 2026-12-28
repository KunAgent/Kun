import { expect, it, vi } from 'vitest'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { buildDefaultLocalTools, LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { UltraRunStatus, type TurnItem } from '../src/contracts/items.js'
import { subagentTaskRequiresReadOnly } from '../src/delegation/subagent-router.js'
import { makeToolCallItem, makeToolResultItem, makeUserItem } from '../src/domain/item.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { RoundOutcomeCoordinator } from '../src/loop/round-outcome-coordinator.js'
import { parseUltraPlan, ultraLedger } from '../src/loop/ultra-planning.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel, type ModelScript } from './loop-transcript-harness.js'

const request = '我看我们 Kun 的 Ultra 好像没有调用 subagent 或者 worker，帮我看看怎么回事'
const task = (title: string, path: string) => ({ title, scope: [path], acceptance: `用文件和行号说明${title}的触发条件` })
const loop = task('检查调度', 'kun/src/loop')
const view = task('检查展示', 'src/renderer')
const plan = (...tasks: ReturnType<typeof task>[]) => ({
  intent: 'investigation', complexity: 'large', uncertainty: 'high', strategy: 'parallel_research', tasks
})
const call = (callId: string, args: Record<string, unknown>, toolName = 'ultra_plan') => [
  { kind: 'tool_call_complete', callId, toolName, arguments: args }, { kind: 'completed', stopReason: 'tool_calls' }
] as const
const stop = [{ kind: 'assistant_text_delta', text: 'Checked.' }, { kind: 'completed', stopReason: 'stop' }] as const

async function run(scripts: ModelScript[], prompt = request, effort: 'high' | 'kun-ultra' = 'kun-ultra', steer?: string) {
  const events: string[] = []
  const prompts: string[] = []
  const base = { description: 'Fixture', policy: 'auto' as const, inputSchema: { type: 'object' } }
  const model = new ScriptedCapturingModel([...scripts, stop])
  const planner = buildDefaultLocalTools().find(t => t.name === 'ultra_plan')!
  const toolHost = new LocalToolHost({ registry: new CapabilityRegistry([
    { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: [planner,
      LocalToolHost.defineTool({ ...base, name: 'ls', execute: async () => ({ output: 'src' }) })
    ] },
    { id: 'ade-manager', kind: 'delegation', enabled: true, available: true, tools: [
      LocalToolHost.defineTool({ ...base, name: 'worker_create_batch', execute: async () => {
        events.push('batch')
        return { output: { dispatched: 0, pending: 2, requested: 2, dispatchIntentId: 'intent' } }
      } })
    ] },
    { id: 'delegation', kind: 'delegation', enabled: true, available: true, tools: [
      LocalToolHost.defineTool({ ...base, name: 'fast_context', execute: async () => {
        events.push('search')
        return { output: { status: 'completed', summary: 'kun/src/loop, src/renderer' } }
      } }),
      LocalToolHost.defineTool({ ...base, name: 'delegate_task',
        inputSchema: { type: 'object', properties: { profile: { type: 'string' } } },
        execute: async args => {
          events.push(String(args.label))
          prompts.push(String(args.prompt))
          if (steer && prompts.length === 1) await h.turns.steerTurn({ threadId: h.threadId, turnId: h.turnId, text: steer })
          return { output: { status: 'completed', summary: `Evidence from ${args.label}`, evidence: ['source:1'] } }
        } })
    ] }
  ]) })
  const h = makeHarness(model, { toolHost,
    compactor: new ContextCompactor({ softThreshold: 32_000, hardThreshold: 64_000 }),
    modelCapabilities: () => ({ id: 'model', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true }) })
  await bootstrapThread(h, { request: { prompt, mode: 'agent', sandboxMode: 'danger-full-access', model: 'model', harnessId: 'kun', reasoningEffort: effort } })
  expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
  const stored = await h.sessionStore.loadItems(h.threadId)
  const ultra = stored.find(i => i.kind === 'user_message')?.ultra
  return { events, prompts, requests: model.requests, ultra, stored }
}

it('reassesses after retrieval, dispatches scoped checks and replays occupied path subtrees', async () => {
  const result = await run([
    call('lookup', {}, 'fast_context'), call('first', plan(loop, view)),
    call('more', plan(task('重复调度', './KUN\\src/loop/file.ts'), task('检查存储', 'kun/src/storage'))),
    call('again', plan(task('整个目录', 'kun/src')))
  ])
  expect(result.requests[0]!.tools.map(t => t.name)).toContain('ultra_plan')
  expect(result.events).toEqual(['search', loop.title, view.title, '检查存储'])
  expect(result.prompts.every(subagentTaskRequiresReadOnly)).toBe(true)
  expect(result.prompts[0]).toContain(loop.acceptance)
  expect(result.ultra).toMatchObject({ version: 2, phase: 'synthesize', planned: 3, batches: 2,
    assessment: { strategy: 'parallel_research' }, events: expect.arrayContaining(['turn_started', 'context_ready', 'plan_submitted', 'scope_expanded', 'investigation_completed']) })
  expect(result.ultra?.events?.at(-1)).toBe('before_completion')
  expect(result.ultra?.events?.length).toBeLessThanOrEqual(12)
  const restored: TurnItem[] = JSON.parse(JSON.stringify(result.stored))
  expect(ultraLedger(restored)).toMatchObject({ proposal: [], batches: 2, untracked: false })
  const split = restored.findIndex(i => i.kind === 'tool_call' && i.toolName === 'delegate_task')
  expect(ultraLedger(restored.slice(0, split + 1))).toMatchObject({ proposal: [], batches: 1 })
})

it('keeps small work direct without hiding or ignoring an explicit research plan', async () => {
  const result = await run([call('one', plan(loop))], 'Fix the parser bug')
  expect(result.requests[0]!.tools.map(t => t.name)).toContain('ultra_plan')
  expect(JSON.stringify(result.requests[0]!.history)).not.toContain('Reassess independent work')
  expect(result.events).toEqual([loop.title])
})

it.each([
  { name: 'one scope', search: false, proposal: plan(loop) },
  { name: 'medium complexity', search: false, proposal: { ...plan(loop, view), complexity: 'medium' } },
  { name: 'completed search', search: true, proposal: plan(loop, view) }
])('joins planned work without a speculative parent read: $name', async ({ search, proposal }) => {
  // Observe dispatch rather than racing the parent against a fast fixture child.
  const overlap = vi.spyOn(RoundOutcomeCoordinator.prototype, 'dispatchInvestigation')
  try {
    const scripts = [...(search ? [call('lookup', {}, 'fast_context')] : []), call('one', proposal)]
    const result = await run(scripts)
    expect(result.requests[0]!.tools.map(t => t.name)).toContain('ls')
    expect(JSON.stringify(result.requests[0]!.history)).toContain('Reassess independent work')
    expect(overlap).not.toHaveBeenCalled()
    expect(result.requests).toHaveLength(scripts.length + 1)
    for (const task of proposal.tasks) {
      expect(JSON.stringify(result.requests.at(-1)!.history)).toContain(`Evidence from ${task.title}`)
    }
    expect(result.ultra).toMatchObject({ phase: 'synthesize', planned: proposal.tasks.length })
  } finally { overlap.mockRestore() }
})

it('uses current scope evidence rather than repeatedly suggesting the same retrieval', async () => {
  const result = await run([call('lookup', {}, 'fast_context')])
  expect(result.events).toEqual(['search'])
  expect(JSON.stringify(result.requests[1]?.history)).toContain('Reuse the completed repository search')
  const steered = [...result.stored, makeUserItem({ threadId: 'thread', turnId: 'turn', id: 'new', text: '换个方向' })]
  expect(ultraLedger(steered)).toMatchObject({ contextReady: false, events: expect.arrayContaining(['context_ready']) })
})

it('ignores delayed or duplicate acknowledgements and fails closed if a restored reservation is missing its scope', () => {
  const base = { threadId: 'thread', turnId: 'turn', toolName: 'ultra_plan' }
  const submit = (id: string, task: typeof loop) => makeToolCallItem({ ...base, id, callId: id, arguments: plan(task) })
  const ack = (callId: string) => makeToolResultItem({ ...base, id: `result-${callId}`, callId,
    output: { status: 'proposed', strategy: 'parallel_research', tasks: 1 } })
  const history = [submit('a', loop), submit('b', view), ack('b'), ack('a')]
  expect(ultraLedger(history).proposal).toEqual([view])
  const reservation = makeToolCallItem({ ...base, id: 'child', toolName: 'delegate_task',
    callId: 'call_kun_ultra_scope_1', arguments: {}, ultraResearch: { batch: 1 } })
  expect(ultraLedger([...history, reservation, ack('b')])).toMatchObject({ proposal: [], untracked: true, batches: 1 })
})

it('tracks worker completion only for a real dispatch in this turn, not old or repeated roster entries', () => {
  const base = { threadId: 'thread', turnId: 'turn', toolName: 'worker_status' }
  const poll = (id: string, parentTurnId: string, state: string) => makeToolResultItem({ ...base, id, callId: id,
    output: { workers: [{ dispatches: [{ dispatchId: 'd1', parentTurnId, state }] }] } })
  const history = [poll('a', 'previous', 'completed'), poll('b', 'turn', 'accepted')]
  expect(ultraLedger(history).events).toEqual([])
  const failed = makeToolResultItem({ ...base, toolName: 'verify_changes', id: 'check', callId: 'check', output: { status: 'failed' } })
  expect(ultraLedger([...history, poll('c', 'turn', 'completed'), failed, poll('d', 'turn', 'completed')]).events)
    .toEqual(['worker_completed', 'verification_failed'])
})

it('can add a disjoint investigation after the user expands the same live turn', async () => {
  const result = await run([call('one', plan(loop)), call('two', plan(loop, view))], request, 'kun-ultra', '还有消息流里也看不到，查一下展示层')
  expect(result.events).toEqual([loop.title, view.title])
  expect(result.prompts[1]).toContain('查一下展示层')
  expect(result.ultra?.events).toContain('user_steered')
})

it('does not honor a stale plan or dispatch after a steering opt-out', async () => {
  const result = await run([call('one', plan(loop)), call('two', plan(view))], request, 'kun-ultra', '不要再调用 Agent')
  expect(result.events).toEqual([loop.title])
  expect(result.ultra?.reason).toBe('opt_out')
  expect(result.requests.at(-1)!.tools.map(t => t.name)).not.toContain('ultra_plan')
  const first = result.stored.findIndex(i => i.kind === 'tool_call' && i.toolName === 'delegate_task')
  const history = result.stored.slice(0, first)
  expect(ultraLedger(history).proposal).toEqual([loop])
  expect(ultraLedger([...history, makeUserItem({ threadId: 'thr_1', turnId: 'turn_1', id: 'edit', text: '换个方向' })]).proposal).toEqual([])
})

it('bounds new batches, even across distinct successive plans', async () => {
  const result = await run([1, 2, 3, 4].map(i => call(`plan${i}`, plan(task(`任务${i}`, `area${i}`)))))
  expect(result.events).toEqual(['任务1', '任务2', '任务3'])
  expect(result.ultra).toMatchObject({ reason: 'budget', planned: 3, batches: 3 })
})

it('never advertises the planner on ordinary turns and does not launch children on a greeting', async () => {
  const ordinary = await run([], 'Hello', 'high')
  expect(ordinary.requests[0]!.tools.map(t => t.name)).not.toContain('ultra_plan')
  expect(ordinary.ultra).toBeUndefined()
  expect((await run([call('one', plan(loop, view))], '你好')).events).toEqual([])
})

it.each(['../src', 'C:\\src', '/etc', 'a/../b', 'a/**', 'src/\u0001', '.env', 'src/．．/lib'])('rejects unsafe scope %s', path => {
  expect(parseUltraPlan(plan(task('检查', path)))).toBeUndefined()
})

it('validates task conflicts, bounds, uncertainty and old stored statuses', () => {
  for (const proposal of [plan(loop, task('子目录', 'Kun/src/loop/sub')), plan(loop, view, loop, view),
    { ...plan(loop), risk: 'high' }, { ...plan(loop), confidence: 0.3 }, { ...plan(loop), strategy: 'direct' },
    { ...plan(loop), permission: 'allow' }, plan({ ...loop, acceptance: '' })]) expect(parseUltraPlan(proposal)).toBeUndefined()
  expect(UltraRunStatus.parse({ phase: 'direct', reason: 'focused', planned: 0 })).toEqual({ phase: 'direct', reason: 'focused', planned: 0 })
})

const implementation = {
  ...plan(task('修复事件归属', 'kun/src/loop'), task('修复界面订阅', 'src/renderer')),
  strategy: 'parallel_implementation', intent: 'implementation', uncertainty: 'low', risk: 'low', confidence: 0.95
}
it('proposes one durable isolated batch through the host tool channel without claiming a pending start', async () => {
  const result = await run([call('one', implementation), call('repeat', implementation)], '分别修改前后端多个模块，互不依赖')
  expect(result.events).toEqual(['batch'])
  const batch = result.stored.find(i => i.kind === 'tool_call' && i.toolName === 'worker_create_batch')
  expect(batch).toMatchObject({ callId: expect.stringMatching(/^call_kun_ultra_workers_/), arguments: {
    items: implementation.tasks.map(t => expect.objectContaining({ label: t.title, taskKind: 'implement',
      task: expect.stringContaining(t.acceptance), workspace: expect.objectContaining({ isolation: 'worktree' }),
      context: expect.objectContaining({ files: t.scope, constraints: expect.arrayContaining(['Ultra: isolated implementation']) }) }))
  } })
  expect(result.ultra).toMatchObject({ phase: 'direct', reason: 'manager', planned: 0 })
  expect(JSON.stringify(result.requests[0]?.history)).toContain('parallel_implementation')
})

it.each(['如何分别修改前后端多个模块？', '先修改前端再修改后端', '只读调查前后端', 'Explain how to fix two independent modules'])('does not grant writes on a model assertion: %s', async prompt => {
  const result = await run([call('one', implementation)], prompt)
  expect(result.events).not.toContain('batch')
})

it('requires independent, low-risk implementation scopes', () => {
  for (const patch of [{ tasks: [] }, { tasks: [loop, task('子任务', 'KUN/src/loop/lib')] },
    { tasks: [loop, task('配置', '.git/config')] }, { uncertainty: 'high' }, { risk: 'medium' },
    { confidence: undefined }, { intent: 'review' }]) expect(parseUltraPlan({ ...implementation, ...patch })).toBeUndefined()
})

it('requires one strategy decision, allowing the manager to choose direct work without another forced call', async () => {
  const result = await run([call('choice', { ...implementation, strategy: 'direct', tasks: [] })], '分别修复前后端的两个问题，可以吗？')
  expect(result.requests[0]?.requiredToolName).toBe('ultra_plan')
  expect(result.requests[0]?.tools.map(t => t.name)).toEqual(['ultra_plan'])
  expect(result.requests[1]?.requiredToolName).toBeUndefined()
  expect(result.events).toEqual([])
})

it.each([1, 3, 6])('keeps all %i write scopes for manager admission without raising the investigation limit', async size => {
  const tasks = Array.from({ length: size }, (_, i) => task(`修改组件${i}`, `src/component${i}`))
  const result = await run([call('choice', { ...implementation, tasks })], '那去实现好phase4')
  expect(result.events).toEqual(['batch'])
  if (size > 3) expect(parseUltraPlan(plan(...tasks))).toBeUndefined()
})
