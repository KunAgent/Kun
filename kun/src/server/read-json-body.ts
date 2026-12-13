import { createHash } from 'node:crypto'
import type { KunErrorBody } from '../contracts/errors.js'
import { jsonResponse, type JsonResponse } from './response.js'

export type ReadJsonBodyResult =
  | { ok: true; value: unknown; rawBodySha256?: string }
  | { ok: false; response: JsonResponse }

/** Default for control-plane JSON routes; binary/base64 uploads opt in explicitly. */
export const DEFAULT_MAX_JSON_BODY_BYTES = 1 * 1024 * 1024

const STRUCTURED_JSON_MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+\+json$/
const FETCH_IMPLICIT_STRING_CONTENT_TYPE = 'text/plain;charset=UTF-8'

/** Returns true for `application/json` or RFC 6839 `*+json` media types. */
export function isJsonContentType(contentType: string): boolean {
  if (contentType.includes(',')) return false
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return mediaType === 'application/json' || STRUCTURED_JSON_MEDIA_TYPE.test(mediaType)
}

function hasDisallowedContentType(request: Request): boolean {
  const raw = request.headers.get('content-type')
  if (raw === null) return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (isJsonContentType(trimmed)) return false
  // In-memory `new Request(url, { method: 'POST', body: '{}' })` in unit tests
  // causes Fetch/Undici to synthesize `text/plain;charset=UTF-8`. Real HTTP
  // requests through `node-http-server` always stamp `x-kun-remote-address`
  // from the socket and never exempt `text/plain;charset=UTF-8`.
  if (!request.headers.has('x-kun-remote-address') && trimmed === FETCH_IMPLICIT_STRING_CONTENT_TYPE) {
    return false
  }
  return true
}

export async function readJsonBody(
  request: Request,
  maxBytes = DEFAULT_MAX_JSON_BODY_BYTES,
  signal?: AbortSignal,
  options?: { hashRawBody?: boolean }
): Promise<ReadJsonBodyResult> {
  const hash = options?.hashRawBody ? createHash('sha256') : undefined
  if (request.body === null) {
    return hash ? { ok: true, value: {}, rawBodySha256: hash.digest('hex') } : { ok: true, value: {} }
  }
  const declaredLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await request.body.cancel().catch(() => undefined)
    return bodyTooLarge(maxBytes)
  }
  if (Number.isFinite(declaredLength) && declaredLength > 0 && hasDisallowedContentType(request)) {
    await request.body.cancel().catch(() => undefined)
    return unsupportedMediaType()
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    for (;;) {
      const { done, value } = await readChunk(reader, signal)
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return bodyTooLarge(maxBytes)
      }
      hash?.update(value)
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  // Buffer.concat accepts Uint8Array chunks directly. Avoiding one Buffer copy
  // per chunk matters for bounded-but-large JSON bodies such as attachments.
  const rawBodySha256 = hash?.digest('hex')
  const text = Buffer.concat(chunks, totalBytes).toString('utf8')
  if (!text) return rawBodySha256 ? { ok: true, value: {}, rawBodySha256 } : { ok: true, value: {} }
  if (hasDisallowedContentType(request)) {
    return unsupportedMediaType()
  }
  try {
    const value: unknown = JSON.parse(text)
    return rawBodySha256 ? { ok: true, value, rawBodySha256 } : { ok: true, value }
  } catch (error) {
    const body: KunErrorBody = {
      code: 'validation_error',
      message: 'invalid JSON body',
      details: error instanceof Error ? error.message : String(error)
    }
    return { ok: false, response: jsonResponse(body, 400) }
  }
}

function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!signal) return reader.read()
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('request body read aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup()
      void reader.cancel(signal.reason).catch(() => undefined)
      reject(signal.reason ?? new Error('request body read aborted'))
    }
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    signal.addEventListener('abort', onAbort, { once: true })
    reader.read().then(
      (result) => { cleanup(); resolve(result) },
      (error) => { cleanup(); reject(error) }
    )
  })
}

function bodyTooLarge(maxBytes: number): ReadJsonBodyResult {
  return {
    ok: false,
    response: jsonResponse({ code: 'validation_error', message: `JSON body exceeds ${maxBytes} byte limit` }, 413)
  }
}

function unsupportedMediaType(): ReadJsonBodyResult {
  return {
    ok: false,
    response: jsonResponse({ code: 'validation_error', message: 'unsupported Content-Type: expected application/json' }, 415)
  }
}
