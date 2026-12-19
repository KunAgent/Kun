import type {
  ModelClient,
  ModelRequest,
  ModelStreamChunk
} from '../ports/model-client.js'

/**
 * Chunks that represent actual model output (as opposed to transport
 * bookkeeping such as retries, usage, completion, or error markers). The
 * first such chunk marks the end of time-to-first-token; pure tool-call
 * rounds fall back to their first tool chunk so they still get a TTFT.
 */
function isContentChunk(chunk: ModelStreamChunk): boolean {
  return (
    ((chunk.kind === 'assistant_text_delta' || chunk.kind === 'assistant_reasoning_delta') && chunk.text.length > 0) ||
    chunk.kind === 'tool_call_delta' ||
    chunk.kind === 'tool_call_complete' ||
    chunk.kind === 'image_generation_complete'
  )
}

/**
 * Wraps a `ModelClient` so every streamed response carries per-request
 * timing on its `usage` chunk:
 *
 * - `requestTtftMs`: request start -> first content chunk (TTFT).
 * - `requestGenerationMs` / `requestGenerationTokens`: the duration and
 *   token count of the same output window, independent of billed totals.
 *
 * The wrapper never modifies the underlying provider parsing; it only
 * clones the usage snapshot to attach timing. Streams without a usage
 * chunk (or without any content chunk) pass through unchanged.
 *
 * The wrapper must preserve the wrapped client's prototype so callers keep
 * seeing optional capability probes such as `selectsRouteTargetDuringStream`
 * and accessors like `model`. Object spread would drop every prototype
 * member and make route pools freeze their public alias as the acting route
 * ("model route changed after the acting route was frozen").
 */
export function withModelTiming(
  client: ModelClient,
  options: { now?: () => number } = {}
): ModelClient {
  const now = options.now ?? ((): number => performance.now())
  const wrapped = Object.create(Object.getPrototypeOf(client)) as ModelClient
  Object.assign(wrapped, client)
  wrapped.stream = (request: ModelRequest): AsyncIterable<ModelStreamChunk> =>
    timedStream(client.stream(request), now)
  return wrapped
}

// Like delegated streams, require a measurable span of deltas, not just a
// delay before the usage trailer. There is no ceiling on the measured rate.
export const MIN_STREAM_SPAN_MS = 250

type TimingState = {
  startedAt: number
  firstChunkAt: number | null
  firstAnswerAt?: number
  lastAnswerDeltaAt?: number
  lastReasoningDeltaAt?: number
  sawTextDelta: boolean
  sawToolComplete: boolean
  firstToolDeltaAt: Map<string, number>
}

function createTimingState(startedAt: number): TimingState {
  return {
    startedAt,
    firstChunkAt: null,
    sawTextDelta: false,
    sawToolComplete: false,
    firstToolDeltaAt: new Map()
  }
}

function resetAttemptTiming(state: TimingState): void {
  state.firstChunkAt = null
  state.firstAnswerAt = undefined
  state.lastAnswerDeltaAt = undefined
  state.lastReasoningDeltaAt = undefined
  state.sawTextDelta = false
  state.sawToolComplete = false
  state.firstToolDeltaAt.clear()
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b
  if (b === undefined) return a
  return Math.max(a, b)
}

/** Attach the request's timing to its usage chunk once content has started. */
function timeChunk(chunk: ModelStreamChunk, state: TimingState, now: () => number): ModelStreamChunk {
  if (chunk.kind === 'retrying' || chunk.kind === 'route_switching') {
    resetAttemptTiming(state)
    return chunk
  }
  if (isContentChunk(chunk)) {
    const at = now()
    state.firstChunkAt ??= at
    if (chunk.kind === 'assistant_text_delta') {
      state.sawTextDelta = true
      state.firstAnswerAt ??= at
      state.lastAnswerDeltaAt = at
    } else if (chunk.kind === 'tool_call_delta' && chunk.argumentsDelta) {
      state.firstAnswerAt ??= at
      if (state.sawTextDelta && !state.sawToolComplete) {
        state.lastAnswerDeltaAt = at
      } else if (state.firstToolDeltaAt.has(chunk.callId)) {
        // Multiple deltas for the same call prove real streaming rather than
        // synthetic replay chunks separated by consumer persistence awaits.
        state.lastAnswerDeltaAt = at
      } else {
        state.firstToolDeltaAt.set(chunk.callId, at)
        state.lastAnswerDeltaAt ??= at
      }
    } else if (chunk.kind === 'tool_call_complete') {
      state.sawToolComplete = true
    } else if (chunk.kind === 'assistant_reasoning_delta') {
      state.lastReasoningDeltaAt = at
    }
  }
  if (chunk.kind === 'usage' && state.firstChunkAt !== null) {
    const { usage } = chunk
    // An OpenAI reasoning summary can precede the answer by many seconds.
    // It still counts for TTFT, but not for the answer-only token window.
    const answerOnly = usage.requestGenerationTokens !== undefined && (usage.reasoningTokens ?? 0) > 0
    const start = answerOnly ? state.firstAnswerAt : state.firstChunkAt
    const lastDeltaAt = answerOnly
      ? state.lastAnswerDeltaAt
      : maxDefined(state.lastAnswerDeltaAt, state.lastReasoningDeltaAt)
    const streamed = start !== undefined && lastDeltaAt !== undefined &&
      lastDeltaAt - start >= MIN_STREAM_SPAN_MS
    return {
      ...chunk,
      usage: {
        ...usage,
        requestTtftMs: Math.max(0, Math.round(state.firstChunkAt - state.startedAt)),
        requestGenerationMs: Math.max(0, Math.round(now() - (start ?? state.firstChunkAt))),
        // Zero prevents fallback to billed tokens for single frames, replayed
        // tools and images. Pin valid samples to this response, not retry totals.
        requestGenerationTokens: streamed ? usage.requestGenerationTokens ?? usage.completionTokens : 0
      }
    }
  }
  return chunk
}

async function* timedStream(
  stream: AsyncIterable<ModelStreamChunk>,
  now: () => number
): AsyncIterable<ModelStreamChunk> {
  const state = createTimingState(now())
  for await (const chunk of stream) {
    yield timeChunk(chunk, state, now)
  }
}

/**
 * Time one model stream that is consumed elsewhere (the local gateway streams a
 * harness's request straight from the pooled client). Unlike `timedStream` this
 * is a plain iterator wrapper: an async generator would queue `return()` behind
 * a pending `next()`, so cancelling a stream that is waiting on the provider
 * would never reach it.
 */
export function timeModelStream(
  stream: AsyncIterable<ModelStreamChunk>,
  now: () => number = () => performance.now()
): AsyncIterable<ModelStreamChunk> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<ModelStreamChunk> {
      const source = stream[Symbol.asyncIterator]()
      const state = createTimingState(now())
      return {
        async next(): Promise<IteratorResult<ModelStreamChunk>> {
          const result = await source.next()
          return result.done ? result : { done: false, value: timeChunk(result.value, state, now) }
        },
        ...(source.return ? { return: (value?: unknown) => source.return!(value) } : {}),
        ...(source.throw ? { throw: (error?: unknown) => source.throw!(error) } : {})
      }
    }
  }
}
