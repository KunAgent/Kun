import { describe, expect, it } from 'vitest'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { buildExecutionTaskLocalTools, EXECUTION_TASK_TOOL_NAMES } from '../src/adapters/tool/execution-task-tools.js'
import { LocalToolHost, type LocalTool } from '../src/adapters/tool/local-tool-host.js'
import { createKunToolBridgeHost } from '../src/harness/kun-tool-bridge-host.js'
import type { ModelRequest, ModelStreamChunk } from '../src/ports/model-client.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'

const names: string[] = [...EXECUTION_TASK_TOOL_NAMES].sort()
const taskNames = (tools: readonly { name: string }[]) =>
  tools.map(tool => tool.name).filter(name => names.includes(name)).sort()

function capture(extraTools: LocalTool[] = []) {
  const requests: ModelRequest[] = []
  const calls: { toolName: string; arguments: Record<string, unknown> }[] = []
  const h = makeHarness({
    provider: 'capture', model: 'fake',
    async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
      requests.push(request)
      const call = calls.shift()
      if (call) {
        yield { kind: 'tool_call_complete', callId: `call_${requests.length}`, ...call }
        yield { kind: 'completed', stopReason: 'tool_calls' }
      } else {
        yield { kind: 'assistant_text_delta', text: 'Done.' }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }
  })
  const registry = CapabilityRegistry.fromLocalTools([...extraTools, ...buildExecutionTaskLocalTools(h.threads.executionTasks)])
  h.toolHost.replaceRuntimeComponents({ registry })
  return { h, registry, requests, calls }
}

describe('execution task tools at the model boundary', () => {
  it('omits the schemas and task guidance for ordinary multi-step work', async () => {
    const { h, requests } = capture()
    await bootstrapThread(h, { request: { prompt: '分析按钮点击失效的原因，修好并测试。' } })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(requests).toHaveLength(1)
    expect(taskNames(requests[0].tools)).toEqual([])
    expect(JSON.stringify(requests[0])).not.toMatch(/thread[_-]todos|task_(?:create|update|get|list)|Track multi-step work/)
  })

  it('allows explicit creation, recovers open work, and stops advertising after completion', async () => {
    const { h, requests, calls } = capture()
    await bootstrapThread(h, { request: { prompt: '请列一份任务清单' } })
    calls.push({ toolName: 'task_create', arguments: { title: 'Check the cache', clientRequestId: 'first' } })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(taskNames(requests[0].tools)).toEqual(names)
    const service = h.threads.executionTasks
    const [task] = (await service.list(h.threadId)).tasks
    expect(task).toMatchObject({ title: 'Check the cache', status: 'pending' })
    const next = async () => {
      const { turnId } = await h.turns.startTurn({ threadId: h.threadId, request: { prompt: '继续' } })
      await h.loop.runTurn(h.threadId, turnId)
      return requests.at(-1)!
    }
    const resumed = await next()
    expect(taskNames(resumed.tools)).toEqual(names)
    const context = JSON.stringify(resumed.history.filter(item => item.kind === 'model_context'))
    expect(context).toContain('unfinished execution tasks')
    expect(context).not.toContain('Check the cache')
    await service.update(h.threadId, task.id, { expectedRevision: task.revision, status: 'cancelled', clientRequestId: 'stop' })
    expect(taskNames((await next()).tools)).toEqual([])
  })

  it('allows a new catalog in the same turn after actual delegation, without changing the next ordinary turn', async () => {
    const delegate = LocalToolHost.defineTool({ name: 'delegate_task', description: 'Test delegation',
      inputSchema: { type: 'object' }, policy: 'auto', execute: async () => ({ output: { childId: 'child_1' } }) })
    const { h, requests, calls } = capture([delegate])
    await bootstrapThread(h)
    calls.push({ toolName: 'delegate_task', arguments: {} }, { toolName: 'task_list', arguments: {} })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(requests.map(request => taskNames(request.tools))).toEqual([[], names, names])
    expect(await h.sessionStore.loadItems(h.threadId)).toContainEqual(expect.objectContaining({
      kind: 'tool_result', toolName: 'task_list', isError: false
    }))
    const { turnId } = await h.turns.startTurn({ threadId: h.threadId, request: { prompt: '解释这个函数。' } })
    await h.loop.runTurn(h.threadId, turnId)
    expect(taskNames(requests.at(-1)!.tools)).toEqual([])
  })

  it('applies the same rule to external tool discovery and dispatch', async () => {
    const { h, registry } = capture()
    await bootstrapThread(h)
    const bridge = createKunToolBridgeHost({ ...h, registry, defaultApprovalPolicy: 'never' })
    const { threadId, turnId } = h
    const options = { actingModelRoute: { model: 'fake' } }
    expect(taskNames(await bridge.listTools(threadId, turnId, options))).toEqual([])
    const call = { toolName: 'task_list', args: {}, callId: 'no_tasks', signal: new AbortController().signal }
    expect((await bridge.execute(threadId, turnId, call)).isError).toBe(true)
    await h.threads.executionTasks.create(threadId, { title: 'Verify integration', clientRequestId: 'verify' })
    expect(taskNames(await bridge.listTools(threadId, turnId, options))).toEqual(names)
    expect((await bridge.execute(threadId, turnId, { ...call, callId: 'active_tasks' })).isError).toBe(false)
  })
})
