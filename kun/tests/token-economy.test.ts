import { describe, expect, it } from 'vitest'
import {
  TOKEN_ECONOMY_INSTRUCTION,
  applyTokenEconomyToRequest,
  compressProse,
  normalizeTokenEconomyConfig
} from '../src/loop/token-economy.js'
import { makeToolCallItem, makeToolResultItem } from '../src/domain/item.js'
import type { ModelRequest } from '../src/ports/model-client.js'

function request(): ModelRequest {
  return {
    threadId: 'thr_1',
    turnId: 'turn_1',
    model: 'fake',
    systemPrompt: 'system',
    prefix: [],
    history: [],
    tools: [],
    abortSignal: new AbortController().signal
  }
}

describe('token economy', () => {
  it('does not replay a cached projection after nested edits or status updates', () => {
    const base = request()
    const output = { output: 'old log' }
    const result = makeToolResultItem({ id: 'r', threadId: base.threadId, turnId: base.turnId,
      callId: 'c', toolName: 'bash', output })
    if (result.kind !== 'tool_result') throw new Error('expected a tool result')
    base.history = [result]
    const project = () => applyTokenEconomyToRequest(base, { enabled: true }).history[0]
    expect(project()).toMatchObject({ output: { output: 'old log' } })
    output.output = 'updated log'
    result.isError = true
    expect(project()).toMatchObject({ isError: true, output: { output: 'updated log' } })
    result.output = ' plain text '
    expect(project()).toMatchObject({ output: 'plain text' })
    result.isError = false
    expect(project()).toMatchObject({ isError: false, output: 'plain text' })
  })

  it('retains failures, stack frames and footer after noisy multibyte warnings', () => {
    const lines = Array.from({ length: 480 }, (_, i) => `warning ${i}: ${'日志'.repeat(160)}`)
    lines.splice(360, 3, '编译失败 TS1001', 'at /src/problem.ts:19:2', 'expected an identifier')
    lines.push('exit code 1')
    const item = makeToolResultItem({ id: 'i', threadId: 'thr_1', turnId: 'turn_1', callId: 'c',
      toolName: 'bash', output: { output: lines.join('\n'), full_output_path: '/tmp/log' } })
    const sent = applyTokenEconomyToRequest({ ...request(), history: [item] }, { enabled: true })
    const result = sent.history[0]
    if (result.kind !== 'tool_result') throw new Error('missing result')
    const log = (result.output as { output: string }).output
    expect(log).toContain('编译失败 TS1001\nat /src/problem.ts:19:2\nexpected an identifier')
    expect(log).toContain('exit code 1\n[token economy:')
    expect(log).toContain('full_output_path retained')
    expect(Buffer.byteLength(log.split('\n[token economy:')[0])).toBeLessThanOrEqual(24 * 1024)
    expect(item).toMatchObject({ output: { output: lines.join('\n'), full_output_path: '/tmp/log' } })
  })

  it('compresses prose while preserving protected technical segments', () => {
    const input = 'Sure, I can really explain `useMemo` for https://example.com/docs and ./src/App.tsx.'
    const output = compressProse(input)

    expect(output).not.toContain('Sure')
    expect(output).not.toContain('really')
    expect(output).toContain('`useMemo`')
    expect(output).toContain('https://example.com/docs')
    expect(output).toContain('./src/App.tsx')
  })

  it('compresses tool descriptions and tool results across turns without mutating history', () => {
    const longOutput = Array.from({ length: 500 }, (_, index) =>
      index === 240 ? 'ERROR failed to compile auth middleware' : `noise line ${index}`
    ).join('\n')
    const previousToolResult = makeToolResultItem({
      id: 'item_previous_result',
      threadId: 'thr_1',
      turnId: 'turn_previous',
      callId: 'call_previous_bash',
      toolName: 'bash',
      output: {
        command: 'npm test',
        output: longOutput,
        full_output_path: '/tmp/previous-full.log'
      }
    })
    const currentToolResult = makeToolResultItem({
      id: 'item_current_result',
      threadId: 'thr_1',
      turnId: 'turn_1',
      callId: 'call_bash',
      toolName: 'bash',
      output: {
        command: 'npm test',
        output: longOutput,
        full_output_path: '/tmp/full.log'
      }
    })
    const original = request()
    original.tools = [
      {
        name: 'read',
        description: 'Please read a file from the workspace and return the complete content.',
        inputSchema: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'The path to the file that should be read.'
            }
          }
        }
      }
    ]
    original.history = [
      makeToolCallItem({
        id: 'item_previous_call',
        threadId: 'thr_1',
        turnId: 'turn_previous',
        callId: 'call_previous_bash',
        toolName: 'bash',
        arguments: { command: 'npm test' }
      }),
      previousToolResult,
      makeToolCallItem({
        id: 'item_current_call',
        threadId: 'thr_1',
        turnId: 'turn_1',
        callId: 'call_bash',
        toolName: 'bash',
        arguments: { command: 'npm test' }
      }),
      currentToolResult
    ]

    const compacted = applyTokenEconomyToRequest(original, { enabled: true })
    const previousResult = compacted.history.find((item) =>
      item.kind === 'tool_result' && item.callId === 'call_previous_bash')
    const currentResult = compacted.history.find((item) =>
      item.kind === 'tool_result' && item.callId === 'call_bash')
    expect(compacted.contextInstructions).toBeUndefined()
    expect(compacted.tools[0]?.description).not.toContain('Please')
    expect(JSON.stringify(compacted.tools[0]?.inputSchema)).not.toContain('The path')
    for (const result of [previousResult, currentResult]) {
      const output = result?.kind === 'tool_result' ? JSON.stringify(result.output) : ''
      expect(output.length).toBeLessThan(longOutput.length)
      expect(output).toContain('ERROR failed to compile auth middleware')
      expect(output).toContain('noise line 499')
    }
    expect(original.history[1]).toMatchObject({ output: { output: longOutput } })
    expect(original.history[3]).toMatchObject({ output: { output: longOutput } })
  })

  it('returns the original request when disabled', () => {
    const original = request()
    expect(applyTokenEconomyToRequest(original, { enabled: false })).toBe(original)
  })

  it('preserves request context instructions when enabled', () => {
    const original = request()
    original.contextInstructions = ['persisted request-local control']

    const compacted = applyTokenEconomyToRequest(original, { enabled: true })

    expect(compacted.contextInstructions).toEqual(['persisted request-local control'])
    expect(compacted.contextInstructions?.join('\n')).not.toContain(TOKEN_ECONOMY_INSTRUCTION)
  })

  it('keeps request history hygiene limits with the token economy config', () => {
    const normalized = normalizeTokenEconomyConfig({
      historyHygiene: {
        maxToolResultLines: 120,
        maxArrayItems: 20
      }
    })

    expect(normalized.historyHygiene.maxToolResultLines).toBe(120)
    expect(normalized.historyHygiene.maxArrayItems).toBe(20)
  })
})
