import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { Router } from './router.js'
import { dispatchRequest } from './http-server.js'
import type { KgwRequestGuard } from './kgw-token-guard.js'
import { isLoopbackHost } from './loopback-host.js'
import type { FaultInjectionController } from '../services/fault-injection-controller.js'

const ALLOWED_LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])
const MUTATING_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export type NodeHttpServerHandle = {
  server: Server
  host: string
  port: number
  close(): Promise<void>
}

export async function startNodeHttpServer(input: {
  router: Router
  host: string
  port: number
  faultInjection?: FaultInjectionController
  /** Pre-dispatch credential fence (kgw_ harness tokens) run before routing. */
  requestGuard?: KgwRequestGuard
  /** Optional context wrapper applied around each incoming HTTP request. */
  wrapRequest?: <T>(fn: () => T) => T
}): Promise<NodeHttpServerHandle> {
  const activeRequests = new Set<Promise<void>>()
  let boundPort = input.port
  const server = createServer((request, response) => {
    const run = () => handleNodeRequest(
      input.router,
      request,
      response,
      { host: input.host, port: boundPort },
      input.faultInjection,
      input.requestGuard
    )
    const active = (input.wrapRequest ? input.wrapRequest(run) : run())
      .finally(() => activeRequests.delete(active))
    activeRequests.add(active)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(input.port, input.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : input.port
  boundPort = port
  return {
    server,
    host: input.host,
    port,
    close: async () => {
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
      // SSE connections are intentionally long lived. Force-close active
      // sockets during shutdown so they cannot hold the HTTP server open.
      server.closeAllConnections?.()
      await closed
      await Promise.allSettled([...activeRequests])
    }
  }
}

async function handleNodeRequest(
  router: Router,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  bind: { host: string; port: number },
  faultInjection?: FaultInjectionController,
  requestGuard?: KgwRequestGuard
): Promise<void> {
  try {
    const validated = validateIncomingHostAndOrigin(incoming, bind)
    if (!validated.ok) {
      sendJsonError(outgoing, validated.status, validated.code, validated.message)
      return
    }
    const timeout = await faultInjection?.activate('http-timeout')
    if (timeout) {
      sendInjectedResponse(outgoing, 504, { code: 'fault_injected', kind: timeout.kind })
      return
    }
    const rateLimit = await faultInjection?.activate('http-429')
    if (rateLimit) {
      outgoing.setHeader('retry-after', '1')
      sendInjectedResponse(outgoing, 429, { code: 'fault_injected', kind: rateLimit.kind })
      return
    }
    const invalidJson = await faultInjection?.activate('invalid-json')
    if (invalidJson) {
      outgoing.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      outgoing.end('{"fault_injected":')
      return
    }
    const adapted = toFetchRequest(incoming, outgoing, validated.url)
    try {
      const response = await dispatchRequest(router, adapted.request, requestGuard)
      await writeFetchResponse(outgoing, response, faultInjection)
    } finally {
      adapted.dispose()
    }
  } catch (error) {
    // A streaming body can fail after status/headers were already written, or
    // the peer can disconnect while the response is draining. Sending a
    // second 500 response would throw ERR_HTTP_HEADERS_SENT and crash a
    // detached Runtime/Manager. Close only that socket once the response has
    // started; there is no valid HTTP response left to replace it with.
    if (outgoing.headersSent || outgoing.writableEnded || outgoing.destroyed) {
      if (!outgoing.writableEnded && !outgoing.destroyed) outgoing.destroy()
      return
    }
    console.error('[kun-http] unexpected request failure', {
      method: incoming.method ?? 'GET',
      pathname: safeRequestPathname(incoming.url),
      error: summarizeRequestError(error)
    })
    const body = JSON.stringify({
      code: 'internal_error',
      message: 'Internal server error.'
    })
    outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
    outgoing.end(body)
  }
}

function safeRequestPathname(value: string | undefined): string {
  try {
    return new URL(value ?? '/', 'http://127.0.0.1').pathname.slice(0, 2_048)
  } catch {
    return '/'
  }
}

function summarizeRequestError(error: unknown): { name: string; message: string; code?: string } {
  if (!(error instanceof Error)) {
    return { name: 'Error', message: String(error).slice(0, 2_048) }
  }
  const code = String((error as NodeJS.ErrnoException).code ?? '').trim()
  return {
    name: error.name,
    message: error.message.slice(0, 2_048),
    ...(code ? { code: code.slice(0, 128) } : {})
  }
}

function sendInjectedResponse(outgoing: ServerResponse, status: number, body: unknown): void {
  outgoing.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  outgoing.end(JSON.stringify(body))
}

function sendJsonError(
  outgoing: ServerResponse,
  status: number,
  code: 'validation_error' | 'forbidden',
  message: string
): void {
  outgoing.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  outgoing.end(JSON.stringify({ code, message }))
}

function containsAsciiControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isIpv4MappedLoopbackHostname(canonicalHostname: string): boolean {
  return /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/u.test(canonicalHostname)
}

function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  return (
    normalized === 'localhost' ||
    isLoopbackHost(normalized) ||
    isIpv4MappedLoopbackHostname(normalizedUrlHostname(normalized))
  )
}

function normalizedUrlHostname(host: string): string {
  const trimmed = host.trim().toLowerCase()
  const bracketed = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed
  try {
    return new URL(`http://${bracketed}`).hostname.toLowerCase()
  } catch {
    return bracketed
  }
}

function isAllowedLoopbackHostname(hostname: string, bindHost: string): boolean {
  const normalized = normalizedUrlHostname(hostname)
  if (ALLOWED_LOOPBACK_HOSTNAMES.has(normalized)) return true
  const bindNormalized = normalizedUrlHostname(bindHost)
  return isLoopbackBindHost(bindHost) && normalized === bindNormalized
}

function defaultBindHostHeader(bind: { host: string; port: number }): { host: string; hostname: string } {
  const hostname = bind.host.trim() ? normalizedUrlHostname(bind.host) : '127.0.0.1'
  const effectiveHostname = hostname === '0.0.0.0' || hostname === '[::]' ? '127.0.0.1' : hostname
  return {
    host: bind.port > 0 ? `${effectiveHostname}:${bind.port}` : effectiveHostname,
    hostname: effectiveHostname
  }
}

function parseHostHeader(
  raw: string | string[] | undefined,
  bind: { host: string; port: number }
): { host: string; hostname: string } | null {
  if (raw === undefined) return defaultBindHostHeader(bind)
  if (Array.isArray(raw)) return null
  const trimmed = raw.trim()
  if (!trimmed || /[\s/@\\?#,]/u.test(trimmed) || containsAsciiControl(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(`http://${trimmed}`)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return null
  }
  const canonicalHostname = parsed.hostname.toLowerCase()
  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']')
    if (closeBracket <= 1) return null
    const portSuffix = trimmed.slice(closeBracket + 1)
    const expectedPortSuffix = parsed.port ? `:${parsed.port}` : (portSuffix === ':80' ? ':80' : '')
    if (portSuffix !== expectedPortSuffix) return null
    const canonicalHost = portSuffix === ':80' ? `${canonicalHostname}:80` : parsed.host.toLowerCase()
    return { host: canonicalHost, hostname: canonicalHostname }
  }
  const expected = parsed.port
    ? parsed.host
    : trimmed.endsWith(':80')
      ? `${parsed.hostname}:80`
      : parsed.host
  if (expected.toLowerCase() !== trimmed.toLowerCase()) return null
  return { host: trimmed, hostname: canonicalHostname }
}

function isAllowedMutatingOrigin(
  rawOrigin: string | string[],
  parsedHost: { host: string; hostname: string },
  bindHost: string,
  loopbackBound: boolean
): boolean {
  if (Array.isArray(rawOrigin)) return false
  const origin = rawOrigin.trim()
  if (!origin || origin.toLowerCase() === 'null') return false
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (parsed.origin !== origin) return false
  if (isAllowedLoopbackHostname(parsed.hostname, bindHost)) return true
  if (loopbackBound) return false
  return parsed.host.toLowerCase() === parsedHost.host.toLowerCase()
}

function validateIncomingHostAndOrigin(
  incoming: IncomingMessage,
  bind: { host: string; port: number }
):
  | { ok: true; url: string }
  | { ok: false; status: 400 | 403; code: 'validation_error' | 'forbidden'; message: string } {
  const parsedHost = parseHostHeader(incoming.headers.host, bind)
  if (!parsedHost) {
    return { ok: false, status: 400, code: 'validation_error', message: 'Invalid Host header.' }
  }
  const loopbackBound = isLoopbackBindHost(bind.host)
  if (loopbackBound && !isAllowedLoopbackHostname(parsedHost.hostname, bind.host)) {
    return { ok: false, status: 403, code: 'forbidden', message: 'Host header is not allowed.' }
  }
  const method = (incoming.method ?? 'GET').toUpperCase()
  const rawOrigin = incoming.headers.origin
  if (
    MUTATING_HTTP_METHODS.has(method)
    && rawOrigin !== undefined
    && !isAllowedMutatingOrigin(rawOrigin, parsedHost, bind.host, loopbackBound)
  ) {
    return { ok: false, status: 403, code: 'forbidden', message: 'Origin is not allowed.' }
  }
  const rawTarget = incoming.url ?? '/'
  if (!rawTarget.startsWith('/')) {
    return { ok: false, status: 400, code: 'validation_error', message: 'Invalid request target.' }
  }
  const url = `http://${parsedHost.host}${rawTarget}`
  try {
    new URL(url)
  } catch {
    return { ok: false, status: 400, code: 'validation_error', message: 'Invalid request target.' }
  }
  return { ok: true, url }
}

function toFetchRequest(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  url: string
): {
  request: Request
  dispose(): void
} {
  const method = incoming.method ?? 'GET'
  const headers = new Headers()
  for (const [key, raw] of Object.entries(incoming.headers)) {
    if (raw == null) continue
    if (Array.isArray(raw)) {
      for (const value of raw) headers.append(key, value)
    } else {
      headers.set(key, raw)
    }
  }
  // This value is derived from the socket and deliberately overwrites any
  // client-supplied header. Runtime lifecycle routes use it to stay local-only.
  headers.set('x-kun-remote-address', incoming.socket.remoteAddress ?? '')
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const abort = new AbortController()
  const abortRequest = () => abort.abort()
  incoming.once('aborted', abortRequest)
  incoming.once('error', abortRequest)
  outgoing.once('close', abortRequest)
  outgoing.once('error', abortRequest)
  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    signal: abort.signal
  }
  if (hasBody) {
    init.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>
    init.duplex = 'half'
  }
  return {
    request: new Request(url, init),
    dispose: () => {
      incoming.off('aborted', abortRequest)
      incoming.off('error', abortRequest)
      outgoing.off('close', abortRequest)
      outgoing.off('error', abortRequest)
    }
  }
}

/**
 * The client may leave before a slow handler returns its response; the
 * 'close' event has then already fired, and waiting for it or for 'drain'
 * would hold the request open for good.
 */
function clientGone(outgoing: ServerResponse): boolean {
  return outgoing.destroyed || (outgoing as { closed?: boolean }).closed === true || outgoing.socket?.destroyed === true
}

async function writeFetchResponse(
  outgoing: ServerResponse,
  response: Response,
  faultInjection?: FaultInjectionController
): Promise<void> {
  if (clientGone(outgoing)) {
    // Cancelling the body runs the handler's own cancellation (upstream abort, lease release).
    await response.body?.cancel().catch(() => undefined)
    return
  }
  outgoing.statusCode = response.status
  response.headers.forEach((value, key) => {
    outgoing.setHeader(key, value)
  })
  if (!response.body) {
    outgoing.end()
    return
  }
  const isSse = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream') === true
  if (isSse) outgoing.flushHeaders()
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await readResponseChunk(reader, outgoing)
      if (done) break
      if (value && !outgoing.write(Buffer.from(value))) {
        await waitForDrain(outgoing)
      }
      if (isSse && await faultInjection?.activate('sse-disconnect')) {
        outgoing.destroy()
        return
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    if (!outgoing.writableEnded && !outgoing.destroyed) outgoing.end()
    reader.releaseLock()
  }
}

function readResponseChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  outgoing: ServerResponse
): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      outgoing.off('close', onClose)
      outgoing.off('error', onError)
    }
    const finish = (result: ReadableStreamReadResult<Uint8Array>) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onClose = () => {
      void reader.cancel().catch(() => undefined)
      finish({ done: true, value: undefined })
    }
    const onError = (error: Error) => fail(error)
    outgoing.once('close', onClose)
    outgoing.once('error', onError)
    if (clientGone(outgoing)) { onClose(); return }
    void reader.read().then(finish, fail)
  })
}

function waitForDrain(outgoing: ServerResponse): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      outgoing.off('drain', onDrain)
      outgoing.off('close', onClose)
      outgoing.off('error', onError)
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const onClose = () => {
      cleanup()
      reject(new Error('client connection closed before response drain'))
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    outgoing.once('drain', onDrain)
    outgoing.once('close', onClose)
    outgoing.once('error', onError)
    if (clientGone(outgoing)) onClose()
  })
}
