import { kunAgentTransfer, kunUltraMode, kunWireTiming } from '../../ports/model-client.js'
import { capabilityFieldKnown } from '../../contracts/model-metadata-evidence.js'
import { beforeGenerationRefusal } from './codex-socket.js'
import { CodexTransport, codexHttpDispatcher, compressCodexHttpBody, isCodexAgentRequest } from './codex-transport.js'
import { codexHttpRecoveryResponse } from './codex-http-recovery.js'
import { fitModelRequestOutput } from './model-request-capacity.js'
import { modelInputHasNoTextBound } from './model-input-bound.js'
import { protectInferenceHeaders, ProviderSecretScopeError } from '../../services/provider-request-security.js'
import { randomUUID } from 'node:crypto'
import type { ModelRequest } from '../../ports/model-client.js'
import type { UsageSnapshot } from '../../contracts/usage.js'
import type { ModelCapabilityMetadata } from '../../contracts/capabilities.js'
import { type LlmDebugRound } from '../../services/llm-debug-recorder.js'
import { repairToolArguments } from './tool-argument-repair.js'
import {
  DEFAULT_MODEL_ENDPOINT_FORMAT,
  normalizeModelEndpointFormat,
  type ModelEndpointFormat
} from '../../contracts/model-endpoint-format.js'
import { createProxyFetch } from './proxy-fetch.js'
import { resolveCompatModelCapabilities } from './compat-capabilities.js'
import { normalizeCompatUsage } from './compat-usage-normalizer.js'
import {
  buildCompatRequestHeaders,
  classifyCompatHttpError,
  compatHttpFailureLog,
  mergeHeadersCaseInsensitive,
  redactUrlForLog
} from './compat-http-diagnostics.js'
import type { FailureHeaderSource } from './failure-reason.js'
import { projectCompatMessages } from './compat-message-projector.js'
import {
  codexModelSupportsNativeImageGeneration,
  createCompatRequestCodecs,
  normalizeToolSpecs,
  requiresReasoningRoundTrip
} from './compat-request-builder.js'
import type { CompatModelClientConfig, ChatMessage, CompatPostResult } from './compat-model-types.js'
import { isCodexEndpoint, normalizeCodexResponsesUrl, ignoreModelTraceFailure, normalizeModelStreamLimits, normalizeStreamIdleTimeoutMs } from './compat-model-support.js'
import { isDeepSeekHost } from './model-error-probe.js'
import { GatewayBudgetError } from '../../services/gateway-token-budget.js'
import { budgetRefusalChunk } from './model-attempt-observer.js'
import { GatewayRouteChangedError } from '../../domain/model-gateway-export-policy.js'

class CodexHeadersTimeout extends Error {
  constructor(recovery: boolean) {
    super(recovery ? 'ChatGPT HTTP recovery timed out waiting for response headers.'
      : 'ChatGPT did not return response headers within the configured wait time. Check your network or proxy.')
  }
}

export class CompatModelClientBase {
  readonly provider = 'compat'
  readonly model: string

  private readonly codexTransport = new CodexTransport()
  protected readonly config: CompatModelClientConfig
  protected readonly fetchImpl: typeof fetch
  protected readonly codexSessionId: string | undefined

  constructor(config: CompatModelClientConfig) {
    this.config = config
    this.model = config.model
    this.fetchImpl = config.fetchImpl ?? createProxyFetch(config.modelProxyUrl ?? '') ?? fetch
    this.codexSessionId = isCodexEndpoint(config.baseUrl)
      ? config.headers?.session_id?.trim() || randomUUID()
      : undefined
  }

  protected endpointFormat(): ModelEndpointFormat {
    return normalizeModelEndpointFormat(this.config.endpointFormat ?? DEFAULT_MODEL_ENDPOINT_FORMAT)
  }

  /**
   * Base URL for a resolved wire format. Multi-protocol providers may
   * override each family (`endpoints.chat_completions` / `responses` /
   * `messages`); `custom_endpoint` always uses the raw `baseUrl`.
   */
  protected baseUrlForFormat(format: ModelEndpointFormat): string {
    if (format === 'chat_completions' || format === 'responses' || format === 'messages') {
      const override = this.config.endpoints?.[format]?.trim()
      if (override) return override
    }
    return this.config.baseUrl
  }

  /**
   * The wire format for a specific model: a per-model override (carried on
   * the model's capability metadata) takes precedence over the
   * provider/runtime format. Lets one provider mix chat completions and
   * Anthropic Messages models (e.g. OpenCode Go's minimax/qwen entries).
   */
  protected endpointFormatForModel(model: string): ModelEndpointFormat {
    return this.capabilitiesForModel(model).endpointFormat
  }

  protected modelReasoningFor(model: string): ModelCapabilityMetadata['reasoning'] | undefined {
    return this.capabilitiesForModel(model).reasoning
  }

  /** Per-model output-token cap from capability metadata, if declared. */
  protected maxOutputTokensFor(model: string): number | undefined {
    return this.capabilitiesForModel(model).maxOutputTokens
  }

  protected capabilitiesForModel(model: string) {
    return resolveCompatModelCapabilities({
      model,
      providerEndpointFormat: this.config.endpointFormat,
      modelCapabilities: this.config.modelCapabilities
    })
  }

  /**
   * Resolves the output-token cap for a request: an explicit request value
   * wins, then the per-model capability override, then the supplied default.
   */
  protected resolveMaxTokens(
    request: ModelRequest,
    model: string,
    fallback?: number
  ): number | undefined {
    return fitModelRequestOutput(request, this.config.modelCapabilities?.(model), fallback)
  }

  protected async postChatCompletion(
    url: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    signal: AbortSignal,
    trace: {
      request: ModelRequest
      round: LlmDebugRound | null
      endpointFormat: ModelEndpointFormat
      attempt: number
      reason:
        | 'initial'
        | 'transport_retry'
        | 'credential_refresh'
        | 'stream_options_fallback'
        | 'request_fallback'
      apiKey: string
      retryWebSocket?: boolean
      codexFallbackReason?: string
      codexWait?: { headersUntil: number; canReplay: boolean }
      gatewayRouting?: ModelRequest['gatewayRouting']
      paperReadOnly?: ModelRequest['paperReadOnly']
      googleWorkspaceData?: ModelRequest['googleWorkspaceData']
      routingBudget?: ModelRequest['routingBudget']
      beforeProviderDispatch?: ModelRequest['beforeProviderDispatch']
      beforeWireDispatch?: ModelRequest['beforeWireDispatch']
      onWireDispatch?: ModelRequest['onWireDispatch']
    }
  ): Promise<CompatPostResult> {
    if (trace.googleWorkspaceData) {
      try {
        trace.googleWorkspaceData.assertCurrent()
      } catch {
        return { kind: 'error', code: 'gmail_conversation_permission_changed', message: 'Gmail permission changed before model dispatch. Enable sharing for this private conversation to continue.',
          failure: { category: 'request', reason: 'request', failoverAllowed: false } }
      }
    }
    if (trace.paperReadOnly) {
      trace.paperReadOnly.assertCurrent()
      if (!trace.paperReadOnly.takeAttempt()) return { kind: 'error', code: 'paper_request_budget_exhausted',
        message: 'Paper reading permits one upstream request; explicitly submit again to retry.',
        failure: { category: 'request', reason: 'request', failoverAllowed: false } }
    }
    try { if (trace.beforeProviderDispatch) await trace.beforeProviderDispatch() } catch {
      return { kind: 'error', code: 'provider_configuration_changed', message: 'Provider configuration changed before dispatch; retry with the current configuration.',
        failure: { category: 'request', reason: 'request', requestSent: false,
          responseReceived: false, failoverAllowed: false } }
    }
    if (trace.gatewayRouting) {
      try {
        await trace.gatewayRouting.beforeDispatch?.()
        trace.gatewayRouting.assertCurrent?.()
      } catch (error) {
        return { kind: 'error', code: 'gateway_route_changed',
          message: error instanceof GatewayRouteChangedError ? error.message : 'Gateway provider configuration changed.',
          failure: { category: 'request', reason: 'request', failoverAllowed: false } }
      }
    }
    const takeAttempt = trace.routingBudget?.takeAttempt ?? trace.gatewayRouting?.takeAttempt
    if (takeAttempt && !takeAttempt()) {
      return { kind: 'error', code: 'route_attempt_budget_exhausted', message: 'Model routing attempt budget exhausted.',
        failure: { category: 'request', reason: 'request', failoverAllowed: false } }
    }
    if (this.config.presetSource === 'stepthesis' &&
        (trace.endpointFormat !== 'chat_completions' || url !== 'https://co.air-outer.com/v1/chat/completions')) {
      return { kind: 'error', code: 'provider_secret_scope_denied', message: 'StepThesis requires its official Chat Completions endpoint.',
        failure: { category: 'request', reason: 'request', requestSent: false, failoverAllowed: false } }
    }
    try { headers = protectInferenceHeaders({ headers, apiKey: trace.apiKey, protocol: trace.endpointFormat,
      authProfile: this.config.authProfile, headerProfile: this.config.headerProfile, userHeaderNames: Object.keys(this.config.customHeaders ?? {}), requestUrl: url,
      fallbackUrls: [this.config.baseUrl, ...Object.values(this.config.endpoints ?? {})] }) } catch (error) {
      return { kind: 'error', code: 'provider_secret_scope_denied', message: error instanceof ProviderSecretScopeError ? error.message : 'Provider authentication profile is invalid',
        failure: { category: 'request', reason: 'request', httpStatus: 403, failoverAllowed: false } }
    }
    const prepareStart = trace.codexWait ? performance.now() : 0
    if (trace.codexWait) headers = { ...headers }
    const transfer = trace.endpointFormat === 'responses' && this.codexSessionId && trace.codexWait
      ? await this.codexTransport.prepare(this.config, trace.request, url, headers, body,
          trace.retryWebSocket ? 'reconnect' : trace.reason === 'initial' ? 'initial' : 'disabled',
          trace.codexFallbackReason, trace.codexWait.headersUntil)
      : undefined
    if (!trace.codexFallbackReason && (this.config.codexTransport === 'websocket' || trace.retryWebSocket) &&
        transfer?.metrics.reason === 'handshake_failed') {
      transfer.finish(false)
      return { kind: 'response', response: beforeGenerationRefusal('handshake_failed') }
    }
    const socket = transfer?.socket
    if (trace.retryWebSocket && !socket) {
      transfer?.finish(false)
      return { kind: 'error', code: 'codex_websocket_reconnect_unavailable',
        message: 'ChatGPT WebSocket is no longer eligible for reconnect.',
        failure: { category: 'request', failoverAllowed: false, requestSent: false } }
    }
    // A recovery can only commit a streamed Responses result. Explicitly
    // negotiate SSE on this HTTP attempt, not on the WebSocket upgrade.
    if (trace.codexFallbackReason) headers = mergeHeadersCaseInsensitive(headers, { Accept: 'text/event-stream' })
    // Never stringify the entire transcript again on a proven delta. Admission
    // still sees the size of the full logical request, not the smaller frame.
    const bodyText = socket?.text ?? JSON.stringify(body)
    if (transfer && !socket) {
      const metrics = transfer.metrics
      metrics.fullBytes = metrics.sentBytes = Buffer.byteLength(bodyText)
      metrics.prepareMs ??= Math.round(performance.now() - prepareStart)
    }
    const compressed = transfer?.directHttp && !signal.aborted
      ? await compressCodexHttpBody(bodyText, headers, transfer.metrics) : undefined
    if (compressed) headers = { ...headers, 'Content-Encoding': 'zstd' }
    const traceRound = trace.round
    const traceSink = this.config.debugSink
    const traceRecord = traceRound && traceSink
      ? ignoreModelTraceFailure(() => traceSink.beginHttpAttempt(traceRound, {
          endpointFormat: trace.endpointFormat,
          attempt: trace.attempt,
          reason: trace.reason,
          url: socket?.url ?? url,
          headers: socket?.headers ?? headers,
          bodyText,
          codexTransfer: transfer?.metrics,
          secretValues: [trace.apiKey]
        }))
      : undefined
    try {
      // Connecting or compressing can yield to credential or route replacement.
      if (socket || transfer?.metrics.connectMs !== undefined || transfer?.directHttp) {
        try { await trace.beforeProviderDispatch?.() } catch {
          transfer?.finish(false)
          const message = 'Provider configuration changed before dispatch. Retry with the current configuration.'
          if (traceRound && traceSink && traceRecord) {
            ignoreModelTraceFailure(() => traceSink.captureHttpError(traceRecord, new Error(message)))
          }
          return { kind: 'error', code: 'provider_configuration_changed', message,
            failure: { category: 'request', failoverAllowed: false, requestSent: false, responseReceived: false } }
        }
      }
      trace.paperReadOnly?.assertCurrent()
      trace.googleWorkspaceData?.assertCurrent()
      trace.gatewayRouting?.assertCurrent?.()
      signal.throwIfAborted()
      if (trace.beforeWireDispatch) {
        const model = typeof body.model === 'string' ? body.model : this.config.model
        const output = body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens
        const maxOutputTokens = typeof output === 'number' && Number.isSafeInteger(output) && output > 0 ? output : undefined
        // A declared context ceiling bounds text input. Media/provider-owned state has no such contract.
        const unbounded = modelInputHasNoTextBound(body)
        await trace.beforeWireDispatch({ providerId: this.config.providerId ?? 'default', model,
          protocol: trace.endpointFormat, maxOutputTokens,
          ...(!unbounded && this.config.inputTokenUpperBound ? { inputUpperBound: this.config.inputTokenUpperBound } : {}),
          estimatedTokens: Math.ceil((transfer?.metrics.fullBytes ?? Buffer.byteLength(bodyText)) / 3) + (maxOutputTokens ?? 4096) })
      }
      if (trace.gatewayRouting?.beforeDispatch) await trace.gatewayRouting.beforeDispatch()
      trace.paperReadOnly?.assertCurrent()
      trace.googleWorkspaceData?.assertCurrent()
      trace.gatewayRouting?.assertCurrent?.()
      signal.throwIfAborted()
      if (socket && !socket.ready()) {
        transfer?.finish(false)
        const response = beforeGenerationRefusal('socket_closed_before_dispatch')
        if (traceRound && traceSink && traceRecord) {
          ignoreModelTraceFailure(() => traceSink.captureHttpError(traceRecord, new Error('Socket closed before dispatch')))
        }
        return { kind: 'response', response }
      }
      // Share the configured wait across transport retries. In particular, a
      // five-minute headers timeout must not restart the clock on each POST.
      const headersMs = Math.min(trace.codexFallbackReason ? 120_000 : Infinity,
        (trace.codexWait?.headersUntil ?? Infinity) - Date.now())
      if (headersMs <= 0) throw new CodexHeadersTimeout(!!trace.codexFallbackReason)
      trace.onWireDispatch?.()
      // The observer is synchronous but can revoke consent or replace credentials itself.
      trace.googleWorkspaceData?.assertCurrent()
      const options: RequestInit = { method: 'POST', redirect: 'error', headers, body: compressed ?? bodyText, signal,
        // Only a verified direct connection may bypass the ambient dispatcher.
        ...(transfer?.directHttp ? { dispatcher: codexHttpDispatcher() } : {}) } as RequestInit
      const markResponse = trace.request[kunWireTiming]?.(transfer?.metrics.connectMs)
      const pending = socket ? socket.send(headersMs) : trace.codexWait || trace.codexFallbackReason
        ? this.postCodexHttp(url, options, signal, headersMs, !!trace.codexFallbackReason)
        : this.fetchImpl(url, options)
      // Delayed progress keeps fast requests off the persistence queue.
      const waiting = transfer && setTimeout(() => {
        if (!signal.aborted) trace.request[kunAgentTransfer]?.(socket ? 'WebSocket' : 'HTTP')
      }, 1_500)
      let response = await (waiting ? pending.finally(() => clearTimeout(waiting)) : pending)
      markResponse?.()
      if (traceRound && traceSink && traceRecord) {
        ignoreModelTraceFailure(() => {
          traceSink.captureHttpResponse(traceRound, traceRecord, response)
        })
      }
      if (trace.codexFallbackReason && response.ok) {
        const limits = normalizeModelStreamLimits(this.config.streamLimits)
        const recovery = await codexHttpRecoveryResponse(response, trace.codexFallbackReason, signal,
          Math.min(limits.maxBufferBytes, limits.maxTotalBytes), normalizeStreamIdleTimeoutMs(this.config.streamIdleTimeoutMs))
        if (recovery.kind === 'error') {
          transfer?.finish(false)
          return recovery
        }
        response = recovery.response
      }
      // Full tracing clones the Response and replaces its body stream.
      // Bind the continuation and replay guard to the decoder's final stream.
      transfer?.observe(response)
      return { kind: 'response', response }
    } catch (error) {
      transfer?.finish(false)
      if (error instanceof CodexHeadersTimeout && !signal.aborted) {
        if (traceRecord) ignoreModelTraceFailure(() => traceSink?.captureHttpError(traceRecord, error))
        return { kind: 'error', code: trace.codexFallbackReason ? 'codex_http_recovery_headers_timeout' : 'model_provider_unreachable',
          message: error.message, failure: { category: 'timeout', failoverAllowed: false,
            ...(trace.codexFallbackReason ? { responsePhase: 'interrupted' } : {}) } }
      }
      if (error instanceof GatewayBudgetError) return budgetRefusalChunk(error)
      if (error instanceof GatewayRouteChangedError) {
        return { kind: 'error', code: 'gateway_route_changed', message: error.message,
          failure: { category: 'request', reason: 'request', failoverAllowed: false } }
      }
      if (traceRecord) {
        ignoreModelTraceFailure(() => traceSink?.captureHttpError(traceRecord, error))
      }
      if (socket) {
        return { kind: 'error', code: 'codex_websocket_interrupted',
          message: 'Codex WebSocket request interrupted. Check the turn before retrying.',
          ...(transfer?.transportInterrupted() ? { codexTransportInterrupted: true } : {}),
          failure: { category: 'network', failoverAllowed: false } }
      }
      const message = describeTransportFailure(error)
      // Only blame the proxy for genuine transport failures. A user-initiated
      // abort (turn cancelled, idle-timeout watchdog) also surfaces here as an
      // AbortError but has nothing to do with the proxy — don't send the user
      // chasing a proxy that is working fine.
      const aborted = error instanceof Error && error.name === 'AbortError'
      const proxyHint = !aborted && this.config.modelProxyUrl?.trim()
        ? '. Check the configured model-request proxy in Settings > Providers.'
        : ''
      const timeout = /timeout|timed out/i.test(message)
      return {
        kind: 'error',
        code: 'model_provider_unreachable',
        message: `model provider did not return a response from ${redactUrlForLog(url)}: ${message}${proxyHint}`,
        failure: { category: timeout ? 'timeout' : 'network', failoverAllowed: !aborted && trace.codexWait?.canReplay !== false }
      }
    }
  }

  private async postCodexHttp(url: string, options: RequestInit, signal: AbortSignal,
    headersMs: number, recovery: boolean): Promise<Response> {
    const timeout = new AbortController()
    const timer = headersMs <= 2_147_483_647
      ? setTimeout(() => timeout.abort(new CodexHeadersTimeout(recovery)), headersMs) : undefined
    timer?.unref?.()
    const attemptSignal = AbortSignal.any([signal, timeout.signal])
    try {
      attemptSignal.throwIfAborted()
      return await new Promise<Response>((resolve, reject) => {
        const abort = () => reject(attemptSignal.reason)
        attemptSignal.addEventListener('abort', abort, { once: true })
        const finish = () => attemptSignal.removeEventListener('abort', abort)
        void Promise.resolve().then(() => {
          attemptSignal.throwIfAborted()
          return this.fetchImpl(url, { ...options, signal: attemptSignal })
        }).then(response => {
          finish()
          if (attemptSignal.aborted) void response.body?.cancel().catch(() => {})
          else resolve(response)
        }, error => {
          finish()
          reject(error)
        })
      })
    } finally {
      // Receiving headers ends this deadline, not the user's ability to stop
      // the response stream. The stream reader has its own idle timer.
      clearTimeout(timer)
    }
  }

  protected buildHeaders(
    stream: boolean,
    endpointFormat: ModelEndpointFormat,
    responsesLite = false,
    credentials: {
      apiKey: string
      headers?: Record<string, string>
    } = {
      apiKey: this.config.apiKey,
      headers: this.config.headers
    },
    runtimeHeaders?: Record<string, string>
  ): Record<string, string> {
    const protectedHeaders = {
      ...(this.config.headers ?? {}),
      ...(credentials.headers ?? {})
    }
    // Protected credentials are resolved before every request and may
    // materialize a fresh session_id. Keep transport identity owned by this
    // client so credential refresh cannot invalidate Codex prompt routing.
    if (this.codexSessionId) protectedHeaders.session_id = this.codexSessionId
    return buildCompatRequestHeaders({
      apiKey: credentials.apiKey,
      customHeaders: this.config.customHeaders,
      protectedHeaders,
      runtimeHeaders,
      stream,
      endpointFormat,
      responsesLite,
      requestUrl: this.baseUrlForFormat(endpointFormat)
    })
  }

  protected async classifyHttpError(
    status: number,
    text: string,
    retryAfter?: string | null,
    headers?: FailureHeaderSource
  ) {
    return classifyCompatHttpError({
      status,
      text,
      baseUrl: this.config.baseUrl,
      fetchImpl: this.fetchImpl,
      retryAfter,
      headers
    })
  }

  protected logHttpFailure(input: {
    url: string
    status: number
    body: string
    endpointFormat: ModelEndpointFormat
    configuredEndpointFormat: ModelEndpointFormat
    model: string
  }): void {
    console.warn('[kun:model] model HTTP request failed', compatHttpFailureLog({
      provider: this.provider,
      status: input.status,
      model: input.model,
      configuredModel: this.config.model,
      baseUrl: this.config.baseUrl,
      requestUrl: input.url,
      endpointFormat: input.endpointFormat,
      configuredEndpointFormat: input.configuredEndpointFormat,
      body: input.body
    }))
  }

  protected buildRequestBody(
    request: ModelRequest,
    stream: boolean,
    options: {
      endpointFormat?: ModelEndpointFormat
      includeStreamUsage?: boolean
      forceReasoningRoundTrip?: boolean
      dropUnreplayableResponsesToolRounds?: boolean
    } = {}
  ): Record<string, unknown> {
    const requestModel = request.model?.trim()
    const model = requestModel || this.config.model
    const messages = this.collectMessages(request, model, options.forceReasoningRoundTrip === true)
    const endpointFormat = options.endpointFormat ?? this.endpointFormat()
    const tools = normalizeToolSpecs(request.tools)
    const reasoning = this.modelReasoningFor(model)
    const isCodex = isCodexEndpoint(this.config.baseUrl)
    const isCodexLite = isCodex && this.capabilitiesForModel(model).responsesMode === 'lite'
    const codexAgent = isCodex && endpointFormat === 'responses' &&
      isCodexAgentRequest(this.config, request, normalizeCodexResponsesUrl(this.config.baseUrl))
    const codecs = createCompatRequestCodecs(codexAgent)
    const wireModel = this.capabilitiesForModel(model).wireModelId
    // A direct subscription can have more specific metadata than the composer.
    // Never infer consent from tools alone or override a pool decision.
    const capability = codexAgent && !isCodexLite && !request.routeSelection && tools.length &&
      request[kunUltraMode]?.allowParallelTools && !request.requiredToolName && request.parallelToolCalls === undefined
      ? this.config.modelCapabilities?.(model) : undefined
    const parallel = capability?.supportsToolCalling && capability.parallelTools === true &&
      capabilityFieldKnown(capability, 'supportsToolCalling') && capabilityFieldKnown(capability, 'parallelTools')
    return codecs.build({
      request: parallel ? { ...request, parallelToolCalls: true } : request,
      model,
      ...(wireModel && wireModel !== model ? { wireModel } : {}),
      messages,
      tools,
      stream,
      endpointFormat,
      includeStreamUsage: options.includeStreamUsage,
      baseUrl: this.config.baseUrl,
      reasoning,
      maxTokens: this.resolveMaxTokens(request, model),
      isCodex,
      isCodexLite,
      serviceTiers: this.capabilitiesForModel(model).serviceTiers,
      codexNativeImageGeneration: codexModelSupportsNativeImageGeneration(model),
      ...(options.dropUnreplayableResponsesToolRounds === true
        ? { dropUnreplayableResponsesToolRounds: true }
        : {})
    })
  }

  protected collectMessages(
    request: ModelRequest,
    model: string,
    forceReasoningRoundTrip = false
  ): ChatMessage[] {
    return projectCompatMessages(request, {
      historyLimit: this.config.historyLimit,
      thinkingMode: forceReasoningRoundTrip || requiresReasoningRoundTrip(
        request.reasoningEffort,
        model,
        this.config.baseUrl,
        this.modelReasoningFor(model)
      ),
      strictThinkingToolReplay: isDeepSeekHost(this.config.baseUrl),
      supportsImages: this.modelSupportsImageInput(model)
    })
  }

  /**
   * Whether the resolved model accepts image input. Tool-result images are
   * only forwarded as real image parts to vision models; text-only models
   * get a text summary instead. Defaults to true when no capability
   * resolver is configured (the runtime always sets one).
   */
  protected modelSupportsImageInput(model: string): boolean {
    if (!this.config.modelCapabilities) return true
    return this.capabilitiesForModel(model).supportsVision
  }

  protected mapUsage(usage: Record<string, unknown>, model = this.config.model): UsageSnapshot {
    return normalizeCompatUsage({
      usage,
      model,
      providerBaseUrl: this.config.baseUrl,
      ...(this.config.billingKind ? { billingKind: this.config.billingKind } : {}),
      ...(this.capabilitiesForModel(model).pricing
        ? { catalogPricing: this.capabilitiesForModel(model).pricing }
        : {})
    })
  }

  protected parseToolArguments(raw: string): Record<string, unknown> {
    return repairToolArguments(raw).arguments
  }
}

/**
 * Native fetch intentionally exposes a terse "fetch failed" wrapper. Keep
 * the underlying cause when available so a connection failure explains why
 * the provider never responded (DNS, TLS, timeout, and similar cases).
 */
function describeTransportFailure(error: unknown): string {
  const messages: string[] = []
  let current: unknown = error
  for (let depth = 0; current && depth < 4; depth += 1) {
    const candidate = current as { message?: unknown; cause?: unknown; code?: unknown }
    const message = typeof candidate.message === 'string' ? candidate.message.trim() : ''
    const code = typeof candidate.code === 'string' ? candidate.code.trim() : ''
    const detail = [message, code && !message.includes(code) ? `(${code})` : ''].filter(Boolean).join(' ')
    if (detail && !messages.includes(detail)) messages.push(detail)
    current = candidate.cause
  }
  return messages.join(' → ').slice(0, 1_024) || 'unknown transport failure'
}
