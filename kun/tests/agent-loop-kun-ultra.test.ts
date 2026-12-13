import { expect, it } from 'vitest'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { highestSupportedModelEffort } from '../src/loop/kun-ultra.js'
import type { ModelCapabilityMetadata } from '../src/contracts/capabilities-core.js'
import { kunUltraMode } from '../src/ports/model-client.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel } from './loop-transcript-harness.js'
import { CompatModelClient } from '../src/adapters/model/compat-model-client.js'

const capability: ModelCapabilityMetadata = {
  id: 'model', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'],
  supportsToolCalling: true, parallelTools: true,
  reasoning: { supportedEfforts: ['low', 'xhigh', 'high'], defaultEffort: 'low', requestProtocol: 'openai-responses' }
}
const reply = [
  { kind: 'assistant_text_delta', text: 'Checked.' },
  { kind: 'completed', stopReason: 'stop' }
] as const

it('uses the selected model, reviews real tool results and deactivates Ultra on the next ordinary turn', async () => {
  const model = new ScriptedCapturingModel([
    [{ kind: 'tool_call_complete', callId: 'check1', toolName: 'verify_changes', arguments: {} },
      { kind: 'completed', stopReason: 'tool_calls' }], reply, reply
  ])
  const h = makeHarness(model, {
    compactor: new ContextCompactor({ softThreshold: 32_000, hardThreshold: 64_000 }),
    modelCapabilities: () => capability,
    tools: [{ name: 'verify_changes', description: 'Check the fixture.', inputSchema: { type: 'object' }, policy: 'auto', toolKind: 'tool_call',
      execute: async () => ({ output: { status: 'skipped', checks: [] } }) }]
  })
  await bootstrapThread(h, { request: { prompt: 'Check the result', model: 'model', harnessId: 'kun', reasoningEffort: 'kun-ultra' } })
  expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
  expect(model.requests).toHaveLength(2)
  for (const request of model.requests) {
    expect(request).toMatchObject({ model: 'model', reasoningEffort: 'xhigh', parallelToolCalls: true })
    expect(request.tools.map((tool) => tool.name)).not.toContain('delegate_task')
    expect(JSON.stringify(request.prefix)).not.toContain('Kun Ultra')
  }
  const context = model.requests[1]!.history.filter((item) => item.kind === 'model_context').map((item) => item.text).join('\n')
  expect(context).toContain('Kun Ultra is active')
  expect(context).toContain('skipped checks')
  expect(context).not.toContain('use delegate_task')
  expect((await h.turns.getTurn(h.threadId, h.turnId))?.reasoningEffort).toBe('kun-ultra')

  const next = await h.turns.startTurn({ threadId: h.threadId, request: { prompt: 'Hello', model: 'model', reasoningEffort: 'low' } })
  expect(await h.loop.runTurn(h.threadId, next.turnId)).toBe('completed')
  const ordinary = model.requests.at(-1)!
  expect(ordinary.reasoningEffort).toBe('low')
  expect(ordinary[kunUltraMode]).toBeUndefined()
  expect(ordinary.parallelToolCalls).toBeUndefined()
  expect(ordinary.history.some((item) => item.turnId === next.turnId && item.kind === 'model_context' &&
    item.blocks.some((block) => block.kind === 'kun-ultra' && block.state === 'inactive'))).toBe(true)
})

it('leaves unknown, disabled, and automatic-only model reasoning at its provider default', () => {
  expect(highestSupportedModelEffort({})).toBeUndefined()
  expect(highestSupportedModelEffort({ ...capability, supportsReasoning: false })).toBeUndefined()
  expect(highestSupportedModelEffort({ ...capability, reasoning: { supportedEfforts: ['off', 'auto'], defaultEffort: 'auto', requestProtocol: 'anthropic-thinking' } })).toBeUndefined()
  expect(highestSupportedModelEffort({ ...capability, evidence: {} })).toBeUndefined()
})

it('sends the declared wire effort and parallel option on the provider request without changing model or adding a planning call', async () => {
  const bodies: Record<string, unknown>[] = []
  const model = new CompatModelClient({
    model: 'fixture', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture', endpointFormat: 'responses',
    nonStreaming: true, modelCapabilities: () => capability,
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ id: 'r1', status: 'completed', output: [{
        id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Four.' }]
      }], usage: { input_tokens: 10, output_tokens: 1 } })
    }
  })
  const h = makeHarness(model, { modelCapabilities: () => capability,
    compactor: new ContextCompactor({ softThreshold: 32_000, hardThreshold: 64_000 }) })
  await bootstrapThread(h, { request: { prompt: 'What is two plus two?', harnessId: 'kun', reasoningEffort: 'kun-ultra', model: 'fixture' } })
  expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({ model: 'fixture', reasoning: { effort: 'xhigh' }, parallel_tool_calls: true })
})
