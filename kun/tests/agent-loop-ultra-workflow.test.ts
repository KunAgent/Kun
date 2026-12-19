import { expect, it } from 'vitest'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { subagentTaskRequiresReadOnly } from '../src/delegation/subagent-router.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel } from './loop-transcript-harness.js'

async function run(prompt: string, edits: number, statuses: string[], ultra = true, mode: 'agent' | 'plan' = 'agent', restricted = false) {
  const events: string[] = []
  const prompts: string[] = []
  let active = 0, peak = 0
  const model = new ScriptedCapturingModel([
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
        return { output: { summary: `Evidence from ${args.label}` } }
      }
    })] },
    { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: [
      LocalToolHost.defineTool({ ...base, name: 'edit', toolKind: 'file_change', execute: async () => {
        events.push('edit'); return { output: { relative_path: 'parser.ts' } }
      } }),
      LocalToolHost.defineTool({ ...base, name: 'verify_changes', toolKind: 'command_execution', execute: async args => {
        events.push(String(args.scope)); const status = statuses.shift() ?? 'passed'
        return { output: { status }, isError: status === 'failed' }
      } })
    ] }
  ]) })
  const h = makeHarness(model, { toolHost, compactor: new ContextCompactor({ softThreshold: 32000, hardThreshold: 64000 }),
    modelCapabilities: () => ({ id: 'model', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true }) })
  await bootstrapThread(h, { request: { prompt, mode, sandboxMode: restricted ? 'workspace-write' : 'danger-full-access', model: 'model', harnessId: 'kun', reasoningEffort: ultra ? 'kun-ultra' : 'high' } })
  expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
  expect(model.requests).toHaveLength(edits + 1)
  const stored = await h.sessionStore.loadItems(h.threadId)
  for (const item of stored) {
    if (item.kind !== 'tool_call') continue
    if (item.toolName === 'edit') expect(item.callId).not.toMatch(/^call_kun_ultra_/)
    if (item.toolName === 'verify_changes') expect(item.callId).toMatch(/^call_kun_ultra_verify_/)
    if (item.toolName === 'delegate_task') expect(item.arguments.label).toMatch(/^Ultra · /)
  }
  return { events, prompts, peak, requests: model.requests }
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
