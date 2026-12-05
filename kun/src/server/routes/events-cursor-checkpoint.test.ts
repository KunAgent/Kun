import { describe, expect, it } from 'vitest'
import { InMemoryEventBus } from '../../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../../adapters/in-memory-session-store.js'
import { buildEventStreamResponse } from './events.js'

describe('buildEventStreamResponse cursor_checkpoint synchronization', () => {
  it('emits replay_synchronized instead of closing into an EOF loop when highestSeq leads via cursor_checkpoint', async () => {
    const eventBus = new InMemoryEventBus()
    const sessionStore = new InMemorySessionStore()
    const threadId = 'thread_cursor_checkpoint_sse'
    await sessionStore.appendEvent(threadId, {
      kind: 'turn_started',
      threadId,
      turnId: 'turn_1',
      seq: 1,
      timestamp: '2026-12-01T00:00:00.000Z'
    })
    await sessionStore.appendEvent(threadId, {
      kind: 'cursor_checkpoint',
      threadId,
      turnId: 'turn_1',
      seq: 5,
      timestamp: '2026-12-01T00:00:01.000Z',
      transientKind: 'assistant_text_delta'
    })

    const controller = new AbortController()
    const response = buildEventStreamResponse({
      request: new Request(`http://127.0.0.1/v1/threads/${threadId}/events?since_seq=1`, {
        signal: controller.signal
      }),
      threadId,
      eventBus,
      sessionStore,
      sinceSeq: 1
    })
    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    const text = new TextDecoder().decode(first.value)
    expect(text).toContain('event: replay_synchronized')
    expect(text).toContain('"cursor":5')
    controller.abort()
    await reader.cancel().catch(() => undefined)
  })
})
