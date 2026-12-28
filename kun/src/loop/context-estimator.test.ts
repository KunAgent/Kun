import { describe, expect, it, vi } from 'vitest'
import type { TurnItem } from '../contracts/items.js'
import { ContextEstimator } from './context-estimator.js'
import { IMAGE_TOOL_RESULT_TOKEN_ESTIMATE } from './tool-result-image.js'

function toolResult(output: unknown): Extract<TurnItem, { kind: 'tool_result' }> {
  return {
    id: 'i', turnId: 't', threadId: 'th', role: 'tool', status: 'completed',
    createdAt: '2026-01-01T00:00:00.000Z', kind: 'tool_result',
    toolName: 'computer_use', callId: 'c', toolKind: 'command_execution', output, isError: false
  }
}

describe('ContextEstimator image awareness', () => {
  it('only rescores appended and edited text and does not trust nested output identity', () => {
    const estimator = new ContextEstimator()
    const scan = vi.spyOn(estimator, 'estimateText')
    const first = toolResult('a'.repeat(1000))
    const second = toolResult('张'.repeat(500))
    expect(estimator.estimateItems([first])).toBe(250)
    expect(estimator.estimateItems([first, second])).toBe(750)
    expect(estimator.estimateItems([first, second], 1, 2)).toBe(500)
    expect(scan).toHaveBeenCalledTimes(2)
    first.output = '新'.repeat(1000)
    expect(estimator.estimateItems([first, second])).toBe(1500)
    const nested = { log: 'a'.repeat(1000) }
    first.output = nested
    const before = estimator.estimateItem(first)
    nested.log = '张'.repeat(1000)
    expect(estimator.estimateItem(first)).toBeGreaterThan(before)
    expect(new ContextEstimator(2).estimateItem(toolResult('a'.repeat(1000)))).toBe(500)
  })

  it('keeps ASCII run rounding and Unicode boundaries for large strings', () => {
    const estimator = new ContextEstimator(3)
    const run = 'a'.repeat(256)
    expect(estimator.estimateText(run)).toBe(86)
    expect(estimator.estimateText(run + '张🙂' + run)).toBe(174)
    expect(estimator.estimateText(run + '\u0301' + run)).toBe(172)
  })

  it('charges a screenshot a flat vision cost, not its base64 length', () => {
    const estimator = new ContextEstimator()
    const hugeBase64 = 'A'.repeat(400_000) // ~100k tokens if counted as text
    const item = toolResult({
      kind: 'computer_screenshot',
      screen: { width: 1280, height: 800 },
      images: [{ mime_type: 'image/png', data_base64: hugeBase64, width: 1280, height: 800 }]
    })
    const tokens = estimator.estimateItem(item)
    // Must be dominated by the flat per-image estimate, NOT the 100k-token base64.
    expect(tokens).toBeLessThan(IMAGE_TOOL_RESULT_TOKEN_ESTIMATE + 2_000)
    expect(tokens).toBeGreaterThanOrEqual(IMAGE_TOOL_RESULT_TOKEN_ESTIMATE)
  })

  it('still counts ordinary (non-image) tool output by its text length', () => {
    const estimator = new ContextEstimator()
    const big = toolResult({ output: 'x'.repeat(40_000) })
    expect(estimator.estimateItem(big)).toBeGreaterThan(5_000)
  })
})
