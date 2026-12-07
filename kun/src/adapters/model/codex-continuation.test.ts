import { describe, expect, it } from 'vitest'
import { inspectCodexInput } from './codex-continuation.js'

const user = { role: 'user', content: 'draw' }
const reasoning = { type: 'reasoning', id: 'rs1', summary: [], encrypted_content: 'opaque' }
const call = { type: 'function_call', call_id: 'c1', name: 'draw', arguments: '{"x":1}', status: 'completed' }
const result = { type: 'function_call_output', call_id: 'c1', output: 'drawn' }
const body = {
  model: 'model', stream: true, store: false, instructions: 'same',
  prompt_cache_key: 'fixed', tools: [{ name: 'draw' }], input: [user]
}
const completed = (output: unknown[]) => ({ type: 'response.completed', response: { id: 'r1', status: 'completed', output } })

describe('Codex continuation against the actual model input', () => {
  const previous = inspectCodexInput(body, 'account')!.output.accept(completed([reasoning, { ...call, id: 'server' }]))!
  const next = { ...body, input: [user, reasoning, call, result] }

  it('reconstructs the full input including encrypted reasoning, tools and cache key', () => {
    const plan = inspectCodexInput(next, 'account', previous)!
    const delta = JSON.parse(plan.delta!)
    expect(delta).toEqual({ type: 'response.create', previous_response_id: 'r1', input: [result],
      store: false, instructions: 'same', model: 'model', tools: body.tools, prompt_cache_key: 'fixed' })
    expect([user, reasoning, call, ...delta.input]).toEqual(next.input)
    expect(JSON.stringify(previous)).not.toContain('opaque')
  })

  it.each([
    { input: [{ ...user, content: 'new summary' }, reasoning, call, result] },
    { input: [user, call, result] },
    { input: [user, { ...reasoning, encrypted_content: 'changed' }, call, result] },
    { input: [user, reasoning, { ...call, arguments: '{ "x": 1 }' }, result] },
    { input: [user, reasoning, call, { ...result, call_id: 'other' }] },
    { input: [...next.input, result] },
    { tools: [] }, { instructions: 'updated' }, { model: 'different' },
    { reasoning: { effort: 'high' } }, { service_tier: 'priority' }, { prompt_cache_key: 'changed' }
  ])('requires a full request on drift (%#)', change => {
    expect(inspectCodexInput({ ...next, ...change }, 'account', previous)?.delta).toBeUndefined()
  })

  it('separates credentials, requires a complete response and rejects unknown output semantics', () => {
    expect(inspectCodexInput(next, 'different', previous)?.delta).toBeUndefined()
    for (const output of [[], [{ ...call, namespace: 'new' }], [{ type: 'image_generation_call' }],
      [{ type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'text' }] }]]) {
      expect(inspectCodexInput(body, 'account')!.output.accept(completed(output))).toBeUndefined()
    }
    const tracker = inspectCodexInput(body, 'account')!.output
    tracker.accept({ type: 'response.output_item.done', output_index: 1, item: call })
    expect(tracker.accept(completed([call]))).toBeUndefined()
  })
})
