import { describe, expect, it } from 'vitest'
import type { TurnItem } from '../contracts/items.js'
import { applyRequestHistoryHygiene } from './request-history-hygiene.js'

function toolResult(id: string, output: unknown, isError = false): TurnItem {
  return {
    id: `item_${id}`,
    turnId: 'turn_1',
    threadId: 'thread_1',
    role: 'tool',
    status: 'completed',
    createdAt: '2026-01-01T00:00:00.000Z',
    kind: 'tool_result',
    toolName: 'read',
    callId: id,
    toolKind: 'tool_call',
    output,
    isError
  } as TurnItem
}

function toolCall(id: string, argument: string): TurnItem {
  return {
    id: `call_${id}`,
    turnId: 'turn_1',
    threadId: 'thread_1',
    role: 'assistant',
    status: 'completed',
    createdAt: '2026-01-01T00:00:00.000Z',
    kind: 'tool_call',
    toolName: 'design_component',
    callId: id,
    toolKind: 'file_change',
    arguments: { html: argument }
  } as TurnItem
}

describe('applyRequestHistoryHygiene cumulative tool-result budget', () => {
  it.each([false, true])('honors zero protected results (multiple turns: %s)', multiple => {
    const items = Array.from({ length: 5 }, (_, i) => ({ ...toolResult(String(i), '汉'.repeat(80)),
      turnId: multiple ? `turn_${i}` : 'turn_1' }))
    const result = applyRequestHistoryHygiene(items, { keepRecentToolResults: 0, maxCumulativeToolResultTokens: 100 })
    expect(JSON.stringify(result[0])).toContain('cache hygiene: older')
    expect(result.at(-1)).toEqual(items.at(-1))
    expect(items[0]).toMatchObject({ output: '汉'.repeat(80) })
  })

  it('keeps the error and final status past an oversized line', () => {
    const text = '汉'.repeat(900) + '\nerror TS1001\nexit 1'
    const [result] = applyRequestHistoryHygiene([toolResult('log', text)], {
      maxToolResultBytes: 512, maxToolResultTokens: 128
    })
    if (result.kind !== 'tool_result') throw new Error('missing result')
    expect(result.output).toContain('error TS1001\nexit 1')
    expect(Buffer.byteLength(String(result.output))).toBeLessThanOrEqual(512)
  })

  it('preserves the current source page atomically', () => {
    const source = toolResult('read', {
      content: 'x'.repeat(10_000),
      start_line: 1,
      end_line: 2,
      total_lines: 2
    }) as Extract<TurnItem, { kind: 'tool_result' }>
    source.toolName = 'read'
    const out = applyRequestHistoryHygiene([source], { maxToolResultBytes: 512, maxToolResultTokens: 128 })
    expect(out[0]).toEqual(source)
  })

  it('does not treat unstructured read output as an atomic source page', () => {
    const source = toolResult('read', { content: '汉'.repeat(9_000) })
    const out = applyRequestHistoryHygiene([source], {
      maxToolResultBytes: 32 * 1024,
      maxToolResultTokens: 4_000
    })
    expect(out[0]).not.toBe(source)
    expect(out[0]?.kind === 'tool_result'
      ? String((out[0].output as { content?: string }).content)
      : '').toContain('cache hygiene')
  })
  it('collapses older tool results once the cumulative budget is exhausted', () => {
    // Each result is ~250 ASCII tokens (1000 chars / 4). With a 600-token
    // budget and keepRecent=1, only the most recent couple should survive
    // verbatim; older ones become a one-line digest.
    const big = 'x'.repeat(1000)
    const items = [
      toolResult('a', big),
      toolResult('b', big),
      toolResult('c', big),
      toolResult('d', big)
    ]
    const out = applyRequestHistoryHygiene(items, {
      maxCumulativeToolResultTokens: 600,
      keepRecentToolResults: 1,
      // Keep per-result limits high so only the cumulative pass acts here.
      maxToolResultTokens: 100_000,
      maxToolResultBytes: 10_000_000,
      maxToolResultLines: 100_000
    })
    const outputs = out.map((item) => (item.kind === 'tool_result' ? String(item.output) : ''))
    // Newest (d) is always kept verbatim.
    expect(outputs[3]).toBe(big)
    // Oldest (a) must be collapsed to a digest marker.
    expect(outputs[0]).toContain('cache hygiene')
    expect(outputs[0]).not.toBe(big)
  })

  it('keeps the projection append-only when a new tool result is appended (issue #1154)', () => {
    // Each result is ~250 tokens; H=600. Totals: 750 -> 1000, both within
    // the same checkpoint interval (boundary 600), so the [a,b,c]
    // projection must not change when d is appended.
    const big = 'x'.repeat(1000)
    const options = {
      maxCumulativeToolResultTokens: 600,
      keepRecentToolResults: 1,
      maxToolResultTokens: 100_000,
      maxToolResultBytes: 10_000_000,
      maxToolResultLines: 100_000
    }
    const before = applyRequestHistoryHygiene([toolResult('a', big), toolResult('b', big), toolResult('c', big)], options)
    const after = applyRequestHistoryHygiene(
      [toolResult('a', big), toolResult('b', big), toolResult('c', big), toolResult('d', big)],
      options
    )
    expect(after.slice(0, before.length)).toEqual(before)
  })

  it('advances the checkpoint in one batch and then stays append-only again', () => {
    // Each result ~250 tokens, H=600. [a,b,c,d] totals 1000 (boundary 600);
    // appending e totals 1250, crossing the 1200 boundary — that append may
    // rewrite the prefix once (intentional cache reset). The following
    // append (f, total 1500, boundary still 1200) must be append-only again.
    const big = 'x'.repeat(1000)
    const options = {
      maxCumulativeToolResultTokens: 600,
      keepRecentToolResults: 1,
      maxToolResultTokens: 100_000,
      maxToolResultBytes: 10_000_000,
      maxToolResultLines: 100_000
    }
    const afterE = applyRequestHistoryHygiene(
      [toolResult('a', big), toolResult('b', big), toolResult('c', big), toolResult('d', big), toolResult('e', big)],
      options
    )
    const afterF = applyRequestHistoryHygiene(
      [toolResult('a', big), toolResult('b', big), toolResult('c', big), toolResult('d', big), toolResult('e', big), toolResult('f', big)],
      options
    )
    expect(afterF.slice(0, afterE.length)).toEqual(afterE)
    // The crossing collapsed a batch: with boundary 1200, prefix sums
    // a=250, b=500, c=750, d=1000 are all <= 1200, so a-d are digests and
    // only the always-kept newest items remain full.
    const digestCount = afterE.filter((item) => item.kind === 'tool_result' && typeof item.output === 'string' && item.output.includes('cache hygiene')).length
    expect(digestCount).toBe(4)
  })

  it('keeps the projection append-only across a long replay with 40+ results', () => {
    // 42 x ~250-token results, H=600: totals run 250..10500, crossing
    // boundaries at 600, 1200, ..., 10200 (17 advances). Between advances
    // the per-item projection must not change.
    const big = 'x'.repeat(1000)
    const options = {
      maxCumulativeToolResultTokens: 600,
      keepRecentToolResults: 1,
      maxToolResultTokens: 100_000,
      maxToolResultBytes: 10_000_000,
      maxToolResultLines: 100_000
    }
    let changes = 0
    let prev: TurnItem[] = []
    for (let count = 1; count <= 42; count += 1) {
      const items = Array.from({ length: count }, (_, i) => toolResult(`r${i}`, big))
      const out = applyRequestHistoryHygiene(items, options)
      if (prev.length > 0 && JSON.stringify(out.slice(0, prev.length)) !== JSON.stringify(prev)) changes += 1
      prev = out
    }
    // Totals 250..10500 cross boundaries at 600, 1200, ..., 10200 — 17
    // crossings, far below the 41 appends.
    expect(changes).toBeLessThanOrEqual(17)
    // Bounded context: the kept-full token estimate never exceeds one
    // stride beyond the budget plus one crossing item.
    const finalOut = prev
    const fullCosts = finalOut
      .filter((item) => item.kind === 'tool_result' && item.output === big)
      .length * 250
    expect(fullCosts).toBeLessThanOrEqual(600 + 250)
  })

  it('is deterministic across repeated invocations', () => {
    const big = 'x'.repeat(1000)
    const items = [toolResult('a', big), toolResult('b', big), toolResult('c', big), toolResult('d', big), toolResult('e', big)]
    const options = {
      maxCumulativeToolResultTokens: 600,
      keepRecentToolResults: 1,
      maxToolResultTokens: 100_000,
      maxToolResultBytes: 10_000_000,
      maxToolResultLines: 100_000
    }
    const first = applyRequestHistoryHygiene(items, options)
    const second = applyRequestHistoryHygiene(items, options)
    expect(second).toEqual(first)
    expect(first.some((item) => item.kind === 'tool_result' && typeof item.output === 'string' && item.output.includes('cache hygiene'))).toBe(true)
  })

  it('keeps everything when under budget', () => {
    const small = 'hello world'
    const items = [toolResult('a', small), toolResult('b', small)]
    const out = applyRequestHistoryHygiene(items, {
      maxCumulativeToolResultTokens: 100_000,
      keepRecentToolResults: 4
    })
    expect(out).toBe(items)
  })

  it('does nothing when no cumulative cap is configured', () => {
    const big = 'y'.repeat(5000)
    const items = [toolResult('a', big), toolResult('b', big)]
    const out = applyRequestHistoryHygiene(items, {
      maxCumulativeToolResultTokens: 0,
      maxToolResultTokens: 100_000,
      maxToolResultBytes: 10_000_000,
      maxToolResultLines: 100_000
    })
    expect(out).toBe(items)
  })

  it('preserves large arguments for failed tool calls so the next model step can repair them', () => {
    const html = `<!doctype html>${'x'.repeat(12_000)}`
    const items = [
      toolCall('failed', html),
      toolResult('failed', 'component prototype is invalid', true)
    ]

    const out = applyRequestHistoryHygiene(items, {
      maxToolArgumentStringBytes: 512,
      maxToolArgumentStringTokens: 128
    })

    expect(out[0]?.kind === 'tool_call' ? out[0].arguments.html : '').toBe(html)
  })

  it('compacts failed shell transcripts when the error result carries repair evidence', () => {
    const items = [
      {
        ...toolCall('failed-shell', 'ignored'),
        toolName: 'bash',
        arguments: { command: 'npm test', transcript: 'x'.repeat(12_000) }
      } as TurnItem,
      {
        ...toolResult('failed-shell', 'ERROR test failed', true),
        toolName: 'bash'
      } as TurnItem
    ]
    const out = applyRequestHistoryHygiene(items)
    expect(out[0]?.kind === 'tool_call' ? out[0].arguments.transcript : '')
      .toContain('cache hygiene')
  })

  it('still compacts large arguments after a successful tool result', () => {
    const html = `<!doctype html>${'x'.repeat(12_000)}`
    const items = [
      toolCall('completed', html),
      toolResult('completed', 'published')
    ]

    const out = applyRequestHistoryHygiene(items, {
      maxToolArgumentStringBytes: 512,
      maxToolArgumentStringTokens: 128
    })

    expect(out[0]?.kind === 'tool_call' ? out[0].arguments.html : '')
      .toContain('cache hygiene: omitted completed design_component.html argument')
  })

  it('keeps prior-turn compacted outputs and cumulative digests byte-identical when currentTurnId advances', () => {
    const big = 'line content '.repeat(120)
    const turn1Items: TurnItem[] = [
      { ...toolResult('t1_a', big), turnId: 'turn_1' },
      { ...toolResult('t1_b', big), turnId: 'turn_1' },
      { ...toolResult('t1_c', big), turnId: 'turn_1' },
      { ...toolResult('t1_d', big), turnId: 'turn_1' }
    ]
    const options = {
      maxToolResultBytes: 512,
      maxToolResultTokens: 128,
      maxCumulativeToolResultTokens: 200,
      keepRecentToolResults: 1
    }
    const atTurn1 = applyRequestHistoryHygiene(turn1Items, options, { currentTurnId: 'turn_1' })
    const turn2Items: TurnItem[] = [
      ...turn1Items,
      { ...toolResult('t2_a', 'small next turn output'), turnId: 'turn_2' }
    ]
    const atTurn2 = applyRequestHistoryHygiene(turn2Items, options, { currentTurnId: 'turn_2' })

    expect(atTurn2.slice(0, turn1Items.length)).toEqual(atTurn1)
  })
})
