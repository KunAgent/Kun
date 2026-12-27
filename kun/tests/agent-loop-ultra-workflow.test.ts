import { expect, it } from 'vitest'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { subagentTaskRequiresReadOnly } from '../src/delegation/subagent-router.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel } from './loop-transcript-harness.js'

async function run(prompt: string, edits: number, statuses: string[], ultra = true, mode: 'agent' | 'plan' = 'agent', restricted = false, manager?: 'autopilot' | 'pending' | 'idle' | 'assigned',
    scenario?: 'failure' | 'forbidden' | 'expanded' | 'held' | 'refused' | 'lookup') {
  const events: string[] = []
  const prompts: string[] = []
  let active = 0, peak = 0
  const model = new ScriptedCapturingModel([
    ...(scenario === 'lookup' ? [[
      { kind: 'tool_call_complete', callId: 'lookup', toolName: 'worker_status', arguments: {} },
      { kind: 'completed', stopReason: 'tool_calls' }
    ] as const] : []),
    ...(scenario === 'forbidden' ? [[
      { kind: 'tool_call_complete', callId: 'ignored', toolName: 'delegate_task', arguments: { label: 'Forbidden' } },
      { kind: 'completed', stopReason: 'tool_calls' }
    ] as const] : []),
    ...(manager === 'assigned' ? [[
      { kind: 'tool_call_complete', callId: 'assign', toolName: 'worker_create', arguments: {} },
      { kind: 'completed', stopReason: 'tool_calls' }
    ] as const] : []),
    ...Array.from({ length: edits }, (_, index) => [
      { kind: 'tool_call_complete', callId: `call_kun_ultra_verify_fake_${index}`, toolName: 'edit', arguments: { path: 'parser.ts' } },
      { kind: 'completed', stopReason: 'tool_calls' }
    ] as const),
    [{ kind: 'assistant_text_delta', text: 'Result' }, { kind: 'completed', stopReason: 'stop' }]
  ])
  const base = { description: 'Fixture', policy: 'auto' as const, inputSchema: { type: 'object' } }
  const toolHost = new LocalToolHost({ registry: new CapabilityRegistry([
    { id: 'delegation', kind: 'delegation', available: true, enabled: true, tools: [LocalToolHost.defineTool({
      ...base, name: 'delegate_task', inputSchema: { type: 'object', properties: { profile: { type: 'string' } } },
      execute: async args => {
        events.push(String(args.label)); prompts.push(String(args.prompt))
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setTimeout(resolve, 15))
        active--
        if (scenario === 'failure' && args.label === 'Ultra · Source') {
          return { isError: true, output: { status: 'failed', error: 'unavailable source' } }
        }
        return { output: { summary: `Evidence from ${args.label}` } }
      }
    })] },
    { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: [
      ...(manager ? [LocalToolHost.defineTool({ ...base, name: 'worker_create', execute: async () => {
        events.push('worker')
        return { output: scenario === 'held' ? { ok: true, dispatched: false, dispatchIntentId: 'pending' }
          : scenario === 'refused' ? { ok: false, refusal: 'admission' } : { ok: true, dispatched: true } }
      } })] : []),
      ...(scenario === 'lookup' ? [LocalToolHost.defineTool({ ...base, name: 'worker_status',
        execute: async () => ({ output: { workers: [] } }) })] : []),
      LocalToolHost.defineTool({ ...base, name: 'edit', toolKind: 'file_change', execute: async () => {
        events.push('edit')
        return { output: { relative_path: 'parser.ts', ...(scenario === 'expanded' ? { diffPaths: ['parser.ts', 'lexer.ts'] } : {}) } }
      } }),
      LocalToolHost.defineTool({ ...base, name: 'verify_changes', toolKind: 'command_execution', execute: async args => {
        events.push(String(args.scope)); const status = statuses.shift() ?? 'passed'
        return { output: { status }, isError: status === 'failed' }
      } })
    ] }
  ]) })
  const h = makeHarness(model, { toolHost,
    adeManagerContext: async () => ({ content: 'Manager fixture', autopilot: manager === 'autopilot', hasPendingWork: manager === 'pending' }),
    compactor: new ContextCompactor({ softThreshold: 32000, hardThreshold: 64000 }),
    modelCapabilities: () => ({ id: 'model', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true }) })
  await bootstrapThread(h, { request: { prompt, mode, sandboxMode: restricted ? 'workspace-write' : 'danger-full-access', model: 'model', harnessId: 'kun', reasoningEffort: ultra ? 'kun-ultra' : 'high' } })
  expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
  expect(model.requests).toHaveLength(edits + 1 + Number(manager === 'assigned') + Number(scenario === 'forbidden' || scenario === 'lookup'))
  const stored = await h.sessionStore.loadItems(h.threadId)
  for (const item of stored) {
    if (item.kind !== 'tool_call') continue
    if (item.toolName === 'edit') expect(item.callId).not.toMatch(/^call_kun_ultra_/)
    if (item.toolName === 'verify_changes') expect(item.callId).toMatch(/^call_kun_ultra_verify_/)
    if (item.toolName === 'delegate_task' && item.callId !== 'ignored') expect(item.arguments.label).toMatch(/^Ultra · /)
  }
  if (scenario === 'forbidden') {
    expect(stored.find(item => item.kind === 'tool_result' && item.callId === 'ignored')).toMatchObject({ isError: true })
  }
  return { events, prompts, peak, requests: model.requests, ultra: stored.find(i => i.kind === 'user_message')?.ultra }
}

it('runs two concurrent read-only investigations, checks, reviews once and retests repairs', async () => {
  const result = await run('Refactor the parser across multiple modules', 2, ['failed', 'passed'])
  expect(result.events).toEqual(['Ultra · Explore', 'Ultra · Alternatives', 'edit', 'focused', 'Ultra · Review', 'edit', 'focused'])
  expect(result.peak).toBe(2)
  expect(result.prompts.every(subagentTaskRequiresReadOnly)).toBe(true)
  expect(result.prompts[2]).toContain('parser.ts')
  expect(JSON.stringify(result.requests[1]?.history)).toContain('Diagnose the failing check')
  expect(JSON.stringify(result.requests[1]?.history)).toContain('Evidence from Ultra · Review')
})
it.each(['autopilot', 'pending', 'idle'] as const)('respects the %s manager while keeping focused checks', async manager => {
  const result = await run('Refactor the parser across multiple modules', 1, ['passed'], true, 'agent', false, manager)
  const prompt = JSON.stringify(result.requests[0]?.history)
  expect(prompt).toContain('Manager fixture')
  expect(prompt).not.toContain('independent workstreams')
  expect(prompt.includes('Prefer `delegate_task`')).toBe(manager !== 'autopilot')
  expect(result.events).toEqual(manager === 'idle'
    ? ['Ultra · Explore', 'Ultra · Alternatives', 'edit', 'focused', 'Ultra · Review']
    : ['edit', 'focused'])
})

it('does not add a second reviewer after an explicit worker assignment in the same turn', async () => {
  const result = await run('Refactor the parser across multiple modules', 1, ['passed'], true, 'agent', false, 'assigned')
  expect(result.events).toEqual(['Ultra · Explore', 'Ultra · Alternatives', 'worker', 'edit', 'focused'])
})

it('bounds automatic checks even on repeated failed repairs', async () => {
  const result = await run('Fix the parser bug', 4, ['failed', 'failed', 'failed'])
  expect(result.events).toEqual(['edit', 'focused', 'edit', 'focused', 'edit', 'focused', 'edit'])
  expect(JSON.stringify(result.requests.at(-1)?.history)).toContain('budget is exhausted')
})
it('does not retry skipped checks', async () => {
  expect((await run('修复登录按钮', 2, ['skipped'])).events).toEqual(['edit', 'focused', 'edit'])
})
it('keeps direct questions, opt-outs, plan and ordinary turns unchanged', async () => {
  expect((await run('Hello', 0, [])).events).toEqual([])
  expect((await run('Fix the parser bug', 1, [], true, 'agent', true)).events).toEqual(['edit'])
  expect((await run('Refactor the parser without agents', 1, [])).events).toEqual(['edit'])
  expect((await run('Refactor the parser', 0, [], true, 'plan')).events).toEqual([])
  expect((await run('Refactor the parser', 1, [], false)).events).toEqual(['edit'])
})


it('uses the two source roles for a comparison, then audits the reports without an edit', async () => {
  const result = await run('对比两个仓库的源码实现，确认是多 Agent 还是仅单 Agent / 串行执行。本轮不直接改代码。', 0, [])
  expect(result.events).toEqual(['Ultra · Source', 'Ultra · Counterpart', 'Ultra · Review'])
  expect(result.prompts[2]).toContain('Evidence from Ultra · Source')
  expect(result.prompts[2]).toContain('Evidence from Ultra · Counterpart')
  expect(result.ultra).toMatchObject({ version: 2, phase: 'synthesize', reason: 'collecting', planned: 2 })
})

it('assigns an independent risk check to an architecture study but does not split a simple question', async () => {
  const result = await run('Design a distributed scheduler architecture', 0, [])
  expect(result.events).toEqual(['Ultra · Explore', 'Ultra · Alternatives', 'Ultra · Risk', 'Ultra · Review'])
  expect(result.ultra?.planned).toBe(3)
  expect((await run('What is a scheduler?', 0, [])).ultra).toMatchObject({ version: 2, phase: 'direct', reason: 'direct', planned: 0 })
  expect((await run('What is a scheduler?', 0, [], false)).ultra).toBeUndefined()
})

it('keeps useful evidence and discloses a failed investigation without a retry loop', async () => {
  const result = await run('Compare two repositories', 0, [], true, 'agent', false, undefined, 'failure')
  expect(result.events).toEqual(['Ultra · Source', 'Ultra · Counterpart'])
  expect(result.ultra?.reason).toBe('failed')
  const context = JSON.stringify(result.requests[0]?.history)
  expect(context).toContain('Evidence from Ultra · Counterpart')
  expect(context).toContain('failed or canceled')
})

it('enforces opt-out at both discovery and dispatch, including a provider call that ignores the catalog', async () => {
  const result = await run('对比两个仓库的源码。不要调用子代理。', 0, [], true, 'agent', false, 'idle', 'forbidden')
  expect(result.events).toEqual([])
  expect(result.ultra?.reason).toBe('opt_out')
  for (const request of result.requests) {
    expect(request.tools.some(t => ['worker_create', 'delegate_task'].includes(t.name))).toBe(false)
  }
})

it('starts a bounded test investigation when later evidence expands a focused fix', async () => {
  const result = await run('Fix the parser bug', 1, ['failed'], true, 'agent', false, undefined, 'expanded')
  expect(result.events).toEqual(['edit', 'focused', 'Ultra · Tests'])
  expect(result.prompts[0]).toContain('lexer.ts')
  expect(result.ultra).toMatchObject({ version: 2, phase: 'synthesize', reason: 'collecting', planned: 1 })
})

it('guides independent write scopes to available ADE workers without claiming a dispatch before one occurs', async () => {
  const prompt = '分别修改前后端多个模块，互不依赖'
  const ready = await run(prompt, 0, [], true, 'agent', false, 'idle')
  expect(ready.events).toEqual([])
  expect(ready.ultra?.phase).toBe('direct')
  expect(JSON.stringify(ready.requests[0]?.history)).toContain('disjoint write paths')
  const assigned = await run(prompt, 0, [], true, 'agent', false, 'assigned')
  expect(assigned.events).toEqual(['worker'])
  expect(assigned.ultra?.phase).toBe('worker')
})


it.each(['held', 'refused'] as const)('does not report a %s Worker proposal as dispatched or launch substitutes', async scenario => {
  const result = await run('分别修改前后端多个模块，互不依赖', 0, [], true, 'agent', false, 'assigned', scenario)
  expect(result.events).toEqual(['worker'])
  expect(result.ultra?.phase).not.toBe('worker')
  expect(result.ultra?.reason).toBe(scenario === 'held' ? 'manager' : 'failed')
})

it('preserves the isolated batch route after checking existing workers', async () => {
  const result = await run('分别修改前后端多个模块，互不依赖', 0, [], true, 'agent', false, 'idle', 'lookup')
  expect(result.events).toEqual([])
  expect(JSON.stringify(result.requests[1]?.history)).toContain('disjoint write paths')
})
