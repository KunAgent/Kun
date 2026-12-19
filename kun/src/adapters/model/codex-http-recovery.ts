import type { CompatPostResult } from './compat-model-types.js'
import { modelPayloadError, modelPayloadFailure, readStreamChunk } from './compat-model-support.js'
import { retryAfterHeaderMs } from './failure-reason.js'

const eventStream = 'text/event-stream'
const probeTypes = new Set(['missing', 'text/plain', 'application/octet-stream', 'application/json', 'application/problem+json'])
const sseFields = [':', 'data:', 'event:', 'id:', 'retry:']
// Only public, known protocol codes may leave the probe. Both the provider's
// message and arbitrary code/header values can contain credentials or prompts.
const publicCodes = new Set([
  'usage_limit_reached', 'insufficient_quota', 'rate_limit_exceeded', 'server_is_overloaded',
  'invalid_api_key', 'invalid_token', 'token_expired', 'invalid_request_error', 'model_not_found'
])

type Probe = 'sse' | 'html' | 'empty' | 'invalid' | 'timeout' | 'read_error' | { message: string; code?: string }

/** Only ambiguous MIME types need a peek. Keep the original branch for the
 * normal SSE decoder (including its byte limits and terminal-event guard). */
async function probeBody(response: Response, signal: AbortSignal, limit: number, idleMs: number): Promise<Probe> {
  const reader = response.clone().body!.getReader()
  const decoder = new TextDecoder()
  const deadline = Date.now() + Math.min(idleMs || 30_000, 30_000)
  let text = ''
  try {
    while (!signal.aborted) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return 'timeout'
      const read = await readStreamChunk(reader, signal, remaining)
      if (read.kind === 'timeout') return 'timeout'
      if (read.kind !== 'chunk') return 'read_error'
      if (read.done) {
        text += decoder.decode()
        if (!text.trim()) return 'empty'
        // JSON is diagnostic only. A tool call is never a substitute for a
        // completed Responses event, even in an otherwise valid JSON body.
        try {
          const value: unknown = JSON.parse(text)
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            return modelPayloadError(value as Record<string, unknown>) ?? 'invalid'
          }
        } catch { /* Never expose the parser's input excerpt. */ }
        return 'invalid'
      }
      if (!read.value?.length) continue
      text += decoder.decode(read.value.subarray(0, limit), { stream: true })
      limit -= read.value.length
      const start = text.trimStart()
      if (sseFields.some(field => start.startsWith(field))) return 'sse'
      if (start.startsWith('<')) return 'html'
      if (limit <= 0 || (!start.startsWith('{') && !sseFields.some(field => field.startsWith(start)))) return 'invalid'
    }
    return 'read_error'
  } finally {
    // The clone's cancellation can wait for the decoder to finish the other branch.
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** Called once, after tracing the wire headers, for either WS recovery path. */
export async function codexHttpRecoveryResponse(
  response: Response, reason: string, signal: AbortSignal, maxBytes: number, idleMs: number
): Promise<CompatPostResult> {
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() || 'missing'
  const contentType = probeTypes.has(type) || type === eventStream || type === 'text/html' ? type : 'other'
  const probe = !response.body ? 'empty' : type === eventStream ? 'sse' : type === 'text/html' ? 'html'
    : probeTypes.has(type) ? await probeBody(response, signal, Math.min(16_384, maxBytes), idleMs) : 'invalid'
  if (probe === 'sse' && !signal.aborted) {
    // Do not mutate immutable fetch headers. Both the continuation observer
    // and the decoder must see the same stream, never the generic JSON path.
    if (response.headers.get('content-type') === eventStream) return { kind: 'response', response }
    const headers = new Headers(response.headers)
    headers.set('content-type', eventStream)
    return { kind: 'response', response: new Response(response.body, { status: response.status, headers }) }
  }
  void response.body?.cancel().catch(() => {})
  const provider = typeof probe === 'object' ? modelPayloadFailure(probe) : undefined
  const providerCode = provider?.providerCode && publicCodes.has(provider.providerCode) ? provider.providerCode : undefined
  const retryAfterMs = retryAfterHeaderMs(response.headers.get('retry-after'))
  const category = probe === 'timeout' ? 'timeout' : probe === 'read_error' ? 'network'
    : provider && provider.category !== 'unknown' ? provider.category : 'unavailable'
  const detail = provider ? `reported a provider error (${providerCode ?? category})`
    : probe === 'html' ? 'returned HTML instead of an event stream; check the network or proxy'
    : probe === 'empty' ? 'returned an empty response'
    : probe === 'timeout' ? 'timed out while checking the response'
    : probe === 'read_error' ? 'could not read the response'
    : 'did not return a valid event stream'
  return {
    kind: 'error', code: provider ? 'codex_http_recovery_provider_error' : 'codex_http_recovery_invalid_response',
    message: `ChatGPT HTTP recovery ${detail} (HTTP ${response.status}, Content-Type: ${contentType}, WebSocket: ${reason}).`,
    failure: {
      category, reason: provider?.reason ?? 'other', responseReceived: true, httpStatus: response.status,
      responseContentType: contentType, firstStreamFailure: { code: reason, message: `ChatGPT WebSocket: ${reason}` },
      ...(providerCode ? { providerCode } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      // An ambiguous 2xx may have generated output already. Do not submit again.
      failoverAllowed: false
    }
  }
}
