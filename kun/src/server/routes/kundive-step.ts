import { randomUUID } from 'node:crypto'
import { resolveWireModelId } from '../../adapters/model/compat-capabilities.js'
import { jpegDimensions } from '../../attachments/jpeg-dimensions.js'
import { KUNDIVE_IMAGE_BYTES, KUNDIVE_STEP_TIMEOUT_MS, KundiveStepRequestSchema, type KundiveStepRequest } from '../../contracts/kundive-step.js'
import type { ModelConnectionSnapshot } from '../../contracts/model-connections.js'
import { capabilityFieldKnown } from '../../contracts/model-metadata-evidence.js'
import { LOCAL_MODEL_GATEWAY_PROVIDER_ID, NESTED_ROUTE_PROVIDER_ID } from '../../contracts/model-route-pool.js'
import type { ModelUtilityResult } from '../../contracts/model-utility.js'
import { raceProbeAbort } from '../../harness/probe-abort.js'
import type { ModelStreamChunk } from '../../ports/model-client.js'
import type { GatewayUsageRecorder } from '../../services/gateway-usage-service.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { strictRuntimeTokenAuthorized } from './gateway-request-guard.js'
import { makeModelRequest, MAX_GATEWAY_BODY_BYTES, nextGatewayChunk, providerModelIds } from './model-gateway-core.js'
import { beginModelUtilityUsage } from './model-utility-usage.js'
import type { ServerRuntime } from './server-runtime.js'

// Keep non-chat exclusions aligned with the desktop composer, without importing GUI code.
const NON_CHAT_MODEL = /(^|[/_.:-])(asr|stt|tts|whisper|transcrib(e|ing)|transcriptions?|speech|embeddings?|embed|bge|rerank(er)?|moderation|ocr|images?|videos?|music|song|audio|dall-e|dalle|flux|sdxl|cogview|cogvideo|wanx|kolors|imagen|seedream|seededit|seedance|sora|veo|kling|hailuo|t2i|i2i|t2v|i2v|s2v)([/_.:-]|$)|voiceclone|voicedesign|stable[-_.:/]?diffusion|text[-_.:/]?to[-_.:/]?(image|video|music)|image[-_.:/]?to[-_.:/]?video|music[-_.:/]?generation/i

function validScreenshot(data: string): boolean {
  // Buffer.from alone also accepts URLs' alphabet, whitespace and non-canonical padding.
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > KUNDIVE_IMAGE_BYTES || bytes.toString('base64') !== data) return false
  const size = jpegDimensions(bytes)
  return !!size && size.width <= 4096 && size.height <= 4096 &&
    bytes.includes(Buffer.from([0xff, 0xda])) && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
}

function resolveSelection(runtime: ServerRuntime, snapshot: ModelConnectionSnapshot, input: KundiveStepRequest) {
  // Recheck the exact Main snapshot both on receipt and after queueing. A provider can
  // change its endpoint or relay model while retaining all three display identifiers.
  if (snapshot.revision !== input.revision || snapshot.metadataRevision !== input.metadataRevision) {
    return 'The model catalog changed. Select the model again.'
  }
  const { providerId, accountId, model } = input
  // The direct client map canonicalizes keys. A case collision cannot be safely pinned.
  const key = providerId.toLowerCase()
  const matches = snapshot.providers.filter((entry) => entry.id.trim().toLowerCase() === key)
  const connection = matches[0]
  if (matches.length !== 1 || connection.id !== providerId || key === LOCAL_MODEL_GATEWAY_PROVIDER_ID ||
      key === NESTED_ROUTE_PROVIDER_ID || !connection.configured || connection.enabled === false ||
      connection.credentialStatus === 'missing' || connection.credentialStatus === 'unreadable') {
    return 'The selected provider connection is unavailable.'
  }
  // Gemini CLI API reads ambient CLI credentials, not the selected connection's credential.
  if (connection.kind !== 'http' && connection.kind !== 'gemini-code-assist') {
    return 'This connection does not support account-bound, tool-free inference.'
  }
  if (accountId !== connection.accountId) return 'The selected account has changed.'
  if (!providerModelIds(connection).includes(model) || /^(auto|\*)$/i.test(model) || NON_CHAT_MODEL.test(model)) {
    return 'Select an available chat model on this connection.'
  }
  const capability = connection.modelCapabilities?.[model] ?? runtime.modelGateway?.modelCapabilities?.(model, providerId)
  if (capability && capability.id !== model) return 'The selected model metadata does not match.'
  if (capability && (capabilityFieldKnown(capability, 'inputModalities') && !capability.inputModalities.includes('text') ||
      capabilityFieldKnown(capability, 'outputModalities') && !capability.outputModalities.includes('text'))) {
    return 'This model does not support text conversation.'
  }
  if (input.image && (!capability || !capabilityFieldKnown(capability, 'inputModalities') ||
      capability.evidence?.inputModalities?.stale || !capability.inputModalities.includes('image'))) {
    return 'Image input is not confirmed for this model. Use text only or choose a vision model.'
  }
  // Compat reports the relay's wire name; Code Assist reports Kun's logical id.
  const dispatchModel = connection.kind === 'http' && capability?.wireModelId
    ? resolveWireModelId(capability.wireModelId, model) : model
  return { accountId: connection.accountId, dispatchModel }
}

function reply(result: ModelUtilityResult, status = 200) {
  const response = jsonResponse(result, status)
  response.headers['cache-control'] = 'no-store'
  return response
}

function failure(message: string, status = 200) {
  return reply({ ok: false, message }, status)
}

export function registerKundiveStepRoute(router: Router, runtime: ServerRuntime): void {
  router.add('POST', '/v1/internal/kundive-step', async (request) => {
    if (!runtime.runtimeToken || !strictRuntimeTokenAuthorized(request, runtime.runtimeToken)) return failure('unauthorized', 401)
    const deadlineAt = Date.now() + KUNDIVE_STEP_TIMEOUT_MS
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(KUNDIVE_STEP_TIMEOUT_MS)])
    let recorder: GatewayUsageRecorder | undefined
    let iterator: AsyncIterator<ModelStreamChunk> | undefined
    try {
      const body = await readJsonBody(request, MAX_GATEWAY_BODY_BYTES, signal)
      // Parser diagnostics may include pieces of the window contents.
      if (!body.ok) return failure('Invalid or oversized request body.', body.response.status)
      const parsed = KundiveStepRequestSchema.safeParse(body.value)
      if (!parsed.success || (parsed.data.image && !validScreenshot(parsed.data.image.data))) {
        return failure('Invalid kundive step request or JPEG image.', 400)
      }
      const input = parsed.data
      const { modelConnections: registry, modelClient } = runtime
      if (!registry || !modelClient) return failure('Model runtime is unavailable.', 503)
      signal.throwIfAborted()
      const snapshot = await raceProbeAbort(registry.snapshot(), signal)
      await raceProbeAbort(registry.assertActiveConfiguration(snapshot.revision), signal)
      const selection = resolveSelection(runtime, snapshot, input)
      if (typeof selection === 'string') return failure(selection, 409)
      const { accountId, dispatchModel } = selection
      const beginning = beginModelUtilityUsage(runtime, input)
      if (beginning) recorder = await raceProbeAbort(beginning, signal)
      signal.throwIfAborted()
      const [system, user] = input.messages
      const messages = input.image ? [system, { role: 'user', content: [
        { type: 'text', text: user.content },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${input.image.data}` } }
      ] }] : input.messages
      const modelRequest = makeModelRequest({ model: input.model, messages, max_tokens: 2048, stream: false },
        signal, input.providerId, recorder?.attribution ?? { threadId: 'utility_kundive-step', turnId: randomUUID() })
      modelRequest.accountId = accountId
      modelRequest.requestId = modelRequest.turnId
      modelRequest.deadlineAt = deadlineAt
      modelRequest.privateModelUtility = true
      modelRequest.maxRetryAttempts = 0
      modelRequest.disableHttpRecovery = true
      modelRequest.beforeProviderDispatch = async () => {
        signal.throwIfAborted()
        // Credential health and capability evidence may change independently of the config revision.
        const current = await registry.snapshot()
        const pinned = resolveSelection(runtime, current, input)
        if (typeof pinned === 'string' || pinned.dispatchModel !== dispatchModel) {
          throw new Error('Model selection changed')
        }
        await registry.assertActiveConfiguration(snapshot.revision)
        signal.throwIfAborted()
      }
      let dispatched = false
      modelRequest.beforeWireDispatch = async (attempt) => {
        signal.throwIfAborted()
        if (dispatched || attempt.providerId !== input.providerId || attempt.model !== dispatchModel) {
          throw new Error('Unexpected model dispatch')
        }
        dispatched = true
      }
      let text = ''
      iterator = modelClient.stream(modelRequest)[Symbol.asyncIterator]()
      for (;;) {
        const next = await nextGatewayChunk(iterator, signal)
        signal.throwIfAborted()
        if (next.done) throw new Error('Incomplete model response')
        const chunk = next.value
        if (chunk.kind === 'usage') recorder?.observe(chunk)
        else if (chunk.kind === 'assistant_text_delta' || chunk.kind === 'assistant_reasoning_delta') {
          recorder?.observe({ kind: chunk.kind, text: '' })
          if (chunk.kind === 'assistant_text_delta') text += chunk.text
          if (text.length > 64 * 1024) throw new Error('Oversized model response')
        } else if (chunk.kind === 'completed' && chunk.stopReason === 'stop' && text.trim()) {
          if (recorder) {
            const finishing = recorder.finish('completed')
            recorder = undefined
            await raceProbeAbort(finishing, signal)
          }
          return reply({ ok: true, text })
        } else {
          // Never forward upstream messages, partial output, tools, or retry instructions.
          throw new Error('Invalid model response')
        }
      }
    } catch {
      if (recorder) {
        const finishing = recorder.finish(signal.aborted ? 'cancelled' : 'failed').catch(() => undefined)
        if (!signal.aborted) await raceProbeAbort(finishing, signal).catch(() => undefined)
      }
      return failure(signal.aborted ? 'Model request cancelled or timed out.' : 'The model request could not be completed.')
    } finally {
      void iterator?.return?.().catch(() => undefined)
    }
  })
}
