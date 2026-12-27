import { expect, it } from 'vitest'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { makeUserItem } from '../src/domain/item.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { ultraRestrictionForTurn } from '../src/loop/kun-ultra-workflow.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel } from './loop-transcript-harness.js'

it.each([
  '/swarm 分别检查隐私政策页和帮助页的排版',
  '/swarm 对比前端和后端逻辑，不要运行测试',
  '/swarm Compare the client and server without running tests',
  '按依赖分阶段执行：先重构接口，验收通过后再迁移客户端'
])('leaves planning and dispatch solely to Graph during an Ultra turn: %s', async prompt => {
  const model = new ScriptedCapturingModel([
    [{ kind: 'tool_call_complete', callId: 'plan', toolName: 'graph_define_plan', arguments: {} },
      { kind: 'completed', stopReason: 'tool_calls' }],
    [{ kind: 'assistant_text_delta', text: 'Result' }, { kind: 'completed', stopReason: 'stop' }]
  ])
  const events: string[] = []
  const h = makeHarness(model, {
    compactor: new ContextCompactor({ softThreshold: 32000, hardThreshold: 64000 }),
    tools: ['graph_define_plan', 'ultra_plan', 'delegate_task', 'worker_create_batch', 'fast_context'].map(name =>
      LocalToolHost.defineTool({ name, description: 'Fixture', policy: 'auto', sideEffect: 'read-only',
        inputSchema: { type: 'object' }, execute: async () => {
          events.push(name)
          return { output: { status: 'committed' } }
        } })),
    modelCapabilities: () => ({ id: 'model', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true })
  })
  await bootstrapThread(h, { request: { prompt, mode: 'agent', agentSurface: 'code', orchestration: 'graph',
    sandboxMode: 'danger-full-access', model: 'model', harnessId: 'kun', reasoningEffort: 'kun-ultra' } })
  await h.loop.runTurn(h.threadId, h.turnId)
  const names = model.requests[0]!.tools.map(t => t.name)
  expect(names).toContain('graph_define_plan')
  expect(names).toContain('fast_context')
  for (const request of model.requests) {
    expect(request.tools.map(t => t.name).filter(name => ['delegate_task', 'worker_create_batch', 'ultra_plan'].includes(name))).toEqual([])
    expect(JSON.stringify(request.history)).not.toContain('Keep this task in the parent')
  }
  expect(events).toEqual(['graph_define_plan'])
  const ultra = (await h.sessionStore.loadItems(h.threadId)).find(item => item.kind === 'user_message')?.ultra
  expect(ultra).toMatchObject({ phase: 'graph', reason: 'graph', planned: 0 })
  expect(ultra?.assessment).toBeUndefined()
})

it('does not interpret Graph supervision as user steering, even after restoring history', async () => {
  const h = makeHarness(new ScriptedCapturingModel([]))
  await bootstrapThread(h, { request: { prompt: '/swarm Compare client and server', orchestration: 'graph', reasoningEffort: 'kun-ultra' } })
  const turn = (await h.turns.getTurn(h.threadId, h.turnId))!
  const ids = { threadId: h.threadId, turnId: h.turnId }
  const signal = makeUserItem({ ...ids, id: 'signal', messageSource: 'graph_runtime',
    text: 'Suspend only after this supervision episode is handled and no live worker requires continued observation; the same Lead turn will resume on later durable signals.' })
  const history = [...await h.sessionStore.loadItems(h.threadId), signal]
  expect(ultraRestrictionForTurn(turn, history)).toBeUndefined()
  for (const [text, reason] of [['不要运行测试', undefined], ['不要再委派', 'opt_out'], ['涉及用户隐私数据', 'sensitive']] as const) {
    const user = makeUserItem({ ...ids, id: 'user', text })
    expect(ultraRestrictionForTurn(turn, [...history, user, signal])).toBe(reason)
  }
})
