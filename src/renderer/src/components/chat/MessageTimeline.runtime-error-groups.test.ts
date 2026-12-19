import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import { deriveTurnSections, type TurnRuntimeErrorBlock } from './derive-turn-sections'
import { ConversationTurn } from './MessageTimeline'

function failure(id: string, overrides: Partial<TurnRuntimeErrorBlock> = {}): TurnRuntimeErrorBlock {
  return {
    kind: 'system', runtimeError: true, id, turnId: 'turn_1',
    text: 'Connection refused', code: 'model_provider_unreachable', detail: `trace ${id}`,
    modelRequestFailure: { requestState: 'sent_no_response', providerId: 'provider-a', model: 'm' },
    ...overrides
  }
}

function entries(blocks: ChatBlock[], isProcessing = false) {
  return deriveTurnSections({
    turn: { blocks }, isProcessing, liveProcessText: '', liveContent: '', workspaceRoot: ''
  }).timelineEntries
}

describe('runtime errors within a conversation turn', () => {
  it.each([true, false])('only combines uninterrupted runs, processing=%s', (processing) => {
    const result = entries([
      failure('a'), failure('b'), { kind: 'reasoning', id: 'work', text: 'checking' },
      failure('c'), { kind: 'assistant', id: 'answer', text: 'Result' }, failure('d')
    ], processing)
    expect(result.map((entry) => entry.kind === 'runtime_error'
      ? [entry.block.id, ...entry.repeats.map((item) => item.id)]
      : entry.kind)).toEqual([['a', 'b'], 'process', ['c'], processing ? 'process' : 'answer', ['d']])
  })

  it('keeps guided input and later work in place around errors', () => {
    expect(entries([
      failure('a'), { kind: 'user', id: 'guide', turnId: 'turn_1', text: 'try again', meta: { displayText: 'try again' } },
      failure('b'), { kind: 'reasoning', id: 'work', text: 'checking' }, failure('c')
    ]).map((entry) => entry.kind)).toEqual(['runtime_error', 'user', 'runtime_error', 'process', 'runtime_error'])
  })

  it('does not combine different turns, providers or reasons', () => {
    for (const other of [
      failure('b', { turnId: 'turn_2' }), failure('b', { text: 'DNS failed' }),
      failure('b', { modelRequestFailure: { requestState: 'sent_no_response', providerId: 'provider-b', model: 'm' } })
    ]) {
      expect(entries([failure('a'), other]).map((entry) => entry.kind)).toEqual(['runtime_error', 'runtime_error'])
    }
  })

  it('renders one alert with a count, reachable ids and ordered expandable details', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    let renderer!: ReactTestRenderer
    const date = '2026-12-15T00:01:02Z'
    try {
      await act(async () => {
        renderer = create(createElement(ConversationTurn, {
          turn: { blocks: [failure('a', { createdAt: date }), failure('b', { createdAt: 'invalid' })] },
          isProcessing: false, liveReasoning: '', live: '', filePreviewWorkspaceRoot: '', viewportRef: { current: null }
        }))
      })
      const alert = renderer.root.findByProps({ 'data-testid': 'timeline-runtime-error' })
      expect(alert.props['data-timeline-error-id']).toBe('a')
      expect(alert.findByProps({ 'data-timeline-error-id': 'b' })).toBeDefined()
      expect(alert.findByType('strong').children.join('')).toBe('×2')
      const details = alert.findByType('details')
      expect(details.findByType('summary')).toBeDefined()
      expect(details.findByType('time').props.dateTime).toBe(date)
      expect(details.findAllByType('pre').map((row) => row.children.join(''))).toEqual([
        'model_provider_unreachable\nConnection refused\ntrace a',
        'model_provider_unreachable\nConnection refused\ntrace b'
      ])
    } finally {
      if (renderer) await act(async () => renderer.unmount())
      vi.unstubAllGlobals()
    }
  })
})
