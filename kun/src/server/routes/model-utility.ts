import { recordProviderInferenceEvidence } from '../../services/provider-catalog-operations.js'
import { randomUUID } from 'node:crypto'
import { registerKundiveStepRoute } from './kundive-step.js'
import { beginModelUtilityUsage } from './model-utility-usage.js'
import type { ModelCapabilityMetadata } from '../../contracts/capabilities-core.js'
import { ModelUtilityRequestSchema, type ModelUtilityRequest } from '../../contracts/model-utility.js'
import { LOCAL_MODEL_GATEWAY_PROVIDER_ID } from '../../contracts/model-route-pool.js'
import type { GatewayUsageRecorder } from '../../services/gateway-usage-service.js'
import { makeModelRequest, nextGatewayChunk, providerModelIds } from './model-gateway-core.js'
import { strictRuntimeTokenAuthorized } from './gateway-request-guard.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse } from '../response.js'
import type { Router } from '../router.js'
import type { ServerRuntime } from './server-runtime.js'

const PREDICTION_THINKING_MIN_OUTPUT_TOKENS = 1_536
const ASCENDING_PREDICTION_EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function predictionCapabilities(
  connection: { modelCapabilities?: Record<string, ModelCapabilityMetadata> } | undefined,
  runtime: ServerRuntime,
  providerId: string,
  model: string
): ModelCapabilityMetadata | undefined {
  const fromConnection = connection?.modelCapabilities?.[model]
  if (fromConnection?.reasoning) return fromConnection
  return runtime.modelGateway?.modelCapabilities?.(model, providerId) ?? fromConnection
}

function predictionReasoningEffort(
  requested: ModelUtilityRequest['reasoningEffort'],
  capabilities: ModelCapabilityMetadata | undefined
): ModelUtilityRequest['reasoningEffort'] {
  const reasoning = capabilities?.reasoning
  if (requested) {
    if (requested === 'off' && reasoning?.supportedEfforts.length && !reasoning.supportedEfforts.includes('off')) {
      return ASCENDING_PREDICTION_EFFORTS.find((effort) => reasoning.supportedEfforts.includes(effort))
    }
    return requested
  }
  if (!reasoning?.supportedEfforts.length) return undefined
  return ASCENDING_PREDICTION_EFFORTS.find((effort) => reasoning.supportedEfforts.includes(effort))
}

function predictionUsesThinking(
  effort: ModelUtilityRequest['reasoningEffort'],
  capabilities: ModelCapabilityMetadata | undefined
): boolean {
  if (effort === 'off') return false
  if (effort && effort !== 'auto') return true
  if (capabilities?.supportsReasoning === true) return true
  const reasoning = capabilities?.reasoning
  return Boolean(reasoning && reasoning.supportedEfforts.some((item) => item !== 'off'))
}

/** Helper calls share the Runtime's provider clients, scheduler and configuration. */
export function registerModelUtilityRoutes(router: Router, runtime: ServerRuntime): void {
  registerKundiveStepRoute(router, runtime)
  router.add('POST', '/v1/model-requests', async (request) => {
    if (!strictRuntimeTokenAuthorized(request, runtime.runtimeToken)) return jsonResponse({ message: 'unauthorized' }, 401)
    const body = await readJsonBody(request, 2 * 1024 * 1024, request.signal)
    if (!body.ok) return body.response
    const parsed = ModelUtilityRequestSchema.safeParse(body.value)
    if (!parsed.success) return jsonResponse({ message: 'Invalid text model request' }, 400)
    const input = parsed.data
    const prediction = input.purpose === 'composer-prediction'
    const pinned = prediction || input.purpose === 'chat-translation' || input.purpose === 'learning-observer'
    if (!runtime.modelClient || !runtime.modelConnections) return jsonResponse({ message: 'Model runtime is unavailable' }, 503)
    const snapshot = await runtime.modelConnections.snapshot()
    try { await runtime.modelConnections.assertActiveConfiguration?.(snapshot.revision) }
    catch { return jsonResponse({ message: 'Provider configuration is not active' }, 503) }
    const connection = snapshot.providers.find((provider) => provider.id === input.providerId)
    const route = !pinned && input.providerId === LOCAL_MODEL_GATEWAY_PROVIDER_ID && runtime.modelGateway?.configuredPools?.()
      .some((pool) => pool.enabled && pool.modelId === input.model)
    if (!route && (!connection?.configured || connection.enabled === false)) return jsonResponse({ message: 'The selected provider connection is unavailable' }, 409)
    if (pinned && (!connection || !providerModelIds(connection).includes(input.model))) return jsonResponse({ message: 'The selected model is unavailable' }, 409)
    const capabilities = prediction ? predictionCapabilities(connection, runtime, input.providerId, input.model) : undefined
    const reasoningEffort = prediction ? predictionReasoningEffort(input.reasoningEffort, capabilities) : input.reasoningEffort
    const maxTokens = prediction && predictionUsesThinking(reasoningEffort, capabilities)
      ? Math.max(input.maxOutputTokens, PREDICTION_THINKING_MIN_OUTPUT_TOKENS)
      : input.maxOutputTokens
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(input.timeoutMs)])
    let recorder: GatewayUsageRecorder | undefined
    let iterator: AsyncIterator<import('../../ports/model-client.js').ModelStreamChunk> | undefined
    try {
      recorder = await beginModelUtilityUsage(runtime, input)
      const modelRequest = makeModelRequest({ model: input.model, messages: input.messages, max_tokens: maxTokens,
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        stream: false },
      signal, input.providerId, recorder?.attribution ?? { threadId: `utility_${input.purpose}`, turnId: randomUUID() })
      // These requests carry private drafts or message text. Never use a fallback connection.
      if (pinned) {
        modelRequest.privateModelUtility = true
        modelRequest.maxRetryAttempts = 0
      }
      modelRequest.beforeProviderDispatch = () => runtime.modelConnections!.assertActiveConfiguration(snapshot.revision)
      modelRequest.requestId = modelRequest.turnId
      modelRequest.deadlineAt = Date.now() + input.timeoutMs
      if (input.fim && connection?.baseUrl && new URL(connection.baseUrl).hostname === 'api.deepseek.com' &&
          connection.endpointFormat === 'chat_completions') modelRequest.fim = input.fim
      let text = '', completed = false, stopReason: string | undefined
      iterator = runtime.modelClient.stream(modelRequest)[Symbol.asyncIterator]()
      for (;;) {
        const next = await nextGatewayChunk(iterator, signal)
        if (next.done) break
        const chunk = next.value
        recorder?.observe(chunk)
        if (chunk.kind === 'assistant_text_delta') {
          text += chunk.text
          if (text.length > 1024 * 1024) throw new Error('Model response exceeded its size limit')
        }
        if (chunk.kind === 'tool_call_delta' || chunk.kind === 'tool_call_complete') throw new Error('A text-only model request returned a tool call')
        if (chunk.kind === 'error') {
          await recorder?.finish('failed')
          const status = chunk.failure?.httpStatus
          return jsonResponse({ ok: false, message: status === 404
            ? 'Provider returned HTTP 404. Check Base URL and endpoint format in provider settings.'
            : `Provider model request failed${status ? ` (HTTP ${status})` : ''}. Check the connection and model settings.` })
        }
        if (chunk.kind === 'completed') {
          completed = chunk.stopReason !== 'error'
          stopReason = chunk.stopReason
          break
        }
      }
      if (!completed) throw new Error('The provider response ended before completion')
      await recorder?.finish('completed')
      if (pinned && stopReason && stopReason !== 'stop') {
        return jsonResponse({ ok: false, message: `Model response stopped before completion (${stopReason}).` })
      }
      if (input.purpose === 'provider-test' && connection) await recordProviderInferenceEvidence(runtime.modelConnections, connection.id, input.model, snapshot.revision).catch(() => undefined)
      return jsonResponse({ ok: true, text })
    } catch {
      await recorder?.finish(signal.aborted ? 'cancelled' : 'failed').catch(() => undefined)
      return jsonResponse({ ok: false, message: signal.aborted ? 'Model request cancelled or timed out.' : 'The model request could not be completed.' })
    } finally { void iterator?.return?.().catch(() => undefined) }
  })
}
