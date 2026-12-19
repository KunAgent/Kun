// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreRuntimeEventJson } from '../../agent/kun-contract'
import { dispatchKunRuntimeEvents } from '../../agent/kun-mapper-events'
import { useChatStore } from '../../store/chat-store'
import { buildThreadEventSink } from '../../store/chat-store-runtime'
import { clearBusyWatchdog, stopTurnCompletionPoll } from '../../store/chat-store-schedulers'
import { useTurnRoseSignal } from './use-turn-rose-signal'

const identity = { threadId: 'thread', turnId: 'turn' }
const retry = { ...identity, kind: 'model_request_retry', status: 429, delayMs: 3000 }
function Probe(props: { threadId?: string; turnId?: string; processing: boolean }) {
  return useTurnRoseSignal(props.threadId, props.turnId, props.processing) ?? null
}

describe('live turn rose', () => {
  const initial = useChatStore.getState()
  let controller: AbortController
  let host: HTMLDivElement
  let root: Root
  function stream(replay?: boolean) {
    return buildThreadEventSink(useChatStore.setState, useChatStore.getState, {
      threadId: identity.threadId, signal: controller.signal, awaitReplaySynchronization: replay,
      getThreadDetail: async () => ({ blocks: [], latestSeq: 0 })
    })
  }
  let sink: ReturnType<typeof stream>
  function render(processing: boolean, ids: { threadId?: string; turnId?: string } = identity) {
    act(() => root.render(createElement(Probe, { ...ids, processing })))
    return host.textContent
  }
  async function send(...events: CoreRuntimeEventJson[]) {
    await act(async () => { await dispatchKunRuntimeEvents(events, sink, async () => undefined) })
  }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('kunGui', {})
    controller = new AbortController()
    host = document.createElement('div')
    root = createRoot(host)
    useChatStore.setState({ activeThreadId: 'thread', currentTurnId: 'turn', busy: true,
      refreshThreads: vi.fn(async () => undefined), drainQueuedMessages: vi.fn(async () => undefined) })
    sink = stream()
  })
  afterEach(() => {
    act(() => root.unmount())
    controller.abort()
    clearBusyWatchdog()
    stopTurnCompletionPoll()
    useChatStore.setState(initial, true)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('expires rate-limit backoff at its event deadline, not delivery plus delay', async () => {
    render(true)
    await send({ ...retry, timestamp: new Date(Date.now() - 750).toISOString() })
    act(() => { vi.advanceTimersByTime(2249) })
    expect(host.textContent).toBe('waiting')
    act(() => { vi.advanceTimersByTime(1) })
    expect(host.textContent).toBe('')
    await send({ ...retry, delayMs: 0 })
    expect(host.textContent).toBe('')
  })

  it('ignores heartbeat but resumes on accepted text, even in the retry batch', async () => {
    render(true)
    await send({ ...retry, status: undefined, reason: 'network' })
    act(() => sink.onHeartbeat?.(1))
    expect(host.textContent).toBe('waiting')
    await act(async () => {
      await sink.runEventBatch!(async () => {
        sink.onTurnActivity?.(retry)
        sink.onDeltas([{ ...identity, kind: 'agent_message', text: 'ok', seq: 2 }])
      })
    })
    expect(host.textContent).toBe('')
  })

  it.each([['turn_completed', 'done'], ['turn_failed', 'error']])(
    'shows %s after busy clears and expires after 1200ms', async (kind, result) => {
      await send({ kind, turnId: 'turn' })
      expect(useChatStore.getState().busy).toBe(false)
      expect(render(false)).toBe(result)
      expect(render(false, { ...identity, turnId: 'old' })).toBe('')
      expect(render(false, { turnId: 'turn' })).toBe('')
      expect(render(false, { threadId: 'thread' })).toBe('')
      expect(render(false)).toBe(result)
      act(() => { vi.advanceTimersByTime(1200) })
      expect(host.textContent).toBe('')
    }
  )

  it('retains only a previously active anonymous row across settlement', async () => {
    const row = { threadId: 'thread' }
    render(true, row)
    await send({ ...identity, kind: 'turn_completed' })
    expect(render(false, row)).toBe('done')
    expect(render(false, { threadId: 'other' })).toBe('')
  })

  it('skips replay, unrelated rounds, child retry and nonterminal errors', async () => {
    sink = stream(true)
    render(true)
    await send(retry)
    expect(host.textContent).toBe('')
    act(() => sink.onReplaySynchronized?.(2))
    await send({ ...retry, turnId: 'old' }, { ...retry, threadId: 'other' },
      { ...retry, child: { parentThreadId: 'thread', parentTurnId: 'turn', childId: 'child', childSeq: 1, childStatus: 'running' } },
      { ...identity, kind: 'error', message: '429' })
    expect(host.textContent).toBe('')
    await send(retry)
    expect(host.textContent).toBe('waiting')
    act(() => controller.abort())
    expect(host.textContent).toBe('')
  })

  it.each([{ kind: 'turn_aborted' }, { kind: 'turn_failed', code: 'cancelled' }])(
    'clears without a result for $kind / $code', async (event) => {
      render(true)
      await send(retry)
      expect(host.textContent).toBe('waiting')
      await send({ ...identity, ...event })
      expect(render(false)).toBe('')
    }
  )
})
