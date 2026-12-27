// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { ConversationTurn } from './message-timeline-conversation-turn'

vi.mock('./TaskSuggestionCard', () => ({
  TaskSuggestionCard: ({ block }: { block: ToolBlock }) =>
    createElement('section', { 'data-task-suggestion-card': block.id })
}))

describe('ConversationTurn task suggestions', () => {
  it.each([false, true])('keeps one card below the answer during streaming and work expansion (guided: %s)', async guided => {
    const blocks: ChatBlock[] = []
    if (guided) blocks.push({ kind: 'user', id: 'guide', text: 'Check the tests too' })
    blocks.push(
      { kind: 'reasoning', id: 'work', text: 'Checking' },
      { kind: 'tool', id: 'suggest', status: 'success', summary: 'suggest_tasks', meta: { taskSuggestionId: 'tasks' } }
    )
    const host = document.createElement('div')
    const root = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const render = (isProcessing: boolean) => root.render(createElement(ConversationTurn, {
      turn: { blocks: isProcessing ? blocks : [...blocks, { kind: 'assistant', id: 'answer', text: 'Review complete' }] },
      isProcessing, live: isProcessing ? 'Review in progress' : '', liveReasoning: '',
      filePreviewWorkspaceRoot: '', viewportRef: { current: null }
    }))
    const assertOrder = (answer: string) => {
      const rows = host.querySelectorAll(`${answer}, [data-task-suggestion-card]`)
      expect(rows).toHaveLength(2)
      expect(rows[0].matches(answer)).toBe(true)
      expect(rows[1].getAttribute('data-task-suggestion-card')).toBe('suggest')
    }
    try {
      await act(async () => render(true))
      assertOrder('.ds-process-prose')
      await act(async () => render(false))
      assertOrder('[data-timeline-block-id="answer"]')
      const toggle = host.querySelector<HTMLButtonElement>('button[data-work-meta-row]')!
      await act(async () => toggle.click())
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      assertOrder('[data-timeline-block-id="answer"]')
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  })
})
