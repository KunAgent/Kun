import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeAssistantReasoningItem, makeAssistantTextItem, makeToolCallItem } from '../../domain/item.js'
import type { TurnItem } from '../../contracts/items.js'
import type { RuntimeEventDraft } from '../../services/runtime-event-recorder.js'
import { KunTimelineTurnSink } from '../../session/turn-sink.js'
import { AcpDraftEmitter } from './acp-turn-emitter.js'

afterEach(() => {
  vi.useRealTimers()
})

function textDelta(itemId: string, text: string, deltaOffset: number): RuntimeEventDraft {
  return {
    kind: 'assistant_text_delta',
    threadId: 'thread',
    turnId: 'turn',
    itemId,
    deltaOffset,
    item: makeAssistantTextItem({ id: itemId, threadId: 'thread', turnId: 'turn', text, status: 'running' })
  }
}

function reasoningDelta(itemId: string, text: string, deltaOffset: number): RuntimeEventDraft {
  return {
    kind: 'assistant_reasoning_delta',
    threadId: 'thread',
    turnId: 'turn',
    itemId,
    deltaOffset,
    item: makeAssistantReasoningItem({ id: itemId, threadId: 'thread', turnId: 'turn', text, status: 'running' })
  }
}

describe('AcpDraftEmitter delta coalescing', () => {
  it('coalesces rapid small deltas into one applyAssistantDelta call with preserved offsets', async () => {
    vi.useFakeTimers()
    const appliedDeltas: Array<{ id: string; text: string; delta: string; offset: number }> = []
    const turns = {
      applyItem: vi.fn(async () => undefined),
      applyAssistantDelta: vi.fn(async (_t: string, item: TurnItem, delta: string, offset: number) => {
        appliedDeltas.push({ id: item.id, text: 'text' in item ? item.text : '', delta, offset })
      }),
      updateItem: vi.fn(async () => null)
    }
    const emitter = new AcpDraftEmitter(
      { turns, events: { record: vi.fn() } } as never,
      'thread',
      'turn',
      { coalesceDeltas: { maxBytes: 4 * 1024, maxDelayMs: 40 } }
    )

    await emitter.emit(textDelta('a1', 'Hel', 0))
    await emitter.emit(textDelta('a1', 'lo ', 3))
    await emitter.emit(textDelta('a1', 'world', 6))
    expect(appliedDeltas).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(40)
    await emitter.flush()

    expect(appliedDeltas).toEqual([
      { id: 'a1', text: 'Hello world', delta: 'Hello world', offset: 0 }
    ])
  })

  it('publishes the first burst per item next tick but batches subsequent fragments normally', async () => {
    vi.useFakeTimers()
    const writes: string[] = []
    const emitter = new AcpDraftEmitter({ turns: {
      applyAssistantDelta: async (_: string, item: TurnItem, delta: string, offset: number) => {
        writes.push(`${item.id}@${offset}:${delta}`)
      }
    } } as never, 'thread', 'turn', { coalesceDeltas: true })
    await emitter.emit(reasoningDelta('r', '想', 0))
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['r@0:想'])
    await emitter.emit(textDelta('a', '你', 0))
    await emitter.emit(textDelta('a', '好😀', 1))
    expect(writes).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['r@0:想', 'a@0:你好😀'])
    await emitter.emit(textDelta('a', '！', 4))
    await vi.advanceTimersByTimeAsync(39)
    expect(writes).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    await emitter.emit(textDelta('b', 'new', 0))
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['r@0:想', 'a@0:你好😀', 'a@4:！', 'b@0:new'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('flushes before non-delta events, on lane/item switches, and when maxBytes is reached', async () => {
    vi.useFakeTimers()
    const log: string[] = []
    const turns = {
      applyItem: vi.fn(async (_t: string, item: TurnItem) => { log.push(`item:${item.id}`) }),
      applyAssistantDelta: vi.fn(async (_t: string, item: TurnItem, delta: string, offset: number) => {
        log.push(`delta:${item.id}@${offset}:${delta}`)
      }),
      updateItem: vi.fn(async () => null)
    }
    const emitter = new AcpDraftEmitter(
      { turns, events: { record: vi.fn(async () => undefined) } } as never,
      'thread',
      'turn',
      { coalesceDeltas: { maxBytes: 8, maxDelayMs: 40 } }
    )

    await emitter.emit(reasoningDelta('r1', 'think', 0))
    await emitter.emit(textDelta('a1', '12345', 0))
    await emitter.emit(textDelta('a1', '67890', 5))
    await emitter.emit({
      kind: 'tool_call_started',
      threadId: 'thread',
      turnId: 'turn',
      itemId: 'tool_1',
      item: makeToolCallItem({
        id: 'tool_1', threadId: 'thread', turnId: 'turn', callId: 'c1', toolName: 'acp:read', arguments: {}
      })
    })
    await emitter.flush()

    expect(log).toEqual([
      'delta:r1@0:think',
      'delta:a1@0:12345',
      'delta:a1@5:67890',
      'item:tool_1'
    ])
  })

  it('surfaces background timer flush errors on subsequent flush', async () => {
    vi.useFakeTimers()
    const turns = {
      applyItem: vi.fn(async () => undefined),
      applyAssistantDelta: vi.fn(async () => { throw new Error('disk full') }),
      updateItem: vi.fn(async () => null)
    }
    const emitter = new AcpDraftEmitter(
      { turns, events: { record: vi.fn() } } as never,
      'thread',
      'turn',
      { coalesceDeltas: { maxBytes: 1024, maxDelayMs: 20 } }
    )

    await emitter.emit(textDelta('a1', 'hi', 0))
    await vi.advanceTimersByTimeAsync(20)
    await expect(emitter.flush()).rejects.toThrow('disk full')
  })

  it('cancels pending coalesced delta timers when KunTimelineTurnSink fails or is disposed', async () => {
    vi.useFakeTimers()
    const applyAssistantDelta = vi.fn(async () => undefined)
    const turns = {
      applyItem: vi.fn(async () => undefined),
      applyAssistantDelta,
      updateItem: vi.fn(async () => null)
    }
    const emitter = new AcpDraftEmitter(
      { turns, events: { record: vi.fn(async () => { throw new Error('record failed') }) } } as never,
      'thread',
      'turn',
      { coalesceDeltas: { maxBytes: 4 * 1024, maxDelayMs: 40 } }
    )
    const sink = new KunTimelineTurnSink({
      emitter,
      approve: async () => 'allow',
      threadId: 'thread',
      turnId: 'turn',
      workspace: '/workspace',
      ids: { next: (prefix) => `${prefix}_1` }
    })

    // First failure puts sink in failed state; dispose must cancel any armed timer.
    await expect(sink.emit([{ kind: 'usage', threadId: 'thread', turnId: 'turn', model: 'm', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, cacheHitRate: null, turns: 1 } }])).rejects.toThrow('record failed')
    await expect(sink.flush()).rejects.toThrow('record failed')

    // Even if emitter had a timer armed directly before dispose, sink.dispose cancels it cleanly.
    const emitter2 = new AcpDraftEmitter(
      { turns, events: { record: vi.fn(async () => undefined) } } as never,
      'thread',
      'turn',
      { coalesceDeltas: { maxBytes: 4 * 1024, maxDelayMs: 40 } }
    )
    const sink2 = new KunTimelineTurnSink({
      emitter: emitter2,
      approve: async () => 'allow',
      threadId: 'thread',
      turnId: 'turn',
      workspace: '/workspace',
      ids: { next: (prefix) => `${prefix}_2` }
    })
    await sink2.emit([textDelta('a2', 'late delta', 0)])
    sink2.dispose()
    await vi.advanceTimersByTimeAsync(100)
    expect(applyAssistantDelta).not.toHaveBeenCalled()
  })
})
