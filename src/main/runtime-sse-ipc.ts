import type { BrowserWindow, IpcMain, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import type { AppSettingsV1 } from '../shared/app-settings'
import { kunThreadEventsPath } from '../shared/kun-endpoints'
import { sseAckPayloadSchema, sseStartPayloadSchema, streamIdSchema } from './ipc/app-ipc-schemas'
import { assertTrustedWorkbenchSender } from './ipc/app-ipc-handler-utils'
import type { JsonSettingsStore } from './settings-store'
import { getRuntimeBaseUrlForSettings, runtimeAuthHeaders } from './runtime/kun-adapter'
import { SseAckWindow } from './runtime/sse-ack-window'
import { SseFrameScanner } from './runtime/sse-frame-scanner'
import { isRemoteClientSender } from './remote/remote-sender'

type SseControllerState = {
  controller: AbortController
  ackWindow: SseAckWindow
  threadId: string
}

const SSE_RECONNECT_BASE_MS = 750
const SSE_RECONNECT_MAX_MS = 5_000
const SSE_EMPTY_EOF_BACKOFF_BASE_MS = 250
const SSE_EMPTY_EOF_BACKOFF_MAX_MS = 2_000
const SSE_START_TIMEOUT_MS = 15_000
export { MAX_SSE_FRAME_BUFFER_BYTES } from './runtime/sse-frame-scanner'
export const MAX_SSE_BATCH_EVENTS = 128
export const MAX_SSE_BATCH_BYTES = 512 * 1024
// Batch parsed events for one short window before flushing so a token stream
// costs one IPC send (and one renderer ack) per window instead of per token.
// This is also the hard bound on added delivery latency: a parsed event is held
// at most this long. EOF, a read error, a batch limit, stop and abort all drain
// or drop the batch without waiting for the window (see the read-loop finally).
const SSE_EVENT_COALESCE_MS = 12

type SseOwner = { streams: Map<string, SseControllerState>; dispose: () => void }
const sseOwners = new WeakMap<WebContents, SseOwner>()

function observeSseOwner(owner: WebContents): SseOwner {
  const existing = sseOwners.get(owner)
  if (existing) return existing
  const streams = new Map<string, SseControllerState>()
  const stopAll = (): void => {
    // Abort can synchronously trigger another subscription. Only stop the
    // states that belonged to this document when the event was emitted.
    for (const state of [...streams.values()]) state.controller.abort()
  }
  const onNavigation = (
    details: { isMainFrame?: boolean; isSameDocument?: boolean },
    _url: string, inPlace: boolean, mainFrame: boolean
  ): void => {
    if ((details.isMainFrame ?? mainFrame) === true && (details.isSameDocument ?? inPlace) === false) stopAll()
  }
  // Remote senders can still deliver a terminal just before destruction.
  const onRemoteExpiry = (): void => {
    for (const [streamId, state] of streams) {
      sendSseMessage(owner, 'runtime:sse-error', {
        streamId, code: 'remote_client_expired', threadId: state.threadId
      })
    }
  }
  const onOverflow = (ids: unknown): void => {
    if (!Array.isArray(ids)) return
    for (const id of ids) streams.get(id)?.controller.abort()
  }
  owner.once?.('destroyed', stopAll)
  if (isRemoteClientSender(owner)) {
    owner.once('remote:will-destroy', onRemoteExpiry)
    owner.on('remote:streams-overflowed', onOverflow)
  } else {
    owner.on?.('render-process-gone', stopAll)
    owner.on?.('did-start-navigation', onNavigation)
  }
  const dispose = (): void => {
    sseOwners.delete(owner)
    owner.removeListener?.('destroyed', stopAll)
    if (isRemoteClientSender(owner)) {
      owner.removeListener('remote:will-destroy', onRemoteExpiry)
      owner.removeListener('remote:streams-overflowed', onOverflow)
    } else {
      owner.removeListener?.('render-process-gone', stopAll)
      owner.removeListener?.('did-start-navigation', onNavigation)
    }
  }
  const entry = { streams, dispose }
  sseOwners.set(owner, entry)
  return entry
}

function sendSseMessage(wc: WebContents, channel: string, payload: unknown): boolean {
  if (wc.isDestroyed()) return false
  try {
    wc.send(channel, payload)
    return true
  } catch {
    return false
  }
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function parseSseData(raw: string): { data: unknown; event?: string; id?: string } | null {
  const lines = raw.split('\n')
  const dataLines: string[] = []
  let eventName = ''
  let eventId = ''
  for (const line of lines) {
    const normalized = line.endsWith('\r') ? line.slice(0, -1) : line
    if (normalized.startsWith('event:')) {
      eventName = normalized.slice(6).trim()
      continue
    }
    if (normalized.startsWith('id:')) {
      eventId = normalized.slice(3).trim()
      continue
    }
    if (normalized.startsWith('data:')) {
      dataLines.push(normalized.slice(5).trimStart())
    }
  }
  if (!dataLines.length) return null
  const payload = dataLines.join('\n')
  try {
    return {
      data: JSON.parse(payload),
      ...(eventName ? { event: eventName } : {}),
      ...(eventId ? { id: eventId } : {})
    }
  } catch {
    return null
  }
}

function coerceSsePayload(parsed: { data: unknown; event?: string; id?: string }): Record<string, unknown> {
  const payload: Record<string, unknown> =
    parsed.data && typeof parsed.data === 'object'
      ? { ...(parsed.data as Record<string, unknown>) }
      : { value: parsed.data }
  if (typeof payload.seq !== 'number' && parsed.id && /^\d+$/.test(parsed.id)) {
    payload.seq = Number(parsed.id)
  }
  if (typeof payload.kind !== 'string' && parsed.event) {
    payload.kind = parsed.event
  }
  return payload
}

function isFatalSseStatus(status: number | undefined): boolean {
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429
}

// A just-created thread can briefly 404 on the events route while its durable
// record becomes visible (runtime restart, writer hand-off). Retry a bounded
// number of times before declaring the thread missing so a raced subscription
// does not permanently strand an empty transcript.
const SSE_NOT_FOUND_RETRY_BASE_MS = 750
const SSE_NOT_FOUND_RETRY_MAX = 3


function isTransientSseErrorMessage(message: string): boolean {
  return /sse start timeout|sse renderer acknowledgement timeout|fetch failed|network|terminated|aborted|socket|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|UND_ERR/i.test(message)
}

async function fetchSseWithStartTimeout(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  timeoutMs: number
): Promise<Response> {
  const attempt = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    attempt.abort()
  }, timeoutMs)
  const clearDeadline = (): void => clearTimeout(timer)
  signal.addEventListener('abort', clearDeadline, { once: true })
  try {
    // The deadline covers headers only. Keep the worker signal connected
    // to fetch for the entire lifetime of the streaming response body.
    return await fetch(url, { signal: AbortSignal.any([signal, attempt.signal]), headers })
  } catch (error) {
    if (timedOut) {
      throw new Error('sse start timeout')
    }
    throw error
  } finally {
    clearDeadline()
    signal.removeEventListener('abort', clearDeadline)
  }
}

async function cancelBody(body: { cancel(): Promise<unknown> }): Promise<void> {
  try {
    await body.cancel()
  } catch {
    // The fetch abort may already have errored the reader.
  }
}

export function registerRuntimeSseIpc(options: {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  store: JsonSettingsStore
  ensureRuntime: (settings: AppSettingsV1) => Promise<AppSettingsV1 | void>
  assertRendererRuntimeReady: () => void
  logError: (category: string, message: string, detail?: unknown) => void
}): void {
  const { ipcMain, getMainWindow, store, ensureRuntime, assertRendererRuntimeReady, logError } = options
  ipcMain.handle('runtime:sse:start', async (event, args: unknown) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    assertRendererRuntimeReady()
    const wc = event.sender
    const request = sseStartPayloadSchema.parse(args)
    const ac = new AbortController()
    const requestedId = request.streamId?.trim() ?? ''
    const id = requestedId || randomUUID()
    // Exactly-once terminal signal. Every exit path must send either a
    // runtime:sse-error or runtime:sse-end so a subscribed renderer always
    // receives a terminal and can clean up its IPC listeners. A cancelled
    // subscription must never send a terminal to its replacement.
    let terminalSent = false
    const sendTerminal = (
      channel: 'runtime:sse-error' | 'runtime:sse-end',
      payload: Record<string, unknown>
    ): boolean => {
      if (terminalSent || ac.signal.aborted) return true
      terminalSent = true
      return sendSseMessage(wc, channel, payload)
    }
    const ackWindow = new SseAckWindow(undefined, undefined, Date.now, (batchId) => {
      // A single unacknowledged batch is fatal even when the window is not
      // full. Send an explicit terminal error before aborting so the renderer
      // can finish its subscription and clean up its IPC listeners, then tear
      // the stream down. Its recovery path can resubscribe from its durable
      // snapshot cursor.
      sendTerminal('runtime:sse-error', {
        streamId: id,
        code: 'renderer_ack_timeout',
        threadId: request.threadId,
        batchId
      })
      ac.abort()
    })
    // Reserve the id before the first await, including during startup. An
    // older start or worker unwinding later must not remove its successor.
    const owner = observeSseOwner(wc)
    const existing = owner.streams.get(id)
    const state = { controller: ac, ackWindow, threadId: request.threadId }
    owner.streams.set(id, state)
    ac.signal.addEventListener('abort', () => {
      ackWindow.rejectAll()
      if (owner.streams.get(id) !== state) return
      owner.streams.delete(id)
      if (!owner.streams.size) owner.dispose()
    }, { once: true })
    existing?.controller.abort()
    try {
      const loadedSettings = await store.load()
      if (!ac.signal.aborted) await ensureRuntime(loadedSettings)
    } catch (error) {
      ac.abort()
      throw error
    }
    if (ac.signal.aborted) return { streamId: id }
    const acknowledgedBatches = request.acknowledgedBatches === true

    ;(async () => {
      let nextSinceSeq = request.sinceSeq
      let nextRunCursor = request.cursor
      let reconnectDelayMs = SSE_RECONNECT_BASE_MS
      let emptyEofBackoffMs = SSE_EMPTY_EOF_BACKOFF_BASE_MS
      let notFoundRetries = 0

      try {
        while (!ac.signal.aborted) {
          const seqBeforeAttempt = nextSinceSeq
          const runCursorBeforeAttempt = nextRunCursor
          try {
            // A shared runtime may be restarted by the GUI, a TUI, or
            // `kun runtime restart`. Re-resolve discovery before every SSE
            // reconnect so the stream follows the new URL/token while
            // retaining its sequence cursor.
            const latestSettings = await store.load()
            if (ac.signal.aborted) return
            const latestEnsured = await ensureRuntime(latestSettings)
            if (ac.signal.aborted) return
            const connectionSettings = latestEnsured ?? latestSettings
            const base = getRuntimeBaseUrlForSettings(connectionSettings)
            const headers: Record<string, string> = { Accept: 'text/event-stream' }
            runtimeAuthHeaders(connectionSettings).forEach((value, key) => {
              headers[key] = value
            })
            const path = request.scope === 'room-run'
              ? `/v1/rooms/${encodeURIComponent(request.roomId!)}/runs/${encodeURIComponent(request.runId!)}/events`
              : request.scope === 'rooms' ? '/v1/rooms/events' : kunThreadEventsPath(request.threadId)
            const url = new URL(`${base}${path}`)
            if (request.scope === 'room-run') {
              if (nextRunCursor) url.searchParams.set('cursor', nextRunCursor)
            } else url.searchParams.set('since_seq', String(nextSinceSeq))
            const requestHeaders = { ...headers }
            if (nextSinceSeq > 0) {
              requestHeaders['Last-Event-ID'] = String(nextSinceSeq)
            } else {
              delete requestHeaders['Last-Event-ID']
            }
            const res = await fetchSseWithStartTimeout(url, requestHeaders, ac.signal, SSE_START_TIMEOUT_MS)
            if (ac.signal.aborted || !res.ok || !res.body) {
              if (res.body) void cancelBody(res.body)
              if (ac.signal.aborted) return
              if (isFatalSseStatus(res.status)) {
                if (res.status === 404 && notFoundRetries < SSE_NOT_FOUND_RETRY_MAX) {
                  notFoundRetries += 1
                  const delayMs = SSE_NOT_FOUND_RETRY_BASE_MS * 2 ** (notFoundRetries - 1)
                  logError('sse', `SSE 404 for thread ${request.threadId}; retry ${notFoundRetries}/${SSE_NOT_FOUND_RETRY_MAX} in ${delayMs}ms`, {
                    streamId: id
                  })
                  await sleepWithAbort(delayMs, ac.signal)
                  continue
                }
                if (!sendTerminal('runtime:sse-error', { streamId: id, status: res.status, ...(res.status === 404 ? { threadMissing: true } : {}) })) {
                  ac.abort()
                  return
                }
                logError('sse', `SSE connection failed for thread ${request.threadId}`, {
                  status: res.status,
                  streamId: id
                })
                return
              }
              await sleepWithAbort(reconnectDelayMs, ac.signal)
              reconnectDelayMs = Math.min(reconnectDelayMs * 2, SSE_RECONNECT_MAX_MS)
              continue
            }
            reconnectDelayMs = SSE_RECONNECT_BASE_MS
            notFoundRetries = 0
            const reader = res.body.getReader()
            const scanner = new SseFrameScanner()

            let pendingEvents: Record<string, unknown>[] = []
            let pendingBytes = 0
            let coalesceTimer: ReturnType<typeof setTimeout> | null = null
            let flushChain: Promise<boolean> = Promise.resolve(true)

            const flushEvents = async (): Promise<boolean> => {
              if (ac.signal.aborted) {
                pendingEvents = []
                pendingBytes = 0
                return false
              }
              if (pendingEvents.length === 0) return true

              let batchMaxSeq = nextSinceSeq
              for (const event of pendingEvents) {
                if (typeof event.seq === 'number') {
                  batchMaxSeq = Math.max(batchMaxSeq, event.seq)
                } else if (
                  event.kind === 'replay_synchronized' &&
                  typeof event.cursor === 'number' &&
                  Number.isSafeInteger(event.cursor) &&
                  event.cursor >= 0
                ) {
                  batchMaxSeq = Math.max(batchMaxSeq, event.cursor)
                }
              }

              const batch = pendingEvents
              pendingEvents = []
              pendingBytes = 0
              const batchId = acknowledgedBatches ? randomUUID() : undefined
              // Sliding-window flow control: wait for a free slot before the
              // send so at most MAX_INFLIGHT_SSE_BATCHES batches are in
              // flight, then advance the reconnect cursor on send. ACK remains
              // the renderer's per-batch flow signal, but a busy renderer no
              // longer stalls the upstream read loop one batch at a time.
              if (batchId && !await ackWindow.waitForCapacity(ac.signal)) {
                if (ac.signal.aborted) return false
                throw new Error('sse renderer acknowledgement timeout')
              }
              if (ac.signal.aborted) return false
              if (!sendSseMessage(wc, 'runtime:sse-event', {
                streamId: id,
                events: batch,
                ...(batchId ? { batchId } : {})
              })) {
                ac.abort()
                return false
              }
              // A Remote hub overflow stops this stream synchronously inside
              // the send above. Registering the batch against an aborted
              // signal would leave a timer that later emits a stray
              // renderer_ack_timeout terminal for this stream id.
              if (ac.signal.aborted) return false
              if (batchId) {
                ackWindow.registerSentBatch({
                  batchId,
                  eventCount: batch.length,
                  signal: ac.signal
                })
              }
              // Advance on send: IPC delivery to a live renderer is reliable;
              // a dead renderer re-subscribes from its snapshot cursor, so no
              // event can be lost or duplicated across those paths.
              nextSinceSeq = batchMaxSeq
              if (request.scope === 'room-run') {
                const last = batch.at(-1)
                if (last && last.runId === request.runId && typeof last.cursor === 'string') nextRunCursor = last.cursor
              }
              return true
            }

            const clearCoalesceTimer = (): void => {
              if (coalesceTimer === null) return
              clearTimeout(coalesceTimer)
              coalesceTimer = null
            }

            // Every send runs through this chain so the read loop and the
            // coalescing timer never interleave batches: order is preserved and
            // ack-window registration still happens right after its own send.
            const flushPending = (): Promise<boolean> => {
              clearCoalesceTimer()
              const queued = flushChain.then(() => flushEvents())
              flushChain = queued.then(() => true, () => false)
              return queued
            }

            const armCoalesceTimer = (): void => {
              if (coalesceTimer !== null || pendingEvents.length === 0) return
              coalesceTimer = setTimeout(() => {
                coalesceTimer = null
                // A timer-driven flush is not awaited by the reader; a failure
                // here is an ack-timeout teardown that already aborted upstream.
                void flushPending().catch(() => {
                  ac.abort()
                })
              }, SSE_EVENT_COALESCE_MS)
            }

            const enqueueParsedEvent = async (block: string): Promise<boolean> => {
              const parsed = parseSseData(block)
              if (parsed === null) return true
              if (parsed.event === 'replay_reset_required' && !parsed.id) {
                const reset = parsed.data && typeof parsed.data === 'object'
                  ? parsed.data as { threadId?: unknown; floorSeq?: unknown }
                  : undefined
                if (
                  reset?.threadId !== request.threadId ||
                  typeof reset.floorSeq !== 'number' ||
                  !Number.isSafeInteger(reset.floorSeq) ||
                  reset.floorSeq < 0
                ) {
                  throw new Error('SSE server returned an invalid replay reset')
                }
                sendTerminal('runtime:sse-error', {
                  streamId: id,
                  code: 'replay_reset_required',
                  threadId: request.threadId,
                  floorSeq: reset.floorSeq,
                  message: 'Runtime event history was compacted; reload the thread snapshot.'
                })
                // Never reconnect this worker with the rejected cursor. The
                // renderer must replace its projection from /state first and
                // then create a fresh subscription at the snapshot high-water.
                ac.abort()
                return false
              }
              // Route-level SSE failures are control frames without an event
              // id. They must not be treated as normal runtime `error` events:
              // acknowledging one would retain the old cursor and reconnect
              // into the same corrupt/oversized record forever.
              if (parsed.event === 'error' && !parsed.id) {
                const message = parsed.data && typeof parsed.data === 'object'
                  ? (parsed.data as { message?: unknown }).message
                  : undefined
                throw Object.assign(
                  new Error(typeof message === 'string' ? message : 'SSE server replay error'),
                  { code: 'replay_stream_error' as const }
                )
              }
              const bytes = Buffer.byteLength(block, 'utf8')
              if (
                pendingEvents.length > 0 &&
                (pendingEvents.length >= MAX_SSE_BATCH_EVENTS || pendingBytes + bytes > MAX_SSE_BATCH_BYTES)
              ) {
                if (!await flushPending() || ac.signal.aborted) return false
              }
              pendingEvents.push(coerceSsePayload(parsed))
              pendingBytes += bytes
              if (pendingEvents.length >= MAX_SSE_BATCH_EVENTS || pendingBytes >= MAX_SSE_BATCH_BYTES) {
                return flushPending()
              }
              // Hold the batch briefly so adjacent chunks coalesce into one send.
              armCoalesceTimer()
              return true
            }

            // A quiet stream may be blocked in read() indefinitely. Cancel it
            // on abort, not just in finally after that read has completed.
            const onAbort = (): void => {
              clearCoalesceTimer()
              pendingEvents = []
              void cancelBody(reader)
            }
            ac.signal.addEventListener('abort', onAbort, { once: true })
            try {
              if (!sendSseMessage(wc, 'runtime:sse-open', { streamId: id })) {
                ac.abort()
                return
              }
              while (!ac.signal.aborted) {
                const { done, value } = await reader.read()
                if (ac.signal.aborted) return
                if (done) break
                for (const block of scanner.push(value)) {
                  if (!await enqueueParsedEvent(block) || ac.signal.aborted) return
                }
                // The coalescing timer (or a batch limit) owns the send; the
                // chain reports a failure from either path.
                if (!await flushChain) return
              }
              if (ac.signal.aborted) return
              const trailing = scanner.finish()
              if (trailing) {
                if (!await enqueueParsedEvent(trailing)) return
              }
              await flushPending()
            } finally {
              clearCoalesceTimer()
              // Deliver whatever the coalescing window still held before the
              // reader unwinds: a transient read error must not turn a
              // received-but-unsent batch into a replay. The stop/abort paths
              // drop the batch inside flushEvents and resume from the last
              // sent sequence, which is unchanged behaviour.
              try {
                await flushPending()
              } catch {
                // Undeliverable batch: the reconnect replays it from the last
                // sent sequence instead.
              }
              ac.signal.removeEventListener('abort', onAbort)
              if (!ac.signal.aborted) void cancelBody(reader)
              reader.releaseLock?.()
            }
            if (!ac.signal.aborted) {
              const madeProgress =
                nextSinceSeq !== seqBeforeAttempt || nextRunCursor !== runCursorBeforeAttempt
              if (madeProgress) {
                emptyEofBackoffMs = SSE_EMPTY_EOF_BACKOFF_BASE_MS
              } else {
                await sleepWithAbort(emptyEofBackoffMs, ac.signal)
                emptyEofBackoffMs = Math.min(emptyEofBackoffMs * 2, SSE_EMPTY_EOF_BACKOFF_MAX_MS)
              }
            }
          } catch (e) {
            if (ac.signal.aborted) {
              // Watchdog timeouts abort the subscription; do not convert that
              // teardown into an immediate in-process reconnect loop. The
              // renderer's existing SSE recovery path can resubscribe from its
              // durable snapshot cursor.
              return
            }
            const msg = e instanceof Error ? e.message : String(e)
            const errorCode = e && typeof e === 'object' && 'code' in e && (e as { code?: unknown }).code === 'replay_stream_error'
              ? ('replay_stream_error' as const)
              : undefined
            if (isTransientSseErrorMessage(msg)) {
              await sleepWithAbort(reconnectDelayMs, ac.signal)
              reconnectDelayMs = Math.min(reconnectDelayMs * 2, SSE_RECONNECT_MAX_MS)
              continue
            }
            if (!sendTerminal('runtime:sse-error', {
              streamId: id,
              message: msg,
              ...(errorCode ? { code: errorCode, threadId: request.threadId } : {})
            })) {
              ac.abort()
              return
            }
            logError('sse', `SSE stream error for thread ${request.threadId}`, { message: msg, streamId: id })
            return
          }
        }
      } finally {
        sendTerminal('runtime:sse-end', { streamId: id })
        ac.abort()
      }
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      logError('sse', `SSE worker crashed for thread ${request.threadId}`, {
        message,
        streamId: id
      })
    })

    return { streamId: id }
  })

  ipcMain.handle('runtime:sse:ack', async (event, args: unknown) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    const acknowledgement = sseAckPayloadSchema.parse(args)
    const state = sseOwners.get(event.sender)?.streams.get(acknowledgement.streamId)
    return state?.ackWindow.acknowledge(acknowledgement.batchId) ?? false
  })

  ipcMain.handle('runtime:sse:stop', async (event, streamId: unknown) => {
    assertTrustedWorkbenchSender(event, getMainWindow)
    const normalizedStreamId = streamIdSchema.parse(streamId)
    sseOwners.get(event.sender)?.streams.get(normalizedStreamId)?.controller.abort()
    return true
  })
}
