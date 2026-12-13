import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/kun-test', quit: vi.fn() }, dialog: { showSaveDialog: vi.fn() } }))
vi.mock('./main-window', () => ({ trustedWorkbenchRendererUrl: () => 'http://127.0.0.1:5173/index.html' }))
vi.mock('./runtime/kun-adapter', () => ({
  getRuntimeBaseUrlForSettings: (settings: {
    agents: { kun: { baseUrl?: string; port?: number } }
  }) => settings.agents.kun.baseUrl ?? `http://127.0.0.1:${settings.agents.kun.port}`,
  runtimeAuthHeaders: (settings: { agents: { kun: { runtimeToken: string } } }) =>
    new Map([['authorization', `Bearer ${settings.agents.kun.runtimeToken}`]])
}))

import { MAX_SSE_BATCH_EVENTS, registerRuntimeSseIpc } from './runtime-sse-ipc'
import type { IpcMain } from 'electron'

const mainFrame = { processId: 10, routingId: 20, detached: false, url: 'http://127.0.0.1:5173/index.html' }
const senderEvent = (sender: unknown): { sender: unknown; senderFrame: typeof mainFrame } => ({ sender, senderFrame: mainFrame })

const eventChunk = (seq: number): string => `id: ${seq}\ndata: {"text": "${seq}"}\n\n`

describe('runtime-sse-ipc coalescing', () => {
  let handlers: Map<string, (event: any, args: any) => Promise<any>>
  let mockSender: any
  let mockFetch: any
  let mockStore: any
  let mockEnsureRuntime: any
  let mockLogError: any

  beforeEach(() => {
    vi.useFakeTimers()
    handlers = new Map()
    const ipcMain = {
      handle: (channel: string, handler: any) => {
        handlers.set(channel, handler)
      }
    } as unknown as IpcMain
    mockSender = { id: 7, mainFrame, isDestroyed: () => false, send: vi.fn(), once: vi.fn() }
    const mockWindow = { isDestroyed: () => false, webContents: mockSender }
    mockStore = {
      load: vi.fn().mockResolvedValue({
        agents: { kun: { baseUrl: 'http://localhost:18899', runtimeToken: 'test-token' } }
      })
    }
    mockEnsureRuntime = vi.fn().mockImplementation(async (settings) => settings)
    mockLogError = vi.fn()
    mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)
    registerRuntimeSseIpc({
      ipcMain,
      getMainWindow: () => mockWindow as never,
      store: mockStore,
      ensureRuntime: mockEnsureRuntime,
      assertRendererRuntimeReady: () => undefined,
      logError: mockLogError
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const eventFrames = (): any[] => mockSender.send.mock.calls
    .filter((call: any[]) => call[0] === 'runtime:sse-event')
    .map((call: any[]) => call[1])

  it('batches a burst of single-event chunks into one renderer frame', async () => {
    let index = 0
    const chunks = [eventChunk(1), eventChunk(2), eventChunk(3)]
    mockFetch.mockImplementation(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            const chunk = chunks[index++]
            if (chunk === undefined) return await new Promise(() => undefined)
            return { done: false, value: new TextEncoder().encode(chunk) }
          },
          cancel: async () => undefined
        })
      }
    }))

    const started = await handlers.get('runtime:sse:start')!(senderEvent(mockSender), {
      threadId: 'thread-coalesce',
      sinceSeq: 0
    })
    await vi.advanceTimersByTimeAsync(16)

    const frames = eventFrames()
    expect(frames).toHaveLength(1)
    expect(frames[0].events.map((event: any) => event.seq)).toEqual([1, 2, 3])
    await handlers.get('runtime:sse:stop')!(senderEvent(mockSender), started.streamId)
  })

  it('flushes the pending batch as soon as the stream ends', async () => {
    let calls = 0
    mockFetch.mockImplementation(async () => {
      calls += 1
      if (calls > 1) return { ok: false, status: 400, body: null }
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => {
            const chunks = [eventChunk(4), eventChunk(5)]
            return {
              read: async () => {
                const chunk = chunks.shift()
                return chunk === undefined
                  ? { done: true, value: undefined }
                  : { done: false, value: new TextEncoder().encode(chunk) }
              },
              cancel: async () => undefined
            }
          }
        }
      }
    })

    const started = await handlers.get('runtime:sse:start')!(senderEvent(mockSender), {
      threadId: 'thread-coalesce-eof',
      sinceSeq: 0
    })
    await vi.advanceTimersByTimeAsync(0)

    const frames = eventFrames()
    expect(frames).toHaveLength(1)
    expect(frames[0].events.map((event: any) => event.seq)).toEqual([4, 5])
    await handlers.get('runtime:sse:stop')!(senderEvent(mockSender), started.streamId)
  })

  it('splits an oversized burst at the batch limit without losing sequence order', async () => {
    const total = 300
    let index = 0
    mockFetch.mockImplementation(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            if (index >= total) return await new Promise(() => undefined)
            index += 1
            return { done: false, value: new TextEncoder().encode(eventChunk(index)) }
          },
          cancel: async () => undefined
        })
      }
    }))

    const started = await handlers.get('runtime:sse:start')!(senderEvent(mockSender), {
      threadId: 'thread-coalesce-limit',
      sinceSeq: 0
    })
    await vi.advanceTimersByTimeAsync(16)

    const frames = eventFrames()
    expect(frames.every((frame) => frame.events.length <= MAX_SSE_BATCH_EVENTS)).toBe(true)
    expect(frames.map((frame) => frame.events.length)).toEqual([
      MAX_SSE_BATCH_EVENTS,
      MAX_SSE_BATCH_EVENTS,
      total - MAX_SSE_BATCH_EVENTS * 2
    ])
    expect(frames.flatMap((frame) => frame.events.map((event: any) => event.seq)))
      .toEqual(Array.from({ length: total }, (_value, offset) => offset + 1))
    await handlers.get('runtime:sse:stop')!(senderEvent(mockSender), started.streamId)
  })
})
