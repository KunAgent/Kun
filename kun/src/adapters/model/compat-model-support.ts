import type { ReadableStreamReadResult } from 'node:stream/web'
import type { ModelStreamChunk } from '../../ports/model-client.js'
import type { UsageSnapshot } from '../../contracts/usage.js'
import { resolveModelEndpointUrl, type ModelEndpointFormat } from '../../contracts/model-endpoint-format.js'
import { DEFAULT_MODEL_STREAM_LIMITS, ModelStreamResourceBudget, ModelStreamResourceLimitError, type ModelStreamLimits } from './model-stream-resource-budget.js'
import type { StreamReadResult } from './compat-model-types.js'
import { modelFailureMetadata } from './failure-reason.js'

export function mergeStreamFinishReason(current: string | null, next: string): string {
  if (current && current !== 'stop' && next === 'stop') return current
  return next
}

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 450_000

export function isCodexEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim())
    return url.protocol === 'https:' &&
      url.hostname === 'chatgpt.com' &&
      url.pathname.replace(/\/+$/u, '').startsWith('/backend-api/codex')
  } catch {
    return false
  }
}

export {
  isOpenCodeGo,
  openCodeSessionRuntimeHeaders,
  requiresOpenCodeSessionHeader
} from './compat-opencode-session.js'

export function normalizeCodexResponsesUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl.trim())
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'chatgpt.com' ||
      !url.pathname.replace(/\/+$/u, '').startsWith('/backend-api/codex')
    ) {
      return exactModelEndpointUrl(baseUrl)
    }
    url.pathname = '/backend-api/codex/responses'
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return exactModelEndpointUrl(baseUrl)
  }
}

export function buildModelEndpointUrl(baseUrl: string, endpointFormat: ModelEndpointFormat): string {
  return resolveModelEndpointUrl(baseUrl, endpointFormat, 'generate')
}

export function exactModelEndpointUrl(baseUrl: string): string {
  return resolveModelEndpointUrl(baseUrl, 'custom_endpoint', 'generate')
}

export function modelPayloadError(payload: Record<string, unknown>): { message: string; code?: string } | null {
  const rawError = payload.error
  if (typeof rawError === 'string' && rawError.trim()) {
    return { message: rawError.trim() }
  }
  const directError = modelErrorObject(recordValue(payload, 'error'))
  if (directError) return directError
  const responseError = modelErrorObject(recordValue(recordValue(payload, 'response'), 'error'))
  if (responseError) return responseError
  const baseResp = recordValue(payload, 'base_resp') ?? recordValue(payload, 'baseResp')
  if (baseResp) {
    const code = errorCodeString(
      baseResp.status_code ?? baseResp.status ?? baseResp.code ?? baseResp.err_code
    )
    if (code && !successErrorCode(code)) {
      return {
        message:
          recordString(baseResp, 'status_msg') ||
          recordString(baseResp, 'message') ||
          recordString(baseResp, 'msg') ||
          `model provider error (${code})`,
        code
      }
    }
  }
  const topLevelCode = errorCodeString(payload.code ?? payload.type ?? payload.status_code ?? payload.err_code)
  const topLevelMessage =
    recordString(payload, 'message') ||
    recordString(payload, 'error_msg') ||
    recordString(payload, 'status_msg')
  if (topLevelCode && topLevelMessage && !successErrorCode(topLevelCode)) {
    return { message: topLevelMessage, code: topLevelCode }
  }
  return null
}

export function modelPayloadFailure(
  error: { message: string; code?: string }
): import('../../contracts/model-route-pool.js').ModelFailureMetadata {
  const metadata = modelFailureMetadata({
    providerCode: error.code,
    body: error.message,
    responseReceived: true
  })
  if (metadata.category === 'unknown') {
    // Streamed provider rejections carry no HTTP status; keep the legacy
    // keyword categories for auth/model errors the new classifier leaves
    // unmapped.
    const signal = `${error.code ?? ''} ${error.message}`.toLowerCase()
    metadata.category = /auth|unauthor|forbidden|credential|api.?key/.test(signal)
      ? 'authentication'
      : /model.*(?:missing|not found|unavailable)/.test(signal)
        ? 'model_not_found'
        : 'unknown'
  }
  return metadata
}

function modelErrorObject(error: Record<string, unknown> | null): { message: string; code?: string } | null {
  if (!error) return null
  const message =
    recordString(error, 'message') ||
    recordString(error, 'msg') ||
    recordString(error, 'status_msg') ||
    recordString(error, 'error_msg')
  const code = errorCodeString(error.code ?? error.type ?? error.status ?? error.status_code ?? error.err_code)
  if (message) return { message, ...(code ? { code } : {}) }
  if (code && !successErrorCode(code)) return { message: `model provider error (${code})`, code }
  return null
}

function errorCodeString(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function successErrorCode(code: string): boolean {
  const normalized = code.trim().toLowerCase()
  return normalized === '0' || normalized === 'ok' || normalized === 'success'
}

function recordValue(value: unknown, key?: string): Record<string, unknown> | null {
  const target = key === undefined
    ? value
    : value && typeof value === 'object'
      ? (value as Record<string, unknown>)[key]
      : null
  return target && typeof target === 'object' && !Array.isArray(target)
    ? target as Record<string, unknown>
    : null
}

function recordString(value: unknown, key: string): string {
  const target = value && typeof value === 'object'
    ? (value as Record<string, unknown>)[key]
    : undefined
  return typeof target === 'string' ? target : ''
}

function mergeUsageCost(
  currentCost: number | undefined,
  nextCost: number | undefined,
  outputOnlyDelta: boolean,
  currentCompletion: number,
  nextCompletion: number,
  mergedCompletion: number
): number | undefined {
  if (!outputOnlyDelta) return nextCost ?? currentCost
  if (currentCost === undefined) return nextCost
  if (nextCost === undefined) return currentCost
  if (nextCompletion <= 0 || mergedCompletion <= currentCompletion) return currentCost
  const incrementalRatio = (mergedCompletion - currentCompletion) / nextCompletion
  const combined = currentCost + nextCost * incrementalRatio
  return Number.isFinite(combined) ? Math.max(currentCost, combined) : currentCost
}

export function mergeUsageSnapshots(current: UsageSnapshot | null, next: UsageSnapshot): UsageSnapshot {
  if (!current) return next
  const promptTokens = next.promptTokens || current.promptTokens
  const completionTokens = Math.max(next.completionTokens, current.completionTokens)
  const totalTokens = next.totalTokens > 0 && next.promptTokens > 0
    ? next.totalTokens
    : promptTokens + completionTokens
  const outputOnlyDelta =
    current.promptTokens > 0 &&
    next.promptTokens === 0 &&
    (next.cacheHitTokens ?? 0) === 0 &&
    (next.cacheMissTokens ?? 0) === 0 &&
    (next.cacheWriteTokens ?? 0) === 0
  const hasCacheWrite = current.cacheWriteTokens !== undefined || next.cacheWriteTokens !== undefined
  const hasReasoning = current.reasoningTokens !== undefined || next.reasoningTokens !== undefined
  const reasoningTokens = hasReasoning
    ? Math.min(completionTokens, Math.max(current.reasoningTokens ?? 0, next.reasoningTokens ?? 0))
    : undefined
  const hasGenerationTokens =
    current.requestGenerationTokens !== undefined || next.requestGenerationTokens !== undefined
  const valueEstimateUsd = mergeUsageCost(
    current.valueEstimateUsd,
    next.valueEstimateUsd,
    outputOnlyDelta,
    current.completionTokens,
    next.completionTokens,
    completionTokens
  )
  const valueEstimateCny = mergeUsageCost(
    current.valueEstimateCny,
    next.valueEstimateCny,
    outputOnlyDelta,
    current.completionTokens,
    next.completionTokens,
    completionTokens
  )
  // Cumulative usage frames can refine a previously cold cache reading.
  // Taking independent maxima for hits and misses invents extra tokens.
  const cache = next.cacheHitTokens !== undefined && next.cacheMissTokens !== undefined &&
    next.cacheHitTokens + next.cacheMissTokens > 0 ? next : current
  const merged: UsageSnapshot = {
    ...current,
    ...next,
    promptTokens,
    completionTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    totalTokens,
    cachedTokens: cache.cachedTokens,
    cacheHitTokens: cache.cacheHitTokens,
    cacheMissTokens: cache.cacheMissTokens,
    ...(hasCacheWrite
      ? { cacheWriteTokens: Math.max(current.cacheWriteTokens ?? 0, next.cacheWriteTokens ?? 0) }
      : {}),
    cacheHitRate: cache.cacheHitRate,
    costUsd: mergeUsageCost(
      current.costUsd,
      next.costUsd,
      outputOnlyDelta,
      current.completionTokens,
      next.completionTokens,
      completionTokens
    ),
    costCny: mergeUsageCost(
      current.costCny,
      next.costCny,
      outputOnlyDelta,
      current.completionTokens,
      next.completionTokens,
      completionTokens
    ),
    ...(valueEstimateUsd !== undefined ? { valueEstimateUsd } : {}),
    ...(valueEstimateCny !== undefined ? { valueEstimateCny } : {})
  }
  if (hasGenerationTokens) {
    if (reasoningTokens !== undefined && reasoningTokens > 0) {
      merged.requestGenerationTokens = Math.max(0, completionTokens - reasoningTokens)
    } else {
      delete merged.requestGenerationTokens
    }
  }
  return merged
}

export function shouldRetryWithoutStreamUsage(
  status: number,
  text: string,
  body: Record<string, unknown>
): boolean {
  if (status !== 400 && status !== 422) return false
  if (!Object.prototype.hasOwnProperty.call(body, 'stream_options')) return false
  return /\b(stream_options|include_usage)\b/i.test(text)
}

/**
 * Stream-only endpoints (e.g. Codex Responses) reject explicit
 * `stream: false` requests. The body can be resent unchanged with
 * `stream: true` and consumed through the SSE decoder.
 */
export function isStreamRequiredError(status: number, text: string): boolean {
  if (status !== 400 && status !== 422) return false
  return /stream[^a-z0-9]{0,30}(must|required|only|unsupported)/i.test(text)
}

/**
 * Chat-completions thinking endpoints require `reasoning_content` to be
 * replayed on assistant messages. Retryable only when the body did not
 * already carry it — otherwise the failure is unrelated and a retry would
 * be identical.
 */
export function shouldRetryWithReasoningRoundTrip(
  status: number,
  text: string,
  body: Record<string, unknown>
): boolean {
  if (status !== 400 && status !== 422) return false
  if (!/reasoning_content|reasoning[^a-z]{0,60}(must|required|missing|passed back)/i.test(text)) {
    return false
  }
  const messages = Array.isArray(body.messages) ? body.messages : []
  return !messages.some(
    (message) =>
      message !== null &&
      typeof message === 'object' &&
      typeof (message as Record<string, unknown>).reasoning_content === 'string'
  )
}

/**
 * Responses endpoints with `store: false` reject a function_call that is not
 * preceded by its reasoning items. Retryable when the input still contains a
 * function_call with no reasoning item immediately ahead of it (history
 * recorded before reasoning capture existed); the retry drops those rounds.
 */
export function shouldDropUnreplayableToolRounds(
  status: number,
  text: string,
  body: Record<string, unknown>
): boolean {
  if (status !== 400 && status !== 422) return false
  if (!/reasoning/i.test(text)) return false
  const input = Array.isArray(body.input) ? body.input : []
  let precededByReasoning = false
  for (const item of input) {
    const type = item !== null && typeof item === 'object'
      ? (item as Record<string, unknown>).type
      : undefined
    if (type === 'reasoning') {
      precededByReasoning = true
      continue
    }
    if (type === 'function_call') {
      if (!precededByReasoning) return true
      precededByReasoning = false
      continue
    }
    if (type === 'function_call_output' || type === 'message') precededByReasoning = false
  }
  return false
}

export {
  shouldRetryWithoutSamplingParams,
  stripSamplingFromBody
} from './fixed-sampling.js'

export function normalizeStreamIdleTimeoutMs(value: number | undefined): number {
  if (value === undefined) return DEFAULT_STREAM_IDLE_TIMEOUT_MS
  if (!Number.isFinite(value)) return DEFAULT_STREAM_IDLE_TIMEOUT_MS
  return Math.max(0, Math.floor(value))
}

export function normalizeModelStreamLimits(input: Partial<ModelStreamLimits> | undefined): ModelStreamLimits {
  const normalize = (value: number | undefined, fallback: number): number => {
    if (value === undefined || !Number.isFinite(value)) return fallback
    return Math.max(1, Math.floor(value))
  }
  return {
    maxBufferBytes: normalize(input?.maxBufferBytes, DEFAULT_MODEL_STREAM_LIMITS.maxBufferBytes),
    maxFrameBytes: normalize(input?.maxFrameBytes, DEFAULT_MODEL_STREAM_LIMITS.maxFrameBytes),
    maxTotalBytes: normalize(input?.maxTotalBytes, DEFAULT_MODEL_STREAM_LIMITS.maxTotalBytes),
    maxFrames: normalize(input?.maxFrames, DEFAULT_MODEL_STREAM_LIMITS.maxFrames),
    maxOutputBytes: normalize(input?.maxOutputBytes, DEFAULT_MODEL_STREAM_LIMITS.maxOutputBytes),
    maxPendingToolCalls: normalize(input?.maxPendingToolCalls, DEFAULT_MODEL_STREAM_LIMITS.maxPendingToolCalls),
    maxPendingToolArgumentBytes: normalize(
      input?.maxPendingToolArgumentBytes,
      DEFAULT_MODEL_STREAM_LIMITS.maxPendingToolArgumentBytes
    ),
    maxTotalPendingToolArgumentBytes: normalize(
      input?.maxTotalPendingToolArgumentBytes,
      DEFAULT_MODEL_STREAM_LIMITS.maxTotalPendingToolArgumentBytes
    ),
    maxCompletedToolCalls: normalize(input?.maxCompletedToolCalls, DEFAULT_MODEL_STREAM_LIMITS.maxCompletedToolCalls),
    maxCompletedToolArgumentBytes: normalize(
      input?.maxCompletedToolArgumentBytes,
      DEFAULT_MODEL_STREAM_LIMITS.maxCompletedToolArgumentBytes
    )
  }
}

let modelTraceFailureWarned = false

export function ignoreModelTraceFailure<T>(operation: () => T): T | undefined {
  try {
    return operation()
  } catch {
    warnModelTraceFailure()
    return undefined
  }
}

export function warnModelTraceFailure(): void {
  if (modelTraceFailureWarned) return
  modelTraceFailureWarned = true
  console.warn('[kun:model] model request observability capture failed; the provider request continues unchanged')
}

export type LimitedResponseJson =
  | { kind: 'ok'; value: unknown }
  | { kind: 'limit'; maxBytes: number }
  | { kind: 'invalid_json'; message: string }

export type ReadLimitedResponseOptions = {
  signal?: AbortSignal
  idleTimeoutMs?: number
}

/** Read an HTTP body without delegating an unbounded response to Response.text/json. */
export async function readLimitedResponseText(
  response: Response,
  maxBytes: number,
  options: ReadLimitedResponseOptions = {}
): Promise<{ text: string; exceeded: boolean }> {
  const { signal, idleTimeoutMs } = options
  if (signal?.aborted) {
    void response.body?.cancel('response body read aborted').catch(() => {})
    return { text: '', exceeded: false }
  }
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    void response.body?.cancel('model response body limit exceeded').catch(() => {})
    return { text: '', exceeded: true }
  }
  if (!response.body) return { text: '', exceeded: false }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  const parts: string[] = []
  let totalBytes = 0
  const onAbort = () => {
    void reader.cancel('response body read aborted').catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    while (true) {
      if (signal?.aborted) {
        void reader.cancel('response body read aborted').catch(() => {})
        return { text: '', exceeded: false }
      }
      const chunk = await readChunkWithGuards(reader, signal, idleTimeoutMs)
      if (!chunk || chunk.done) break
      if (!chunk.value) continue
      totalBytes += chunk.value.byteLength
      if (totalBytes > maxBytes) {
        void reader.cancel('model response body limit exceeded').catch(() => {})
        return { text: parts.join(''), exceeded: true }
      }
      const text = decoder.decode(chunk.value, { stream: true })
      if (text) parts.push(text)
    }
    const tail = decoder.decode()
    if (tail) parts.push(tail)
    return { text: parts.join(''), exceeded: false }
  } catch (error) {
    if (signal?.aborted) return { text: '', exceeded: false }
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try {
      reader.releaseLock()
    } catch {
      // Best effort; cancellation or a completed reader may already release it.
    }
  }
}

async function readChunkWithGuards(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal,
  idleTimeoutMs?: number
): Promise<ReadableStreamReadResult<Uint8Array> | null> {
  if (!signal && (!idleTimeoutMs || idleTimeoutMs <= 0)) {
    return await reader.read()
  }
  return await new Promise<ReadableStreamReadResult<Uint8Array> | null>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      void reader.cancel('response body read aborted').catch(() => {})
      resolve(null)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (idleTimeoutMs && idleTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        void reader.cancel('response body read timed out').catch(() => {})
        resolve(null)
      }, idleTimeoutMs)
    }
    reader.read().then(
      (result) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      },
      (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

export async function readLimitedResponseJson(
  response: Response,
  maxBytes: number,
  options: ReadLimitedResponseOptions = {}
): Promise<LimitedResponseJson> {
  const body = await readLimitedResponseText(response, maxBytes, options)
  if (body.exceeded) return { kind: 'limit', maxBytes }
  try {
    return { kind: 'ok', value: JSON.parse(body.text) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'invalid_json', message }
  }
}

export function* enforceNonStreamingLimits(
  chunks: Iterable<ModelStreamChunk>,
  limits: ModelStreamLimits
): Generator<ModelStreamChunk> {
  const budget = new ModelStreamResourceBudget(limits)
  try {
    for (const chunk of chunks) {
      if (chunk.kind === 'tool_call_complete') {
        budget.completeToolCall(JSON.stringify(chunk.arguments) ?? '{}')
      }
      budget.addOutput([chunk])
      yield chunk
    }
  } catch (error) {
    if (error instanceof ModelStreamResourceLimitError) {
      yield { kind: 'error', message: error.message, code: 'stream_resource_limit' }
      return
    }
    throw error
  }
}

export function isRecoverableStreamTransportError(
  chunk: ModelStreamChunk
): boolean {
  return chunk.kind === 'error' && chunk.failure?.responsePhase === 'interrupted' && (
    chunk.code === 'stream_read_error' ||
    chunk.code === 'stream_truncated' ||
    chunk.code === 'stream_idle_timeout'
  )
}

export async function readStreamChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  idleTimeoutMs: number
): Promise<StreamReadResult> {
  if (signal.aborted) return { kind: 'aborted' }
  let timeout: ReturnType<typeof setTimeout> | undefined
  let cleanupAbort: (() => void) | undefined
  const readPromise = reader.read()
    .then((result): StreamReadResult => ({ kind: 'chunk', ...result }))
    .catch((error): StreamReadResult => {
      if (signal.aborted) return { kind: 'aborted' }
      const message = error instanceof Error ? error.message : String(error)
      return { kind: 'error', message: `model stream read failed: ${message}` }
    })
  const abortPromise = new Promise<StreamReadResult>((resolve) => {
    const onAbort = (): void => resolve({ kind: 'aborted' })
    if (signal.aborted) {
      resolve({ kind: 'aborted' })
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    cleanupAbort = () => signal.removeEventListener('abort', onAbort)
  })
  const candidates: Array<Promise<StreamReadResult>> = [readPromise, abortPromise]
  if (idleTimeoutMs > 0) {
    candidates.push(new Promise<StreamReadResult>((resolve) => {
      timeout = setTimeout(() => resolve({ kind: 'timeout' }), idleTimeoutMs)
    }))
  }
  const result = await Promise.race(candidates)
  if (timeout) clearTimeout(timeout)
  cleanupAbort?.()
  if (result.kind === 'timeout') {
    // A custom stream may never resolve `cancel()`. Fire-and-forget it so an
    // idle timeout remains a real deadline rather than another await point.
    void reader.cancel('model stream idle timeout').catch(() => {})
  }
  return result
}
