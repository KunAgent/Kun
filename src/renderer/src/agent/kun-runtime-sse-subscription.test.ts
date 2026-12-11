import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener<T> = (payload: T) => void

const listeners = vi.hoisted(() => ({
  data: new Set<Listener<{ streamId: string; batchId?: string; events?: unknown[] }>>(),
  end: new Set<Listener<{ streamId: string }>>(),
  err: new Set<Listener<{ streamId: string; message?: string; status?: number; code?: string }>>(),
  open: new Set<Listener<{ streamId: string }>>()
}))

const runtimeClientMock = vi.hoisted(() => ({
  startSse: vi.fn(),
  stopSse: vi.fn(),
  ackSse: vi.fn(),
  onSseEvent: vi.fn((fn: Listener<{ streamId: string; batchId?: string; events?: unknown[] }>) => {
    listeners.data.add(fn)
    return () => listeners.data.delete(fn)
  }),
  onSseEnd: vi.fn((fn: Listener<{ streamId: string }>) => {
    listeners.end.add(fn)
    return () => listeners.end.delete(fn)
  }),
  onSseError: vi.fn((fn: Listener<{ streamId: string; message?: string; status?: number; code?: string }>) => {
    listeners.err.add(fn)
    return () => listeners.err.delete(fn)
  }),
  onSseOpen: vi.fn((fn: Listener<{ streamId: string }>) => {
    listeners.open.add(fn)
    return () => listeners.open.delete(fn)
  })
}))

vi.mock('./runtime-client', () => ({ rendererRuntimeClient: runtimeClientMock }))
vi.mock('../lib/remote-stream-resubscribers', () => ({
  registerRemoteStreamResubscriber: vi.fn(() => () => undefined)
}))

import { subscribeKunThreadEvents } from './kun-runtime-sse-subscription'
import type { ThreadEventSink } from './types'

function makeSink(): ThreadEventSink {
  return {
    onSeq: vi.fn(),
    onUserMessage: vi.fn(),
    onDeltas: vi.fn(),
    onAssistantItem: vi.fn(),
    onTool: vi.fn(),
    onCompaction: vi.fn(),
    onApproval: vi.fn(),
    onUserInput: vi.fn(),
    onUserInputStatus: vi.fn(),
    onGoal: vi.fn(),
    onTodos: vi.fn(),
    onTurnComplete: vi.fn(),
    onError: vi.fn(),
    onUsage: vi.fn()
  }
}

describe('subscribeKunThreadEvents settlement edge cases', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listeners.data.clear()
    listeners.end.clear()
    listeners.err.clear()
    listeners.open.clear()
    runtimeClientMock.stopSse.mockRejectedValue(new Error('stream already closed'))
    runtimeClientMock.ackSse.mockResolvedValue(undefined)
  })

  it('ignores a late startSse rejection after EOF without cancelling in-flight batch drain', async () => {
    let capturedStreamId = ''
    let rejectStart!: (error: Error) => void
    runtimeClientMock.startSse.mockImplementation((_t: string, _s: number, streamId: string) => {
      capturedStreamId = streamId
      return new Promise<void>((_, reject) => { rejectStart = reject })
    })

    let releaseBatch!: () => void
    const sink = makeSink()
    sink.runEventBatch = async <T,>(work: () => Promise<T>): Promise<T> => {
      await new Promise<void>((resolve) => { releaseBatch = resolve })
      return work()
    }

    const ac = new AbortController()
    const subPromise = subscribeKunThreadEvents('thr_1', 0, sink, ac.signal)
    await vi.waitFor(() => expect(capturedStreamId).not.toBe(''))

    for (const fn of listeners.data) {
      fn({
        streamId: capturedStreamId,
        batchId: 'b1',
        events: [{ seq: 5, kind: 'turn_completed', threadId: 'thr_1', turnId: 't1', status: 'completed' }]
      })
    }
    for (const fn of listeners.end) fn({ streamId: capturedStreamId })
    rejectStart(new Error('late IPC rejection'))

    await vi.waitFor(() => expect(releaseBatch).toBeTypeOf('function'))
    releaseBatch()
    await expect(subPromise).resolves.toBeUndefined()

    expect(sink.onTurnComplete).toHaveBeenCalledOnce()
    expect(sink.onSeq).toHaveBeenCalledWith(5)
    expect(sink.onError).not.toHaveBeenCalled()
  })

  it('ignores ackSse rejection once EOF has settled the stream', async () => {
    let capturedStreamId = ''
    runtimeClientMock.startSse.mockImplementation(async (_t: string, _s: number, streamId: string) => {
      capturedStreamId = streamId
    })
    let rejectAck!: (error: Error) => void
    runtimeClientMock.ackSse.mockImplementation(() => new Promise<void>((_, reject) => {
      rejectAck = reject
    }))

    const sink = makeSink()
    const ac = new AbortController()
    const subPromise = subscribeKunThreadEvents('thr_1', 0, sink, ac.signal)
    await vi.waitFor(() => expect(capturedStreamId).not.toBe(''))

    for (const fn of listeners.data) {
      fn({
        streamId: capturedStreamId,
        batchId: 'b1',
        events: [{ seq: 2, kind: 'heartbeat', threadId: 'thr_1' }]
      })
    }
    await vi.waitFor(() => expect(rejectAck).toBeTypeOf('function'))
    for (const fn of listeners.end) fn({ streamId: capturedStreamId })
    rejectAck(new Error('stream closed on EOF'))

    await expect(subPromise).resolves.toBeUndefined()
    expect(sink.onError).not.toHaveBeenCalled()
  })
})
