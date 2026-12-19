import { createHash, randomUUID } from 'node:crypto'
import * as zlib from 'node:zlib'
import type WebSocket from 'ws'
import { kunAgentTransfer, type ModelRequest } from '../../ports/model-client.js'
import type { CodexTransfer } from '../../contracts/model-request-trace.js'
import type { CompatModelClientConfig } from './compat-model-types.js'
import { normalizeModelStreamLimits, normalizeStreamIdleTimeoutMs } from './compat-model-support.js'
import { inspectCodexInput, type Continuation } from './codex-continuation.js'
import { openCodexSocket, sendCodexFrame } from './codex-socket.js'

const endpoint = 'https://chatgpt.com/backend-api/codex/responses'
const socketUrl = 'wss://chatgpt.com/backend-api/codex/responses'
const idleMs = 5 * 60_000
const maxIdle = 16

// A URL alone cannot distinguish a subscription from an API key or a
// restricted request that must stay on its original transport.
export function isCodexAgentRequest(config: CompatModelClientConfig, request: ModelRequest, url: string): boolean {
  return url === endpoint && config.presetSource === 'codex' &&
    (config.authType === 'oauth' || config.authType === 'subscription') &&
    typeof request[kunAgentTransfer] === 'function' && !!request.threadId &&
    request.trace?.purpose === 'assistant' && !request.gatewayRouting && !request.paperReadOnly &&
    !request.googleWorkspaceData && !request.routeTestId && !config.nonStreaming
}

// The ChatGPT subscription endpoint accepts zstd on HTTP. A full history
// can be megabytes after losing a socket. Keep the JSON used for admission,
// diagnostics and continuation checks unchanged. Never alter custom transports.
export async function compressCodexHttpBody(
  json: string, headers: Record<string, string>, metrics: CodexTransfer
): Promise<Buffer<ArrayBuffer> | undefined> {
  if (metrics.fullBytes < 64 * 1024 || typeof zlib.zstdCompress !== 'function' ||
      Object.keys(headers).some(key => /^(content-encoding|content-length|transfer-encoding)$/i.test(key)) ||
      /"type":"input_(image|audio|file)"/.test(json)) return
  try {
    const compressed = await new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
      zlib.zstdCompress(json, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 } },
        (error, bytes) => error ? reject(error) : resolve(bytes))
    })
    if (compressed.length < metrics.fullBytes) {
      metrics.sentBytes = compressed.length
      return compressed
    }
  } catch { /* Compression is optional. Send the original JSON once. */ }
}

type Slot = {
  previous?: Continuation
  socket?: WebSocket
  retryAt?: number
  timer?: ReturnType<typeof setTimeout>
}

type Observer = {
  websocket: boolean
  transportInterrupted: () => boolean
  frame: (event: Record<string, unknown>) => void
  finish: (success: boolean) => void
}

const observers = new WeakMap<ReadableStream<Uint8Array>, Observer>()
export function codexObserver(body: ReadableStream<Uint8Array>): Observer | undefined {
  return observers.get(body)
}

// Process-wide bound across client rebuilds. A slot belongs to exactly one
// client and thread. Checking it out removes the idle socket, so overlapping
// requests can never consume each other's frames or overwrite a newer chain.
const slots = new Map<string, Slot>()
function discard(slot: Slot | undefined): void {
  if (!slot) return
  clearTimeout(slot.timer)
  slot.socket?.terminate()
}

function checkout(key: string) {
  const old = slots.get(key)
  clearTimeout(old?.timer)
  slots.delete(key)
  const ticket: Slot = { retryAt: old?.retryAt }
  slots.set(key, ticket)
  if (slots.size > maxIdle) {
    const first = slots.keys().next().value!
    discard(slots.get(first))
    slots.delete(first)
  }
  return {
    old,
    cooldown() { ticket.retryAt = Date.now() + idleMs },
    save(previous?: Continuation, socket?: WebSocket) {
      if (slots.get(key) !== ticket) {
        socket?.terminate()
        return
      }
      if (!previous) {
        socket?.terminate()
        socket = undefined
        // Preserve a real fallback even if the HTTP attempt failed too.
        if (!ticket.retryAt || ticket.retryAt <= Date.now()) {
          slots.delete(key)
          return
        }
      }
      if (socket) ticket.retryAt = undefined
      ticket.previous = previous
      ticket.socket = socket
      ticket.timer = setTimeout(() => {
        if (slots.get(key) === ticket) slots.delete(key)
        discard(ticket)
      }, idleMs)
      ticket.timer.unref()
    }
  }
}

// Replace only Kun's standard HTTP beta header. Preserve the original
// headers for HTTP retries, including credential refresh and proxy policy.
function upgradeHeaders(headers: Record<string, string>): Record<string, string> | undefined {
  const values = new Headers(headers)
  const beta = values.get('openai-beta')
  if ((beta && beta !== 'responses=experimental') ||
      !values.get('chatgpt-account-id') || !/^Bearer .+/i.test(values.get('authorization') ?? '') ||
      [...values.keys()].some(key => /^(host|connection|upgrade|sec-websocket-.*)$/i.test(key))) return
  values.set('OpenAI-Beta', 'responses_websockets=2026-02-06')
  return Object.fromEntries(values)
}

export class CodexTransport {
  private readonly clientId = randomUUID()

  async prepare(config: CompatModelClientConfig, request: ModelRequest, url: string,
    headers: Record<string, string>, body: Record<string, unknown>, fullBytes: number,
    webSocketMode: 'initial' | 'reconnect' | 'disabled', fallbackReason?: string) {
    if (config.codexTransport === 'http' || !isCodexAgentRequest(config, request, url)) return
    const slot = checkout(this.clientId + '/' + request.threadId)
    const old = slot.old
    const scope = createHash('sha256').update(JSON.stringify([
      url, request.providerId, request.accountId, request.routeSelection, headers
    ])).digest('hex')
    let plan: ReturnType<typeof inspectCodexInput>
    try { plan = inspectCodexInput(body, scope, old?.previous) } catch {
      // Observation is optional. The original serialized HTTP request is valid.
      discard(old)
      slot.save()
      return
    }
    if (!plan) { discard(old); slot.save(); return }
    const metrics: CodexTransfer = {
      strategy: 'observe', reason: plan.reason, fullBytes, sentBytes: fullBytes,
      ...(plan.delta ? { incrementalBytes: Buffer.byteLength(plan.delta) } : {})
    }
    let socket: WebSocket | undefined
    let frame: string | undefined
    const wsHeaders = config.codexTransport === 'websocket' ? upgradeHeaders(headers) : undefined
    const direct = !!wsHeaders && !config.fetchImpl && !config.modelProxyUrl?.trim() &&
      process.env.NODE_USE_ENV_PROXY !== '1' && !process.execArgv.includes('--use-env-proxy') &&
      !process.env.NODE_OPTIONS?.includes('--use-env-proxy')
    if (config.codexTransport === 'websocket') {
      metrics.strategy = 'http-fallback'
      // A custom fetch or proxy can carry its own egress/credential policy.
      // Always keep those requests on their configured transport.
      if (webSocketMode === 'disabled') {
        metrics.reason = fallbackReason ?? 'retry'
        if (fallbackReason && !request.abortSignal.aborted) slot.cooldown()
      } else if (!direct || !wsHeaders) {
        metrics.reason = 'custom_transport'
      } else if (webSocketMode === 'initial' && Date.now() < (old?.retryAt ?? 0)) metrics.reason = 'cooldown'
      // Kun can insert an empty assistant message before a tool call. When
      // the old input still matches, keep the socket but start a full chain
      // so the provider sees that exact message in its original position.
      else if (webSocketMode === 'reconnect' || !old?.previous || plan.delta || plan.reason === 'output_changed') {
        // A retry must open a new session and resend the full request, even
        // if a concurrent request has populated this thread's idle slot.
        socket = webSocketMode === 'initial' && old?.socket?.readyState === 1 ? old.socket : undefined
        // Serialize before the asynchronous handshake so the exact snapshot
        // used for comparison is also the one submitted.
        const smaller = metrics.incrementalBytes !== undefined && metrics.incrementalBytes < fullBytes
        const delta = socket && smaller ? plan.delta : undefined
        const payload = delta ?? plan.full()
        if (!socket) {
          const start = performance.now()
          try {
            socket = await openCodexSocket(socketUrl, wsHeaders,
              normalizeModelStreamLimits(config.streamLimits).maxFrameBytes, request.abortSignal)
          } catch {
            // No inference was sent. Let the request loop retry the upgrade
            // before it opts into HTTP and starts the cooldown.
            metrics.reason = 'handshake_failed'
          }
          metrics.connectMs = Math.round(performance.now() - start)
        }
        if (socket) {
          frame = payload
          metrics.strategy = delta ? 'ws-delta' : 'ws-full'
          if (plan.delta && !delta) metrics.reason = smaller ? 'new_connection' : 'delta_larger'
          metrics.sentBytes = Buffer.byteLength(frame)
        }
      }
    }
    if (old?.socket !== socket) discard(old)
    // Even a response that cannot be represented exactly (e.g. a new
    // provider item type) may keep a healthy socket for a fresh full chain.
    let next: Continuation = plan.baseline
    let finished = false
    let observationFailed = false
    const output = plan.output
    const baseline = plan.baseline
    const finish = (success: boolean) => {
      if (finished) return
      finished = true
      slot.save(success && !request.abortSignal.aborted ? next : undefined, socket)
    }
    const connected = socket
    const payload = frame
    let interrupted = false
    return {
      metrics, finish,
      directHttp: direct && !connected,
      transportInterrupted: () => interrupted,
      socket: connected && payload && wsHeaders ? {
        url: socketUrl, headers: wsHeaders, text: payload,
        ready: () => connected.readyState === 1,
        send: (firstFrameMs: number) => sendCodexFrame(connected, payload, request.abortSignal,
          normalizeModelStreamLimits(config.streamLimits), normalizeStreamIdleTimeoutMs(config.streamIdleTimeoutMs),
          (transportInterrupted) => {
            interrupted = transportInterrupted === true
            // A transient disconnect can still recover on a fresh socket.
            // Only the HTTP fallback above should start cooldown in that case.
            if (!interrupted) slot.cooldown()
          }, firstFrameMs)
      } : undefined,
      observe(response: Response) {
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
          finish(false)
          return
        }
        observers.set(response.body, {
          websocket: !!connected,
          transportInterrupted: () => interrupted,
          frame(event) {
            if (finished || observationFailed) return
            try {
              const candidate = output.accept(event)
              if (event.type === 'response.completed') next = candidate ?? baseline
            } catch {
              // Drop the continuation proof, never the user's model response.
              next = baseline
              observationFailed = true
            }
          },
          finish
        })
      }
    }
  }
}
