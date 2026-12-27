import { createHash, randomUUID } from 'node:crypto'
import * as zlib from 'node:zlib'
import { Agent } from 'undici'
import type WebSocket from 'ws'
import { kunAgentTransfer, type ModelRequest } from '../../ports/model-client.js'
import type { CodexTransfer } from '../../contracts/model-request-trace.js'
import type { CompatModelClientConfig } from './compat-model-types.js'
import { normalizeModelStreamLimits, normalizeStreamIdleTimeoutMs } from './compat-model-support.js'
import { inspectCodexInput, supportsCodexInput, type Continuation } from './codex-continuation.js'
import { openCodexSocket, sendCodexFrame } from './codex-socket.js'

const endpoint = 'https://chatgpt.com/backend-api/codex/responses'
const socketUrl = 'wss://chatgpt.com/backend-api/codex/responses'
const idleMs = 5 * 60_000
const maxIdle = 16
const autoHandshakeMs = 10_000

let httpDispatcher: Agent | undefined
// Slow links can need well over ten seconds for TLS. The request deadline and
// the stream idle timer own the later waits, so undici must not cut them short.
export function codexHttpDispatcher(): Agent {
  return httpDispatcher ??= new Agent({
    connect: { timeout: 20_000 }, keepAliveTimeout: 30_000, headersTimeout: 0, bodyTimeout: 0
  })
}

// A URL alone cannot distinguish a subscription from an API key or a
// restricted request that must stay on its original transport.
export function isCodexSubscription(config: CompatModelClientConfig, url: string): boolean {
  return url === endpoint && config.presetSource === 'codex' && !config.nonStreaming &&
    (config.authType === 'oauth' || config.authType === 'subscription')
}

export function isCodexAgentRequest(config: CompatModelClientConfig, request: ModelRequest, url: string): boolean {
  return isCodexSubscription(config, url) && typeof request[kunAgentTransfer] === 'function' && !!request.threadId &&
    request.trace?.purpose === 'assistant' && !request.gatewayRouting && !request.paperReadOnly &&
    !request.googleWorkspaceData && !request.privateModelUtility && !request.routeTestId &&
    !request.disableHttpRecovery && !request.fim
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
  const start = performance.now()
  try {
    const compressed = await new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
      zlib.zstdCompress(json, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 } },
        (error, bytes) => error ? reject(error) : resolve(bytes))
    })
    if (compressed.length < metrics.fullBytes) {
      metrics.sentBytes = compressed.length
      return compressed
    }
  } catch { /* Compression is optional. Send the original JSON once. */ } finally {
    metrics.compressMs = Math.round(performance.now() - start)
  }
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
function upgradeHeaders(config: CompatModelClientConfig, headers: Record<string, string>): Record<string, string> | undefined {
  if (config.fetchImpl || config.modelProxyUrl?.trim() || process.env.NODE_USE_ENV_PROXY === '1' ||
      process.execArgv.includes('--use-env-proxy') || process.env.NODE_OPTIONS?.includes('--use-env-proxy')) return
  const values = new Headers(headers)
  const beta = values.get('openai-beta')
  if ((beta && beta !== 'responses=experimental') ||
      !values.get('chatgpt-account-id') || !/^Bearer .+/i.test(values.get('authorization') ?? '') ||
      [...values.keys()].some(key => /^(host|connection|upgrade|sec-websocket-.*|content-encoding|content-length|transfer-encoding)$/i.test(key))) return
  values.set('OpenAI-Beta', 'responses_websockets=2026-02-06')
  return Object.fromEntries(values)
}

// A credential lease can mint a different session_id on every refresh. Route
// each Kun conversation independently, without exposing the raw local identity.
// The full credentials and settings are still checked separately for reuse.
function sessionId(request: ModelRequest, account: string): string {
  const id = createHash('sha256').update(JSON.stringify([
    'kun:codex', request.providerId, request.accountId, account, request.routeSelection, request.threadId
  ])).digest('hex')
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-8${id.slice(13, 16)}-a${id.slice(17, 20)}-${id.slice(20, 32)}`
}

type Transfer = {
  metrics: CodexTransfer
  directHttp: boolean
  finish(success: boolean): void
  observe(response: Response): void
  transportInterrupted(): boolean
  socket?: {
    url: string
    headers: Record<string, string>
    text: string
    ready(): boolean
    send(firstFrameMs: number): Promise<Response>
  }
}

export class CodexTransport {
  private readonly clientId = randomUUID()

  async prepare(config: CompatModelClientConfig, request: ModelRequest, url: string,
    headers: Record<string, string>, body: Record<string, unknown>,
    webSocketMode: 'initial' | 'reconnect' | 'disabled', fallbackReason?: string,
    headersUntil = Infinity): Promise<Transfer | undefined> {
    if (!isCodexAgentRequest(config, request, url) || !supportsCodexInput(body) || request.abortSignal.aborted) return
    const mode = config.codexTransport ?? 'auto'
    const start = performance.now()
    const wsHeaders = upgradeHeaders(config, headers)
    const partition = wsHeaders && sessionId(request, wsHeaders['chatgpt-account-id'])
    if (wsHeaders && partition && !Object.keys(config.customHeaders ?? {}).some(key => key.toLowerCase() === 'session_id')) {
      // The caller supplies a private header copy for this attempt, including
      // the HTTP fallback. Never modify the provider's credential material.
      headers.session_id = wsHeaders.session_id = partition
    }
    // Explicit HTTP skips the continuation hash and output tracker altogether.
    if (mode === 'http' || (!wsHeaders && mode !== 'observe')) {
      return {
        metrics: { strategy: mode === 'http' ? 'http' : 'http-fallback',
          reason: wsHeaders ? 'configured' : 'custom_transport', fullBytes: 0, sentBytes: 0 },
        directHttp: !!wsHeaders, finish() {}, observe() {}, transportInterrupted: () => false
      }
    }
    // Keep the same bounded slot table, but don't let one failed auto upgrade
    // suppress other accounts or routes in a thread (even with custom session_id).
    const slot = checkout(this.clientId + '/' + (mode === 'auto' ? partition : request.threadId))
    const old = slot.old
    const cooldown = webSocketMode === 'initial' && Date.now() < (old?.retryAt ?? 0)
    const mayConnect = mode !== 'observe' && wsHeaders && webSocketMode !== 'disabled' && !cooldown
    // Begin the authenticated upgrade after provider, scope and attempt checks,
    // overlapping it with prefix verification and frame construction. This
    // never sends response.create; wire admission still owns that boundary.
    let attemptedUpgrade = false
    const connect = () => {
      const remaining = headersUntil - Date.now()
      const timeout = Math.min(mode === 'auto' ? autoHandshakeMs : 4_000, Math.floor(remaining / 2))
      if (!wsHeaders || timeout <= 0) return Promise.resolve(undefined)
      attemptedUpgrade = true
      return openCodexSocket(socketUrl, wsHeaders, normalizeModelStreamLimits(config.streamLimits).maxFrameBytes,
        request.abortSignal, timeout).catch(() => undefined)
    }
    const warm = mayConnect && (webSocketMode === 'reconnect' || !old?.previous) ? connect() : undefined
    let plan: ReturnType<typeof inspectCodexInput>
    let frame: string | undefined
    let socket: WebSocket | undefined
    let metrics: CodexTransfer
    try {
      const scope = createHash('sha256').update(JSON.stringify([
        url, request.providerId, request.accountId, request.routeSelection, headers
      ])).digest('hex')
      plan = inspectCodexInput(body, scope, old?.previous)
      if (!plan) throw new Error('Unsupported Codex request')
      const { fullBytes } = plan
      metrics = {
        strategy: mode === 'observe' ? 'observe' : 'http-fallback', reason: plan.reason, fullBytes, sentBytes: fullBytes,
        ...(plan.delta ? { incrementalBytes: Buffer.byteLength(plan.delta) } : {})
      }
      if (webSocketMode === 'disabled') {
        metrics.reason = fallbackReason ?? 'retry'
        if (fallbackReason && !request.abortSignal.aborted) slot.cooldown()
      } else if (cooldown) metrics.reason = 'cooldown'
      else if (mayConnect && (warm || plan.delta || plan.reason === 'output_changed')) {
        // Never use a continuation on a replacement socket, even when the
        // previous input is exact. Drift in history or scope stays on HTTP.
        socket = !warm && old?.socket?.readyState === 1 ? old.socket : undefined
        const smaller = metrics.incrementalBytes !== undefined && metrics.incrementalBytes < fullBytes
        const delta = socket && smaller ? plan.delta : undefined
        const payload = delta ?? plan.full()
        metrics.prepareMs = Math.round(performance.now() - start)
        if (!socket) {
          const connecting = warm ? start : performance.now()
          socket = await (warm ?? connect())
          metrics.connectMs = Math.round(performance.now() - connecting)
        }
        if (socket) {
          frame = payload
          metrics.strategy = delta ? 'ws-delta' : 'ws-full'
          if (plan.delta && !delta) metrics.reason = smaller ? 'new_connection' : 'delta_larger'
          metrics.sentBytes = Buffer.byteLength(frame)
        } else {
          metrics.reason = 'handshake_failed'
          // Auto is opportunistic: send HTTP within this same admitted
          // attempt, not after five reconnect backoffs. No inference was sent.
          if (mode === 'auto' && attemptedUpgrade && !request.abortSignal.aborted) slot.cooldown()
        }
      }
    } catch {
      // A failed observation must not strand a warming socket or an idle slot.
      void warm?.then(connected => connected?.terminate())
      discard(old)
      slot.save()
      return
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
      directHttp: mode !== 'observe' && !!wsHeaders && !connected,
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
