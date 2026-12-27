import { expect, it } from 'vitest'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel } from './loop-transcript-harness.js'

const call = (callId: string, action: string, toolName = 'graph_control_run') => ({
  kind: 'tool_call_complete' as const, callId, toolName, arguments: { action }
})
const next = { kind: 'completed' as const, stopReason: 'tool_calls' as const }

it.each(['auto', 'kun-ultra'] as const)('enforces steering during and after a streamed %s Graph call, retaining safe operations', async reasoningEffort => {
  const executed: string[] = []
  let steer: () => Promise<void>
  const model = new ScriptedCapturingModel([
    [call('plan', 'plan', 'graph_define_plan'), next],
    async function *() {
      await steer()
      yield call('stale', 'retry_node')
      yield call('safe', 'inspect')
      yield next
    },
    [call('retry', 'retry_node'), call('resume', 'resume'), call('patch', 'add_node', 'graph_patch_run'),
      call('guide', 'guide', 'graph_supervise_node'), call('read', 'inspect', 'graph_supervise_node'), next],
    [call('pause', 'pause'), call('cancel', 'cancel'), next],
    [{ kind: 'assistant_text_delta', text: 'Stopped' }, { kind: 'completed', stopReason: 'stop' }]
  ])
  const h = makeHarness(model, {
    compactor: new ContextCompactor({ softThreshold: 32000, hardThreshold: 64000 }),
    tools: ['graph_define_plan', 'graph_control_run', 'graph_patch_run', 'graph_review_node', 'graph_supervise_node'].map(name =>
      LocalToolHost.defineTool({ name, description: name, policy: 'auto', inputSchema: { type: 'object' },
        execute: async args => {
          executed.push(`${name}:${args.action}`)
          return { output: { status: 'committed' } }
        } })),
    modelCapabilities: () => ({ id: 'model', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true })
  })
  steer = () => h.turns.steerTurn({ threadId: h.threadId, turnId: h.turnId, text: '不要再委派，也不要重试任何节点' })
  await bootstrapThread(h, { request: { prompt: '/swarm 检查前后端实现', mode: 'agent', orchestration: 'graph',
    model: 'model', harnessId: 'kun', sandboxMode: 'danger-full-access', reasoningEffort } })
  await h.loop.runTurn(h.threadId, h.turnId)
  expect(executed).toEqual(['graph_define_plan:plan', 'graph_control_run:inspect', 'graph_supervise_node:inspect',
    'graph_control_run:pause', 'graph_control_run:cancel'])
  const tools = model.requests[2]!.tools
  expect(tools.map(t => t.name)).not.toContain('graph_patch_run')
  expect(tools.map(t => t.name)).not.toContain('graph_review_node')
  expect(tools.find(t => t.name === 'graph_control_run')?.inputSchema).toMatchObject({
    properties: { action: { enum: ['inspect', 'pause', 'cancel'] } }
  })
})
