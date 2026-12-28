import type WebSocket from 'ws'
import { createRequire } from 'node:module'
import type { Socket } from 'node:net'
import type { ModelStreamLimits } from './model-stream-resource-budget.js'

const refused = new WeakMap<Response, { code: string; retryWebSocket: boolean }>()
export const codexPreGenerationRefusal = (response: Response) => refused.get(response)

export function beforeGenerationRefusal(code: string): Response {
  const response = Response.json({ error: { code } }, { status: 400 })
  refused.set(response, { code, retryWebSocket: code !== 'unsupported_websocket' && code !== 'websocket_not_supported' })
  return response
}

const connections = new WeakMap<WebSocket, Socket>()

function closeBrokenSocket(this: WebSocket): void { this.terminate() }

// The pool expires idle connections. A ping protects long model waits from
// idle intermediaries without issuing another inference request.
function maintain(socket: WebSocket): void {
  const ping = setInterval(() => {
    if (socket.readyState === 1) socket.ping(undefined, undefined, error => {
      if (error) socket.terminate()
    })
  }, 25_000)
  ping.unref()
  socket.once('close', () => clearInterval(ping))
  // Late response frames must never become the next request's output.
  socket.on('message', data => {
    if (socket.listenerCount('message') !== 1) return
    // Rate-limit notices can also arrive between two generations.
    try {
      const { type } = JSON.parse(data.toString())
      if (type === 'codex.rate_limits' || type === 'rate_limits.updated') return
    } catch { /* discard an unusable connection */ }
    socket.terminate()
  })
}

export async function openCodexSocket(
  url: string, headers: Record<string, string>, maxPayload: number, signal: AbortSignal, handshakeTimeout = 4_000
): Promise<WebSocket> {
  // Start DNS/TCP before the caller hashes and serializes the request. Keep
  // ws off the startup path for other providers; import() would yield first.
  const { WebSocket: Client } = createRequire(import.meta.url)('ws') as typeof import('ws')
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const socket = new Client(url, {
      headers, maxPayload, followRedirects: false, handshakeTimeout,
      // Optional lossless framing for large full inputs. Never share a
      // compression dictionary across requests.
      perMessageDeflate: { clientNoContextTakeover: true, serverNoContextTakeover: true, threshold: 16_384 }
    })
    const cancel = () => socket.terminate()
    const cleanup = () => {
      signal.removeEventListener('abort', cancel)
      socket.off('close', failed)
      socket.off('error', failed)
    }
    const failed = () => {
      cleanup()
      reject(new Error('Codex WebSocket handshake unavailable'))
    }
    // Never surface a handshake body, URL parameters or raw socket errors.
    socket.on('error', closeBrokenSocket)
    socket.once('upgrade', response => { connections.set(socket, response.socket) })
    socket.once('error', failed)
    socket.once('close', failed)
    signal.addEventListener('abort', cancel, { once: true })
    socket.once('open', () => {
      cleanup()
      if (signal.aborted) { cancel(); reject(signal.reason); return }
      maintain(socket)
      resolve(socket)
    })
  })
}

// Adapt complete Responses JSON events to the same bounded decoder as HTTP.
// No tool is executed here. Only an explicit refusal before generation can
// authorize another attempt after dispatch.
export function sendCodexFrame(
  socket: WebSocket, text: string, signal: AbortSignal, limits: ModelStreamLimits, idleMs: number,
  onFailure: (transportInterrupted?: boolean) => void,
  firstFrameMs = idleMs
): Promise<Response> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    let started = false
    let ended = false
    let bytes = 0
    let frames = 0
    let responseId: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const stream = new ReadableStream<Uint8Array>({
      start(value) { controller = value },
      cancel() { dispose(false) }
    })
    function dispose(keep: boolean) {
      if (ended) return
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.off('message', receive)
      socket.off('close', closed)
      socket.off('error', errored)
      if (keep) connections.get(socket)?.unref()
      else socket.terminate()
    }
    function abort() {
      if (ended) return
      dispose(false)
      if (started) controller.error(signal.reason)
      else reject(signal.reason)
    }
    function closed(code: number) {
      // A close before the terminal event is recoverable only for connection
      // loss, normal shutdown, or a transient upstream failure, not policy/protocol errors.
      fail([1000, 1001, 1005, 1006, 1011, 1012, 1013, 1014].includes(code))
    }
    function errored(error: NodeJS.ErrnoException) {
      fail(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNABORTED', 'ENETRESET'].includes(error.code ?? ''))
    }
    function fail(transportInterrupted = false) {
      if (ended) return
      dispose(false)
      onFailure(transportInterrupted)
      const error = new Error('Codex WebSocket interrupted after dispatch. Check the turn before retrying.')
      if (started) controller.error(error)
      else reject(error)
    }
    function armTimeout(timeoutMs = idleMs) {
      clearTimeout(timer)
      if (timeoutMs > 0 && timeoutMs <= 2_147_483_647) {
        timer = setTimeout(() => fail(true), timeoutMs)
        timer.unref?.()
      }
    }
    function message(data: WebSocket.RawData, binary: boolean) {
      if (ended) return
      if (binary || !Buffer.isBuffer(data) || data.length > limits.maxFrameBytes) return fail()
      bytes += data.length
      frames++
      if (bytes > limits.maxTotalBytes || frames > limits.maxFrames) return fail()
      let frame: Record<string, unknown>
      try { frame = JSON.parse(data.toString('utf8')) } catch { return fail() }
      if (!frame || typeof frame.type !== 'string') return fail()
      if (frame.type === 'codex.rate_limits' || frame.type === 'rate_limits.updated') return
      const response = frame.response as Record<string, unknown> | undefined
      const id = response?.id ?? frame.response_id
      if (id !== undefined) {
        if (typeof id !== 'string' || !id || (responseId && id !== responseId)) return fail()
        responseId = id
      }
      if ((frame.type === 'error' || frame.type === 'response.failed') && !started) {
        const error = (frame.error ?? response?.error) as Record<string, unknown> | undefined
        const code = error?.code ?? frame.code
        const status = frame.status ?? frame.status_code
        if (code === 'previous_response_not_found' || code === 'websocket_connection_limit_reached' ||
            code === 'unsupported_websocket' || code === 'websocket_not_supported') {
          dispose(false)
          resolve(beforeGenerationRefusal(String(code)))
          return
        }
        if (status === 401 || status === 403 || status === 429) {
          dispose(false)
          onFailure()
          resolve(Response.json(frame, { status }))
          return
        }
      }
      if (frame.type === 'response.done') frame.type = 'response.completed'
      if (frame.type === 'response.incomplete' ||
          (frame.type === 'response.completed' && (!response || !responseId ||
            (response.status !== undefined && response.status !== 'completed') || response.error))) {
        // Never release a buffered tool call from an incomplete response.
        frame = { type: 'error', error: { code: 'codex_websocket_incomplete', message: 'Incomplete Codex response' } }
      }
      if (!started) {
        started = true
        resolve(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }))
      }
      controller.enqueue(Buffer.from('data: ' + JSON.stringify(frame) + '\n\n'))
      if (frame.type === 'response.completed' || frame.type === 'response.failed' || frame.type === 'error') {
        const keep = frame.type === 'response.completed'
        dispose(keep)
        controller.close()
        if (!keep) onFailure()
      } else armTimeout()
    }
    function receive(data: WebSocket.RawData, binary: boolean) {
      // A malformed or deeply nested provider frame must stay inside this request.
      try { message(data, binary) } catch { fail() }
    }
    connections.get(socket)?.ref()
    socket.on('message', receive)
    socket.once('close', closed)
    socket.once('error', errored)
    signal.addEventListener('abort', abort, { once: true })
    armTimeout(firstFrameMs)
    try { socket.send(text, error => { if (error) errored(error) }) } catch { fail() }
  })
}
