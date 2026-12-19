import { describe, expect, it } from 'vitest'
import { CodexEventMapper } from './codex-event-mapper.js'
import { CODEX_NOTIFICATIONS } from './codex-protocol.js'

function finish(item: Record<string, unknown>) {
  const mapper = new CodexEventMapper({ threadId: 'thr', turnId: 'turn', codexThreadId: 'cx' })
  return mapper.mapNotification(CODEX_NOTIFICATIONS.itemCompleted, {
    threadId: 'cx', turnId: 'turn', item: { id: 'call', ...item }
  })
}

describe.each([
  { type: 'commandExecution', fields: { aggregatedOutput: null, exitCode: null, durationMs: null },
    output: { output: null, exitCode: null, durationMs: null } },
  { type: 'fileChange', fields: { changes: [] }, output: { changes: [] } }
])('Codex $type', ({ type, fields, output }) => {
  it('reports a decline as a failure and preserves the native status without assigning blame', () => {
    const events = finish({ type, ...fields, status: 'declined' })
    expect(events).toMatchObject([{
      kind: 'tool_call_finished',
      item: {
        kind: 'tool_result', callId: 'call', status: 'failed', isError: true
      }
    }])
    expect(events[0]).toHaveProperty('item.output', { ...output, status: 'declined' })
  })

  it.each(['completed', 'failed'])('does not infer a decline from empty %s results', (status) => {
    const events = finish({ type, ...fields, status })
    expect(events).toMatchObject([{
      kind: 'tool_call_finished', item: { status, isError: status === 'failed', output }
    }])
    expect(events[0]).not.toHaveProperty('item.output.status', 'declined')
  })
})

it('keeps a successful silent command successful', () => {
  expect(finish({ type: 'commandExecution', status: 'completed', aggregatedOutput: '', exitCode: 0 }))
    .toMatchObject([{ item: { status: 'completed', isError: false, output: { output: '', exitCode: 0 } } }])
})
