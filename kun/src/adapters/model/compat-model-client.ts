import { GMAIL_CONVERSATION_RECIPIENT } from '../../contracts/gmail.js'
import { modelRequestCapacityFailure } from './model-request-capacity.js'
import { codexPreGenerationRefusal } from './codex-socket.js'
import { isCodexAgentRequest, isCodexSubscription } from './codex-transport.js'
import { serialToolStream } from './serial-tool-stream.js'
import { observeModelAttempts } from './model-attempt-observer.js'
import type { AgentToolProfile, AgentToolRoute, GoogleWorkspaceModelFence, ModelClient, ModelRequest, ModelStreamChunk } from '../../ports/model-client.js'
import { goalContextTexts } from '../../contracts/items.js'
import { startLlmDebugRoundIfEnabled, type LlmDebugRound } from '../../services/llm-debug-recorder.js'
import { exponentialRetryDelayMs, normalizeModelRequestRetryConfig, sleepWithAbort } from './compat-retry-policy.js'
import { CompatModelStreamingClient } from './compat-model-client-stream.js'
import { materializeCompatNonStreaming } from './compat-model-client-stream-payloads.js'
import { summarizeModelRetryFailure } from './model-retry-failure-summary.js'
import { summarizeHttpErrorBody } from './compat-http-diagnostics.js'
import {
  httpFailureRetryDecision,
  rateLimitRecoverySuffix,
  retryDelayForBudget
} from './failure-reason.js'
import type { ChatCompletionResponse, CompatPostResult } from './compat-model-types.js'
import {
  buildModelEndpointUrl,
  ignoreModelTraceFailure,
  isCodexEndpoint,
  isStreamRequiredError,
  normalizeCodexResponsesUrl,
  normalizeModelStreamLimits,
  normalizeStreamIdleTimeoutMs,
  openCodeSessionRuntimeHeaders,
  readLimitedResponseJson,
  readLimitedResponseText,
  shouldDropUnreplayableToolRounds,
  shouldRetryWithoutSamplingParams,
  shouldRetryWithoutStreamUsage,
  shouldRetryWithReasoningRoundTrip,
  stripSamplingFromBody,
  warnModelTraceFailure
} from './compat-model-support.js'
import { resolveModelEndpointFormat, usesChatCompletionsShape } from '../../contracts/model-endpoint-format.js'
import { gatewaySafeModelChunk, gatewaySafeThrownError } from './gateway-model-privacy.js'

export { redactUrlForLog } from './compat-http-diagnostics.js'
export { DEFAULT_MODEL_STREAM_LIMITS, type ModelStreamLimits } from './model-stream-resource-budget.js'
export { DEFAULT_STREAM_IDLE_TIMEOUT_MS } from './compat-model-support.js'
export type { CompatModelClientConfig } from './compat-model-types.js'

/** Multi-provider HTTP model client with compatible endpoint formats. */
export class CompatModelClient extends CompatModelStreamingClient implements ModelClient {
  agentToolProfile({ model }: AgentToolRoute): AgentToolProfile | undefined {
    if (!this.codexSessionId || this.config.fetchImpl ||
        (this.config.customEndpointProtocol && this.config.customEndpointProtocol !== 'responses')) return
    const format = this.endpointFormatForModel(model)
    const url = this.config.customEndpointProtocol ? this.config.baseUrl
      : buildModelEndpointUrl(this.baseUrlForFormat(format), format)
    if (!isCodexSubscription(this.config, url)) return
    return { directLookups: true, mcpSchemaThreshold: this.config.codexMcpSchemaThreshold ?? 24 }
  }

  paperReadOnlyDispatchGuard(): () => void { return () => undefined }

  googleWorkspaceDispatchGuard(_request: Pick<ModelRequest, 'model' | 'providerId'>): GoogleWorkspaceModelFence {
    return Object.assign(() => undefined, { mode: 'configured-models' as const, recipient: GMAIL_CONVERSATION_RECIPIENT })
  }

  stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
    if (request.googleWorkspaceData) {
      request.googleWorkspaceData.assertCurrent()
    }
    const stream = (current: ModelRequest) => current.parallelToolCalls === false
      ? serialToolStream(this.streamObserved(current)) : this.streamObserved(current)
    return request.attemptObserver ? observeModelAttempts(request, stream) : stream(request)
  }

  private async *streamObserved(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
    // Private utility and restricted request content never enters prompt diagnostics.
    if (request.privateModelUtility || request.gatewayRouting || request.paperReadOnly || request.googleWorkspaceData) {
      try {
        for await (const chunk of this.streamInner(request, null)) {
          const safe = gatewaySafeModelChunk(this.attributeUsage(chunk, request))
          yield (request.paperReadOnly || request.googleWorkspaceData) && safe.kind === 'error'
            ? { ...safe, message: safe.message.replace('Gateway upstream', request.googleWorkspaceData ? 'Gmail model' : 'Paper model') } : safe
        }
      } catch (error) {
        if (!request.abortSignal.aborted) yield gatewaySafeThrownError(error)
      }
      return
    }
    const sink = this.config.debugSink
    if (!sink) {
      for await (const chunk of this.streamInner(request, null)) {
        yield this.attributeUsage(chunk, request)
      }
      return
    }
    const round = await startLlmDebugRoundIfEnabled(sink, {
      threadId: request.threadId,
      turnId: request.turnId,
      provider: this.provider,
      model: request.model?.trim() || this.config.model,
      ...(request.trace
        ? {
            roundId: request.trace.roundId,
            step: request.trace.step,
            purpose: request.trace.purpose
          }
        : {}),
      toolCatalog: request.tools.map((tool) => ({
        name: tool.name,
        ...(tool.providerKind ? { providerKind: tool.providerKind } : {}),
        ...(tool.providerId ? { providerId: tool.providerId } : {})
      })),
      redactedRequestValues: [
        ...goalContextTexts(request.history),
        ...(request.redactedRequestValues ?? [])
      ]
    }, warnModelTraceFailure)
    if (!round) {
      for await (const chunk of this.streamInner(request, null)) {
        yield this.attributeUsage(chunk, request)
      }
      return
    }
    try {
      for await (const chunk of this.streamInner(request, round)) {
        const attributed = this.attributeUsage(chunk, request)
        ignoreModelTraceFailure(() => sink.captureChunk(round, attributed))
        yield attributed
      }
    } finally {
      try {
        await sink.finish(round)
      } catch {
        warnModelTraceFailure()
      }
    }
  }

  private attributeUsage(chunk: ModelStreamChunk, request: ModelRequest): ModelStreamChunk {
    if (chunk.kind !== 'usage') return chunk
    const configuredProviderId = this.config.providerId?.trim()
    const requestProviderId = request.providerId?.trim()
    const actualProviderId = configuredProviderId || (
      requestProviderId && requestProviderId !== 'default' ? requestProviderId : undefined
    )
    return {
      ...chunk,
      usage: {
        ...chunk.usage,
        ...(actualProviderId ? { actualProviderId } : {}),
        ...(request.serviceTier === 'priority' ? { serviceTier: 'priority' as const } : {})
      }
    }
  }

  private async *streamInner(
    request: ModelRequest,
    round: LlmDebugRound | null
  ): AsyncIterable<ModelStreamChunk> {
    if (request.abortSignal.aborted) return
    const requestModel = request.model?.trim() || this.config.model
    const capacityFailure = modelRequestCapacityFailure(request, this.config.modelCapabilities?.(requestModel))
    if (capacityFailure) { yield capacityFailure; return }
    // Resolve the wire format per request model: a single provider (e.g.
    // OpenCode Go) can route some models to chat completions and others to
    // Anthropic Messages. Falls back to the provider/runtime format.
    const configuredEndpointFormat = this.endpointFormatForModel(requestModel)
    const isCodex = isCodexEndpoint(this.config.baseUrl)
    // Legacy Codex profiles stored `.../codex` + `responses` (or a bare
    // custom path without `/responses`). Normalize before format inference so
    // chat does not fail the custom-endpoint suffix check or hit `/v1/responses`.
    const resolveBaseUrl = isCodex
      ? normalizeCodexResponsesUrl(this.config.baseUrl)
      : this.config.baseUrl
    const endpointFormat = this.config.customEndpointProtocol ?? resolveModelEndpointFormat(
      isCodex ? 'custom_endpoint' : configuredEndpointFormat,
      resolveBaseUrl
    )
    if (!endpointFormat) {
      yield {
        kind: 'error',
        message: 'custom full endpoint URL must end with /chat/completions, /completions, /responses, or /messages'
      }
      return
    }
    let url = this.config.customEndpointProtocol ? this.config.baseUrl
      : buildModelEndpointUrl(this.baseUrlForFormat(configuredEndpointFormat), configuredEndpointFormat)
    // Codex Responses only accepts streamed requests; explicit stream:false
    // callers (subagents, background distillations) get forced streaming.
    const stream = request.fim ? false : isCodex ? true : (request.stream ?? !this.config.nonStreaming)
    let body = this.buildRequestBody(request, stream, { endpointFormat })
    if (request.fim) {
      const endpoint = new URL(this.config.baseUrl)
      if (endpoint.hostname !== 'api.deepseek.com' || configuredEndpointFormat !== 'chat_completions') {
        yield { kind: 'error', code: 'fim_unsupported', message: 'The selected connection does not support fill-in-middle completion.' }
        return
      }
      endpoint.pathname = '/beta/completions'
      url = endpoint.toString()
      body = { model: requestModel, prompt: request.fim.prompt, suffix: request.fim.suffix,
        stream: false, max_tokens: this.resolveMaxTokens(request, requestModel, 256), temperature: request.temperature ?? 0 }
    }
    let credentials: { apiKey: string; headers?: Record<string, string>; refreshable: boolean }
    try {
      credentials = this.config.resolveCredentials
        ? await this.config.resolveCredentials()
        : { apiKey: this.config.apiKey, headers: this.config.headers, refreshable: false }
    } catch (error) {
      yield {
        kind: 'error',
        code: 'credential_refresh_failed',
        message: error instanceof Error ? error.message : String(error)
      }
      return
    }
    const responsesLite = isCodexEndpoint(this.config.baseUrl) &&
      this.capabilitiesForModel(requestModel).responsesMode === 'lite'
    const runtimeHeaders = openCodeSessionRuntimeHeaders({
      presetSource: this.config.presetSource,
      providerId: this.config.providerId,
      baseUrl: this.config.baseUrl
    }, request.threadId)
    let headers = this.buildHeaders(stream, endpointFormat, responsesLite, credentials, runtimeHeaders)
    const retry = normalizeModelRequestRetryConfig(this.config.retry)
    const modelStreamLimits = normalizeModelStreamLimits(this.config.streamLimits)
    const maxErrorBodyBytes = Math.min(modelStreamLimits.maxTotalBytes, 1 * 1024 * 1024)
    const retryStatuses = new Set(retry.httpStatusCodes)
    // A per-request retry ceiling (probes pass 0 to fail fast without
    // burning failover state) caps the configured budget.
    const maxRetryAttempts = request.maxRetryAttempts !== undefined
      ? Math.min(retry.maxAttempts, request.maxRetryAttempts)
      : retry.maxAttempts
    // Only client-side functions are staged locally. A provider-hosted tool
    // could already have executed when the connection disappeared.
    const canReplayCodex = body.tools === undefined || (Array.isArray(body.tools) && body.tools.every(
      tool => tool?.type === 'function'
    ))
    const startedAt = Date.now()
    const idleMs = normalizeStreamIdleTimeoutMs(this.config.streamIdleTimeoutMs)
    const codexWait = isCodex && isCodexAgentRequest(this.config, request, url)
      ? { canReplay: canReplayCodex, headersUntil: Math.min(
        idleMs ? startedAt + idleMs : Infinity, request.deadlineAt ?? Infinity, request.routingBudget?.deadlineAt ?? Infinity
      ) }
      : undefined
    let attemptOrdinal = 0
    const post = (
      requestBody: Record<string, unknown>,
      reason: 'initial' | 'transport_retry' | 'credential_refresh' | 'stream_options_fallback' | 'request_fallback',
      codex?: { retryWebSocket?: boolean; codexFallbackReason?: string }
    ) => this.postChatCompletion(url, headers, requestBody, request.abortSignal, {
      round,
      request,
      endpointFormat,
      attempt: ++attemptOrdinal,
      reason,
      apiKey: credentials.apiKey,
      codexWait,
      ...codex,
      ...(request.gatewayRouting ? { gatewayRouting: request.gatewayRouting } : {}),
      ...(request.paperReadOnly ? { paperReadOnly: request.paperReadOnly } : {}),
      ...(request.googleWorkspaceData ? { googleWorkspaceData: request.googleWorkspaceData } : {}),
      ...(request.routingBudget ? { routingBudget: request.routingBudget } : {}),
      beforeProviderDispatch: request.beforeProviderDispatch,
      beforeWireDispatch: request.beforeWireDispatch,
      onWireDispatch: request.onWireDispatch
    })
    // A refused auto upgrade should not pay the explicit WebSocket mode's
    // backoff ladder. A replay after dispatch still requires a retry budget
    // and the existing no-output / no-hosted-tools checks.
    const autoTransport = (this.config.codexTransport ?? 'auto') === 'auto'
    const maxWebSocketRetries = Math.min(autoTransport ? 2 : 5, maxRetryAttempts)
    // Allow fast reconnects, but do not spend five more long uploads on a
    // broken socket path before trying HTTP. Never cut off a live response.
    const reconnectUntil = Math.min(startedAt + 120_000, codexWait?.headersUntil ?? Infinity)
    const codexInterruption = { code: 'stream_interrupted', retryWebSocket: true }
    let webSocketRetries = 0
    const retryCodex = async function* (
      refusal: { code: string; retryWebSocket: boolean }, afterStreamInterruption: boolean
    ): AsyncGenerator<ModelStreamChunk, { result: CompatPostResult; viaHttp: boolean } | undefined> {
      while (!request.abortSignal.aborted) {
        if (codexWait && Date.now() >= codexWait.headersUntil) {
          return { viaHttp: false, result: {
            kind: 'error', code: 'model_provider_unreachable',
            message: 'ChatGPT did not respond within the configured wait time. Check your network or proxy.',
            failure: { category: 'timeout', failoverAllowed: false }
          } }
        }
        const delayMs = Math.min(5_000, exponentialRetryDelayMs(retry.initialDelayMs, webSocketRetries))
        const mayReconnect = refusal.retryWebSocket && (!autoTransport || afterStreamInterruption)
        if (!mayReconnect || webSocketRetries >= maxWebSocketRetries || Date.now() + delayMs >= reconnectUntil) {
          if (afterStreamInterruption) {
            yield { kind: 'retrying', attempt: 1, maxAttempts: 1, delayMs: 0, reason: 'stream_transport',
              failureSummary: 'ChatGPT WebSocket unavailable; retrying once over HTTP.' }
            if (request.abortSignal.aborted) return
          }
          const codexFallbackReason = afterStreamInterruption ? 'stream_interrupted' : refusal.code
          return { result: await post(body, 'request_fallback', { codexFallbackReason }), viaHttp: true }
        }
        yield { kind: 'retrying', attempt: ++webSocketRetries, maxAttempts: maxWebSocketRetries, delayMs,
          reason: afterStreamInterruption ? 'stream_transport' : 'network',
          failureSummary: `ChatGPT WebSocket: ${refusal.code}` }
        if (await sleepWithAbort(delayMs, request.abortSignal) || request.abortSignal.aborted) return
        if (Date.now() >= reconnectUntil) continue
        const result = await post(body, 'transport_retry', { retryWebSocket: true })
        if (result.kind === 'response') {
          const nextRefusal = codexPreGenerationRefusal(result.response)
          if (nextRefusal) {
            void result.response.body?.cancel().catch(() => {})
            refusal = nextRefusal
            continue
          }
        } else if (canReplayCodex && result.codexTransportInterrupted) {
          // This replacement socket died before exposing a response stream.
          afterStreamInterruption = true
          refusal = codexInterruption
          continue
        }
        return { result, viaHttp: false }
      }
    }
    let result = await post(body, 'initial')
    // A zero retry ceiling alone still permits auth/format recovery and diagnostic probes.
    if (request.disableHttpRecovery && result.kind === 'response' && !result.response.ok) {
      void result.response.body?.cancel().catch(() => {})
      yield { kind: 'error', code: 'upstream_error', message: 'The model request failed.',
        failure: { category: 'unknown', httpStatus: result.response.status, failoverAllowed: false } }
      return
    }
    let codexHttpFallback = false
    if (result.kind === 'response') {
      const refusal = codexPreGenerationRefusal(result.response)
      if (refusal) {
        void result.response.body?.cancel().catch(() => {})
        const retried = yield* retryCodex(refusal, false)
        if (!retried) return
        result = retried.result
        codexHttpFallback = retried.viaHttp
      }
    } else if (canReplayCodex && maxRetryAttempts > 0 && result.codexTransportInterrupted) {
      const retried = yield* retryCodex(codexInterruption, true)
      if (!retried) return
      result = retried.result
      codexHttpFallback = retried.viaHttp
    }
    let transportRetryAttempt = 0
    let credentialRefreshAttempted = false
    let terminalErrorBody: { text: string; exceeded: boolean } | undefined
    let rateLimitRecoveryMs: number | undefined
    while (!codexHttpFallback) {
      if (result.kind === 'error') {
        // With declared failover alternatives a same-target network retry is
        // capped at one fast attempt — waiting out backoff just delays the
        // switch the user configured.
        const failoverCap = (request.failover?.alternatives ?? 0) > 0
          ? Math.min(1, maxRetryAttempts)
          : maxRetryAttempts
        if (
          request.abortSignal.aborted ||
          result.failure.failoverAllowed === false ||
          transportRetryAttempt >= failoverCap
        ) break
        const nextAttempt = transportRetryAttempt + 1
        // One dropped ChatGPT connection is usually transient. Replace it
        // quickly and only surface the failure if the second attempt fails too.
        const quiet = !!codexWait && transportRetryAttempt === 0
        const delayMs = quiet ? Math.min(200, retry.initialDelayMs) : Math.min(
          (request.failover?.alternatives ?? 0) > 0 ? 3_000 : Number.MAX_SAFE_INTEGER,
          exponentialRetryDelayMs(retry.initialDelayMs, transportRetryAttempt - (codexWait ? 1 : 0))
        )
        if (codexWait && Date.now() + delayMs >= codexWait.headersUntil) break
        const failureSummary = summarizeModelRetryFailure(result.message, [credentials.apiKey])
        if (quiet) console.warn('[kun:model] retrying ChatGPT request after a connection failure', failureSummary)
        else yield {
          kind: 'retrying',
          attempt: nextAttempt,
          maxAttempts: maxRetryAttempts,
          delayMs,
          reason: 'network',
          ...(failureSummary ? { failureSummary } : {})
        }
        const aborted = await sleepWithAbort(delayMs, request.abortSignal)
        if (aborted || request.abortSignal.aborted) {
          return
        }
        transportRetryAttempt = nextAttempt
        result = await post(body, 'transport_retry')
        continue
      }
      if (result.response.ok) break
      if (
        result.response.status === 401 &&
        credentials.refreshable &&
        this.config.resolveCredentials &&
        !credentialRefreshAttempted
      ) {
        credentialRefreshAttempted = true
        // A cloned response can keep cancel() pending until tracing finishes
        // this round. Start cleanup without blocking the credential refresh.
        void result.response.body?.cancel().catch(() => {})
        if (request.abortSignal.aborted) return
        try {
          credentials = await this.config.resolveCredentials(credentials.apiKey)
        } catch (error) {
          yield {
            kind: 'error',
            code: 'credential_refresh_failed',
            message: error instanceof Error ? error.message : String(error)
          }
          return
        }
        headers = this.buildHeaders(stream, endpointFormat, responsesLite, credentials, runtimeHeaders)
        result = await post(body, 'credential_refresh')
        continue
      }
      if (!retryStatuses.has(result.response.status)) break
      // Read the body once: the failure classifier and any terminal error
      // report share it, so a consumed response never gets read twice.
      const status = result.response.status
      const errorBody = await readLimitedResponseText(result.response, maxErrorBodyBytes, {
        signal: request.abortSignal,
        idleTimeoutMs: 30_000
      })
      if (request.abortSignal.aborted) return
      const { classification, budget } = httpFailureRetryDecision({
        status,
        body: errorBody.exceeded ? '' : errorBody.text,
        headers: result.response.headers,
        alternatives: request.failover?.alternatives,
        policyMaxAttempts: maxRetryAttempts
      })
      if (transportRetryAttempt >= budget.maxAttempts) {
        // Long rate-limit waits surface the recovery instant so the user can
        // retry deliberately instead of watching the turn stall.
        if (classification.reason === 'rate') {
          rateLimitRecoveryMs = classification.retryAfterMs
        }
        terminalErrorBody = errorBody
        break
      }
      const delayMs = retryDelayForBudget({
        response: result.response,
        budget,
        initialDelayMs: retry.initialDelayMs,
        attempt: transportRetryAttempt
      })
      const failureSummary = errorBody.exceeded
        ? `model error response exceeded ${maxErrorBodyBytes} bytes`
        : summarizeModelRetryFailure(summarizeHttpErrorBody(errorBody.text), [credentials.apiKey])
      yield {
        kind: 'retrying',
        status,
        attempt: transportRetryAttempt + 1,
        maxAttempts: maxRetryAttempts,
        delayMs,
        ...(failureSummary ? { failureSummary } : {})
      }
      const aborted = await sleepWithAbort(delayMs, request.abortSignal)
      if (aborted || request.abortSignal.aborted) {
        return
      }
      transportRetryAttempt += 1
      result = await post(body, 'transport_retry')
    }
    if (result.kind === 'error') {
      // Abort (user stop / tool cancel / host shutdown) owns the terminal
      // outcome. Do not surface the racing transport error as a turn failure.
      if (request.abortSignal.aborted) return
      yield {
        kind: 'error',
        message: result.message,
        ...(result.code ? { code: result.code } : {}),
        failure: codexHttpFallback ? { ...result.failure, failoverAllowed: false } : result.failure
      }
      return
    }
    let response = result.response
    if (!response.ok) {
      const errorBody = terminalErrorBody ?? await readLimitedResponseText(response, maxErrorBodyBytes, {
        signal: request.abortSignal,
        idleTimeoutMs: 30_000
      })
      if (request.abortSignal.aborted) return
      if (errorBody.exceeded) {
        yield {
          kind: 'error',
          message: `model error response exceeded ${maxErrorBodyBytes} bytes`,
          code: 'response_body_too_large'
        }
        return
      }
      const text = errorBody.text
      let forcedStream = false
      let retryBody: Record<string, unknown> | null = null
      let retryReason: 'stream_options_fallback' | 'request_fallback' = 'request_fallback'
      if (!stream && isStreamRequiredError(response.status, text)) {
        forcedStream = true
        headers = this.buildHeaders(true, endpointFormat, responsesLite, credentials, runtimeHeaders)
        retryBody = this.buildRequestBody(request, true, { endpointFormat })
      } else if (shouldRetryWithoutSamplingParams(response.status, text, body)) {
        retryBody = stripSamplingFromBody(body)
        retryReason = 'stream_options_fallback'
      } else if (
        usesChatCompletionsShape(endpointFormat) &&
        shouldRetryWithoutStreamUsage(response.status, text, body)
      ) {
        retryBody = this.buildRequestBody(request, stream, { endpointFormat, includeStreamUsage: false })
        retryReason = 'stream_options_fallback'
      } else if (
        usesChatCompletionsShape(endpointFormat) &&
        shouldRetryWithReasoningRoundTrip(response.status, text, body)
      ) {
        retryBody = this.buildRequestBody(request, stream, { endpointFormat, forceReasoningRoundTrip: true })
      } else if (
        endpointFormat === 'responses' &&
        shouldDropUnreplayableToolRounds(response.status, text, body)
      ) {
        retryBody = this.buildRequestBody(request, stream, {
          endpointFormat,
          dropUnreplayableResponsesToolRounds: true
        })
      }
      if (!codexHttpFallback && retryBody) {
        const fallbackResult = await post(retryBody, retryReason)
        if (fallbackResult.kind === 'error') {
          yield {
            kind: 'error',
            message: fallbackResult.message,
            ...(fallbackResult.code ? { code: fallbackResult.code } : {}),
            failure: fallbackResult.failure
          }
          return
        }
        response = fallbackResult.response
        if (response.ok) {
          if (
            (this.config.nonStreaming && !forcedStream) ||
            response.headers.get('content-type')?.includes('application/json')
          ) {
            const json = await readLimitedResponseJson(response, modelStreamLimits.maxTotalBytes, {
              signal: request.abortSignal,
              idleTimeoutMs: 60_000
            })
            if (request.abortSignal.aborted) return
            if (json.kind === 'limit') {
              yield {
                kind: 'error',
                message: `model response exceeded ${json.maxBytes} bytes`,
                code: 'stream_resource_limit'
              }
              return
            }
            if (json.kind === 'invalid_json') {
              yield { kind: 'error', message: `model response contained invalid JSON: ${json.message}` }
              return
            }
            yield* materializeCompatNonStreaming(
              json.value as ChatCompletionResponse,
              endpointFormat,
              requestModel,
              modelStreamLimits,
              {
                normalizeUsage: (usage) => this.mapUsage(usage, requestModel),
                parseToolArguments: (raw) => this.parseToolArguments(raw)
              }
            )
            return
          }
          if (!response.body) {
            yield { kind: 'error', message: 'model response had no body' }
            return
          }
          yield* this.streamSseWithRecovery({
            response,
            request,
            endpointFormat,
            configuredEndpointFormat,
            model: requestModel,
            retry,
            usedRetryAttempts: transportRetryAttempt,
            post: () => post(retryBody, 'transport_retry'),
            url,
            maxErrorBodyBytes,
            streamLimits: modelStreamLimits,
            knownSecrets: [credentials.apiKey]
          })
          return
        }
        const retryErrorBody = await readLimitedResponseText(response, maxErrorBodyBytes, {
          signal: request.abortSignal,
          idleTimeoutMs: 30_000
        })
        if (request.abortSignal.aborted) return
        if (retryErrorBody.exceeded) {
          yield {
            kind: 'error',
            message: `model error response exceeded ${maxErrorBodyBytes} bytes`,
            code: 'response_body_too_large'
          }
          return
        }
        const retryText = retryErrorBody.text
        this.logHttpFailure({
          url,
          status: response.status,
          body: request.gatewayRouting || request.privateModelUtility ? '[upstream error body omitted]' : retryText,
          endpointFormat,
          configuredEndpointFormat,
          model: requestModel
        })
        const retryClassified = await this.classifyHttpError(response.status, retryText, response.headers.get('retry-after'), response.headers)
        yield {
          kind: 'error',
          message: retryClassified.message,
          code: retryClassified.code,
          failure: retryClassified.failure
        }
        return
      }
      this.logHttpFailure({
        url,
        status: response.status,
        body: request.gatewayRouting || request.privateModelUtility ? '[upstream error body omitted]' : text,
        endpointFormat,
        configuredEndpointFormat,
        model: requestModel
      })
      const classified = await this.classifyHttpError(response.status, text, response.headers.get('retry-after'), response.headers)
      yield {
        kind: 'error',
        message: `${classified.message}${rateLimitRecoverySuffix(rateLimitRecoveryMs)}`,
        code: classified.code,
        failure: codexHttpFallback ? { ...classified.failure, failoverAllowed: false } : classified.failure
      }
      return
    }
    // Codex recovery must commit only through the guarded Responses stream.
    if (!codexHttpFallback && (this.config.nonStreaming || response.headers.get('content-type')?.includes('application/json'))) {
      const json = await readLimitedResponseJson(response, modelStreamLimits.maxTotalBytes, {
        signal: request.abortSignal,
        idleTimeoutMs: 60_000
      })
      if (request.abortSignal.aborted) return
      if (json.kind === 'limit') {
        yield {
          kind: 'error',
          message: `model response exceeded ${json.maxBytes} bytes`,
          code: 'stream_resource_limit'
        }
        return
      }
      if (json.kind === 'invalid_json') {
        yield { kind: 'error', message: `model response contained invalid JSON: ${json.message}` }
        return
      }
      yield* materializeCompatNonStreaming(
        json.value as ChatCompletionResponse,
        endpointFormat,
        requestModel,
        modelStreamLimits,
        {
          normalizeUsage: (usage) => this.mapUsage(usage, requestModel),
          parseToolArguments: (raw) => this.parseToolArguments(raw)
        }
      )
      return
    }
    if (!response.body) {
      yield { kind: 'error', message: 'model response had no body' }
      return
    }
    yield* this.streamSseWithRecovery({
      response,
      request,
      endpointFormat,
      configuredEndpointFormat,
      model: requestModel,
      retry,
      usedRetryAttempts: transportRetryAttempt,
      codexHttpFallback,
      post: () => post(body, 'transport_retry'),
      ...(canReplayCodex ? { recoverCodexStream: () => retryCodex(codexInterruption, true) } : {}),
      url,
      maxErrorBodyBytes,
      streamLimits: modelStreamLimits,
      knownSecrets: [credentials.apiKey],
      // WebSocket mode accounts for reconnects separately from HTTP retries.
      overloadReplayBody: isCodex && this.config.codexTransport === 'websocket' ? undefined : body
    })
  }

}
