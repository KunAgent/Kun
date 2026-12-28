import type { MemoryExtractionTarget } from '../contracts/agent-memory-extraction.js'
import { parseMemoryDistillationExtractionResponse } from '../contracts/memory-distillation-runtime.js'
import type { UsageSnapshot } from '../contracts/usage.js'
import type { ModelClient, ModelRequest } from '../ports/model-client.js'
import {
  memoryErrorCode, memoryModel, memoryStreamError, memoryTargetBinding, memoryTargetTimeoutMs,
  type MemoryExtractionBinding, type MemoryModelDependencies
} from './memory-extraction-model.js'

type ExtractionInput = {
  deps: MemoryModelDependencies
  client?: ModelClient
  binding: MemoryExtractionBinding
  signal: AbortSignal
  /** Recheck the source's live capture permission on every route and physical send. */
  assertCaptureEnabled?: () => void
  request: Pick<ModelRequest, 'threadId' | 'turnId' | 'systemPrompt' | 'history' | 'stream' | 'serviceTier' | 'maxTokens' | 'topP'>
  maxOutputChars: number
  timeoutMs?: number
  onUsage?: (usage: UsageSnapshot, route: MemoryExtractionBinding) => Promise<void>
}

type Attempt = {
  usedTarget?: MemoryExtractionTarget
  usage?: UsageSnapshot
  retryAfterMs?: number
} & (
  | { result: ReturnType<typeof parseMemoryDistillationExtractionResponse>; error?: never }
  | { error: ReturnType<typeof memoryErrorCode>; result?: never }
)

/** Both memory pipelines use the same dispatch and parsing rules. Evidence, authority
 * and the decision whether to apply a candidate stay with the originating pipeline. */
export async function executeMemoryExtraction(input: ExtractionInput): Promise<Attempt> {
  const { target, fallback } = input.binding
  const first = await attempt(input, target)
  // Only an explicit, distinct secondary route can receive the same evidence.
  if (!first.error || input.signal.aborted || !target || !fallback || first.error === 'memory_invalid_output' ||
      JSON.stringify(memoryTargetBinding(fallback)) === JSON.stringify(memoryTargetBinding(target))) return first
  // The provider router pins a turn ID to one account. Keep evidence and
  // attribution intact but give the explicit fallback its own transport turn.
  const turnId = `${input.request.turnId}:fallback`
  const history = input.request.history.map(item => ({ ...item, turnId }))
  return attempt({ ...input, request: { ...input.request, turnId, history } }, fallback)
}

async function attempt(input: ExtractionInput, target?: MemoryExtractionTarget): Promise<Attempt> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? memoryTargetTimeoutMs(target))
  const signal = AbortSignal.any([input.signal, controller.signal])
  const binding = target ? memoryTargetBinding(target) : input.binding
  let usage: UsageSnapshot | undefined, retryAfterMs: number | undefined
  const collect = async () => {
    const { assertCaptureEnabled } = input
    assertCaptureEnabled?.()
    const { client, beforeProviderDispatch } = await memoryModel(input.deps, input.binding, target, signal, input.client)
    signal.throwIfAborted()
    assertCaptureEnabled?.()
    const { threadId, turnId, systemPrompt, history, maxTokens } = input.request
    const request: ModelRequest = {
      threadId, turnId, systemPrompt, history, contextInstructions: [], prefix: [], tools: [],
      model: binding.model, providerId: binding.providerId, accountId: binding.accountId,
      responseFormat: 'json_object', abortSignal: signal,
      beforeProviderDispatch: assertCaptureEnabled ? async () => {
        await beforeProviderDispatch()
        assertCaptureEnabled()
      } : beforeProviderDispatch,
      ...(target ? {
        stream: true, privateModelUtility: true, maxRetryAttempts: 0,
        maxTokens: target.reasoningEffort === 'off' ? maxTokens : 8192,
        reasoningEffort: target.reasoningEffort, serviceTier: target.serviceTier
      } : {
        stream: input.request.stream, maxTokens, temperature: 0, topP: input.request.topP,
        reasoningEffort: 'off', serviceTier: input.request.serviceTier
      })
    }
    let output = ''
    for await (const chunk of client.stream(request)) {
      signal.throwIfAborted()
      if (chunk.kind === 'error') {
        retryAfterMs = chunk.failure?.retryAfterMs
        throw new Error(memoryStreamError(chunk))
      }
      if (chunk.kind === 'tool_call_delta' || chunk.kind === 'tool_call_complete' ||
          (chunk.kind === 'completed' && chunk.stopReason !== 'stop')) throw new Error('memory_invalid_output')
      if (chunk.kind === 'assistant_text_delta') {
        output += chunk.text
        if (output.length > input.maxOutputChars) throw new Error('memory_invalid_output')
      }
      if (chunk.kind === 'usage') {
        usage = chunk.usage
        await input.onUsage?.(usage, binding)
      }
    }
    signal.throwIfAborted()
    try {
      const json = output.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
      return parseMemoryDistillationExtractionResponse(JSON.parse(json))
    } catch { throw new Error('memory_invalid_output') }
  }
  // A stalled credential lookup or SDK iterator must not pin the background queue.
  let abort!: () => void
  try {
    signal.throwIfAborted()
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    const result = await Promise.race([collect(), cancelled])
    return { result, usage, usedTarget: target }
  } catch (error) {
    return { error: controller.signal.aborted ? 'memory_timeout' : memoryErrorCode(error),
      retryAfterMs, usage, usedTarget: target }
  } finally {
    clearTimeout(timeout)
    if (abort) signal.removeEventListener('abort', abort)
  }
}
