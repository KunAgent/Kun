import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks'
import type { Router } from './router.js'
import type { JsonResponse } from './response.js'
import { jsonResponse } from './response.js'
import { beginRequestSample, endRequestSample, noteSynchronousDispatch } from './event-loop-request-samples.js'

export type HttpServerOptions = {
  router: Router
}

/** Warn once a non-streaming request exceeds this budget; SSE streams opt out. */
const SLOW_REQUEST_LOG_MS = 500

let loopDelay: IntervalHistogram | null | undefined

/**
 * Event-loop delay since the previous slow-request line. A high p99 means the
 * request waited behind other work on the loop (for example synchronous child
 * process setup); a low one means the handler itself was slow.
 */
export function eventLoopDelaySummary(): string {
  if (loopDelay === undefined) {
    try {
      loopDelay = monitorEventLoopDelay({ resolution: 20 })
      loopDelay.enable()
    } catch {
      loopDelay = null
    }
    return ''
  }
  if (!loopDelay || loopDelay.count === 0) return ''
  const p99 = Math.round(loopDelay.percentile(99) / 1e6)
  const max = Math.round(loopDelay.max / 1e6)
  loopDelay.reset()
  return ` (event loop delay p99 ${p99}ms, max ${max}ms)`
}

function toResponse(response: Response | JsonResponse): Response {
  if (response instanceof Response) return response
  return new Response(response.body, {
    status: response.status,
    headers: response.headers
  })
}

function isStreamingResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type') ?? ''
  return contentType.includes('text/event-stream')
}

export async function dispatchRequest(
  router: Router,
  request: Request,
  requestGuard?: (request: Request) => JsonResponse | null
): Promise<Response> {
  const url = new URL(request.url)
  // Harness-scoped kgw_ tokens are fenced before routing so a valid token can
  // only ever reach the paths its scopes allow.
  const denied = requestGuard?.(request)
  if (denied) return toResponse(denied)
  const match = router.match(request.method, url.pathname)
  if (!match) {
    return toResponse(jsonResponse(
      { code: 'not_found', message: 'route not found' },
      404
    ))
  }
  if (loopDelay === undefined) eventLoopDelaySummary()
  const startedAt = performance.now()
  const sample = beginRequestSample(request.method, match.pattern, startedAt)
  let response: Response
  try {
    const pending = match.handler(request, { params: match.params })
    noteSynchronousDispatch(sample, performance.now())
    response = toResponse(await pending)
  } finally {
    endRequestSample(sample)
  }
  const elapsedMs = performance.now() - startedAt
  if (elapsedMs >= SLOW_REQUEST_LOG_MS && !isStreamingResponse(response)) {
    // Route-level signal for event-loop stalls (#621 family): names the
    // endpoint and thread so a slow scan is attributable in stdout logs.
    console.warn(
      `[kun] ${request.method} ${url.pathname} took ${Math.round(elapsedMs)}ms${eventLoopDelaySummary()}`
    )
  }
  return response
}
