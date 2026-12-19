// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { Turn } from './message-timeline-turns'
import { timelineJumpAnchors } from './use-timeline-jump-rail'

function failure(id: string, text = 'Timeout') {
  return { kind: 'system', runtimeError: true, id, text } as const
}

function anchors(turns: Turn[], hidden = 0) {
  return timelineJumpAnchors(turns, hidden, (index) => `Question ${index}`)
}

describe('timeline jump rail', () => {
  it('keeps question numbering across hidden turns and omits runtime errors from the rail', () => {
    const items = anchors([
      { user: { kind: 'user', id: 'old', text: 'Old' }, blocks: [failure('hidden')] },
      { blocks: [failure('standalone')] },
      { turnId: 'turn', user: { kind: 'user', id: 'user', text: 'Help' }, blocks: [
        { kind: 'assistant', id: 'answer', text: 'Response' }, failure('after')
      ] }
    ], 1)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ key: 'turn', index: 2, title: 'Help', prompt: 'Response' })
  })

  it('ignores empty turns, standalone runtime errors, and ordinary system messages', () => {
    expect(anchors([
      { blocks: [] },
      { blocks: [failure('fault')] },
      { blocks: [{ kind: 'system', id: 'status', text: 'Ready' }] }
    ])).toEqual([])
  })
})
