import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { chatBlockFromItem } from '../../agent/kun-mapper'
import { ToolStateMeta } from './ToolStateMeta'
import { ToolCancelButton } from './message-timeline-process-controls'

it.each(['bash', 'verify_changes'])('shows queue evidence and cancellation for %s only while waiting', toolName => {
  const output = { status: 'queued', queue_position: 2, queued_at: Date.now() - 12000, queue_reason: 'busy' }
  const render = (progress: typeof output, status: 'running' | 'completed' = 'running') => {
    const block = chatBlockFromItem({
      id: 'item_call_1', turnId: 'turn_1', threadId: 'thr_1', role: 'tool',
      status, createdAt: new Date().toISOString(), kind: 'tool_result',
      callId: 'call_1', toolName, output: progress,
      meta: { toolPresentation: { version: 1, source: 'native', kind: 'command_execution',
        name: toolName, state: status, canCancel: true } }
    })
    if (block?.kind !== 'tool') throw new Error('Missing tool row')
    return renderToStaticMarkup(createElement(ToolStateMeta, { block })) +
      renderToStaticMarkup(createElement(ToolCancelButton, { block, processing: true, onCancelToolCall: async () => true }))
  }
  const html = render(output)
  expect(html).toContain('data-tool-state="queued"')
  expect(html).toContain('Verification queue · #2')
  expect(html).toContain('Leave verification queue')
  expect(render({ ...output, queue_reason: 'memory' })).toContain('Waiting for memory')
  expect(render({ ...output, status: 'running' })).not.toContain('queued')
  expect(render(output, 'completed')).not.toContain('queued')
})
