import { memoryStreamError, memoryErrorCode } from '../memory/memory-extraction-model.js'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CompatModelClient } from '../adapters/model/compat-model-client.js'
import { codexCliRequestHeaders } from '../adapters/model/provider-cli-identity.js'
import { memoryNativeAdapter, MemoryExtractionTargetSchema, type MemoryExtractionHarnessTarget as Target } from '../contracts/agent-memory-extraction.js'
import type { ModelCapabilityMetadata } from '../contracts/capabilities.js'
import type { HarnessDefinition } from '../contracts/harness.js'
import type { HarnessModelInfo } from '../contracts/harness-models.js'
import type { ModelConnectionSnapshot } from '../contracts/model-connections.js'
import { makeUserItem } from '../domain/item.js'
import { claudeCodeSdkExecutable } from '../harness/claude-code-executable.js'
import type { HarnessRuntimeComposition } from '../harness/harness-runtime.js'
import { nativeAgentNetworkEnv } from '../harness/native-agent-network.js'
import type { ModelClient, ModelStreamChunk } from '../ports/model-client.js'
import { AgentSdkApprovalReviewModelClient } from '../runtime/agent-sdk/agent-sdk-approval-review-model-client.js'
import { normalizeClaudeOAuthToken } from '../runtime/agent-sdk/sdk-options-builder.js'
import { sdkProcessBaseEnv } from '../runtime/agent-sdk/sdk-process-environment.js'
import type { KunServeRuntimeOptions } from '../server/runtime-factory-types.js'
import { nativeComposerSubscriptionProfile } from '../services/native-composer-subscription-quota.js'

type Dependencies = {
  harnesses: HarnessRuntimeComposition
  options: () => KunServeRuntimeOptions
  accountSnapshot: () => Promise<ModelConnectionSnapshot>
  resolveHarnessCredential: (sourceId: string) => Promise<{ apiKey: string } | null>
}

function unavailable(): never {
  throw new Error('Memory extraction route unavailable')
}

function checkModel(target: Target, models: string[] | undefined, info: HarnessModelInfo[] | undefined) {
  const row = info?.find(({ id }) => id === target.model)
  if (!models?.includes(target.model) || !row ||
      (target.reasoningEffort && !row.reasoningEfforts?.includes(target.reasoningEffort)) ||
      (target.serviceTier && !row.serviceTiers?.some(({ id }) => (id === 'fast' ? 'priority' : id) === target.serviceTier))) unavailable()
}

async function namedLogin(input: Dependencies, definition: HarnessDefinition, target: Target, signal: AbortSignal) {
  const id = target.accountId!
  const account = (await input.accountSnapshot()).providers.find((entry) => entry.id === id)
  const config = input.options().harnessAccounts?.[id]
  if (!account?.configured || account.enabled === false || account.kind !== 'agent-sdk' ||
      (account.credentialStatus && account.credentialStatus !== 'ready') || !account.models.includes(target.model) ||
      config?.kind !== 'agent-sdk') unavailable()
  signal.throwIfAborted()
  const key = config.credentialSourceId
    ? (await input.resolveHarnessCredential(config.credentialSourceId))?.apiKey : config.apiKey
  const token = normalizeClaudeOAuthToken(key)
  if (!token) unavailable()
  signal.throwIfAborted()
  // The saved account lists IDs, not effort support. Never consult the system catalog for it.
  const catalog = await input.harnesses.agentSdkModels.probeAccountCatalog(definition, token,
    AbortSignal.any([signal, AbortSignal.timeout(30_000)]))
  checkModel(target, catalog.models, catalog.modelInfo)
  return token
}

async function codexClient(input: Dependencies, definition: HarnessDefinition, target: Target) {
  const profile = await nativeComposerSubscriptionProfile({ definition, resolveSecretEnv: input.harnesses.resolveSecretEnv })
  const accountId = profile?.headers?.['chatgpt-account-id']
  if (!profile?.configured || profile.authType !== 'oauth' || !profile.apiKey || !accountId ||
      profile.baseUrl !== 'https://chatgpt.com/backend-api/codex') unavailable()
  const effort = target.reasoningEffort
  const capabilities: ModelCapabilityMetadata = {
    id: target.model, inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'],
    supportsToolCalling: false, serviceTiers: target.serviceTier ? [target.serviceTier] : [],
    ...(effort ? { supportsReasoning: true, reasoning: {
      supportedEfforts: [effort], defaultEffort: effort, requestProtocol: 'openai-responses',
      nativeEfforts: [effort], effortMapping: { [effort]: effort }
    } } : {})
  }
  return new CompatModelClient({
    model: target.model, modelCapabilities: () => capabilities, presetSource: 'codex',
    baseUrl: `${profile.baseUrl}/responses`, endpointFormat: 'custom_endpoint', codexTransport: 'http',
    apiKey: profile.apiKey, authType: 'oauth', modelProxyUrl: profile.proxyUrl,
    headers: codexCliRequestHeaders({ accountId, sessionId: randomUUID() }), retry: { maxAttempts: 0 }
  })
}

export function createMemoryHarnessClientFactory(input: Dependencies) {
  return async (selection: Target, signal: AbortSignal): Promise<ModelClient> => {
    try {
      signal.throwIfAborted()
      const target = MemoryExtractionTargetSchema.parse(selection)
      if (target.kind !== 'harness') unavailable()
      const { harnessId, accountId, model } = target
      const { harnesses } = input
      const definition = harnesses.catalog.get(harnessId)
      if (!definition || definition.id !== harnessId || harnesses.catalog.isDisabled(harnessId)) unavailable()
      const adapter = memoryNativeAdapter(definition)
      if (adapter !== 'responses' && adapter !== 'claude-sdk') unavailable()
      const codex = adapter === 'responses'
      if (!(codex ? /^(?:gpt-|o\d)/ : /^claude-(?!default$)/).test(model)) unavailable()
      const profiles = await harnesses.readiness.readyProfiles(harnessId)
      const ready = profiles.find((entry) => entry.harnessId === harnessId && entry.credentialMode === 'native-login' && !entry.gatewayBinding &&
        (entry.providerId || 'default') === (accountId ?? 'default') && entry.readiness?.usable !== false &&
        Date.parse(entry.expiresAt) > Date.now())
      if (!ready || !harnesses.catalog.isProfileEnabled(ready)) unavailable()
      signal.throwIfAborted()
      if (!accountId) {
        const probe = codex ? harnesses.codexModels : harnesses.agentSdkModels
        const info = probe.peekInfo(definition) ?? (harnesses.liveProbedModels(definition)
          ? undefined : harnesses.modelCatalogs.get(definition)?.catalog.modelInfo)
        checkModel(target, harnesses.probedModels(definition), info)
      }
      const token = accountId ? await namedLogin(input, definition, target, signal) : undefined
      const http = codex ? await codexClient(input, definition, target) : undefined
      signal.throwIfAborted()
      let used = false
      return {
        provider: harnessId, model,
        async *stream(request): AsyncIterable<ModelStreamChunk> {
          if (used || !request.privateModelUtility || request.tools.length || request.requiredToolName ||
              request.gatewayRouting || request.fim || request.model !== model || request.reasoningEffort !== target.reasoningEffort ||
              request.serviceTier !== target.serviceTier || Date.parse(ready.expiresAt) <= Date.now() ||
              harnesses.catalog.isDisabled(harnessId) || !harnesses.catalog.isProfileEnabled(ready)) unavailable()
          used = true
          const abortSignal = AbortSignal.any([signal, request.abortSignal])
          let cwd: string | undefined
          try {
            abortSignal.throwIfAborted()
            if (!http) cwd = await mkdtemp(join(tmpdir(), 'kun-memory-'))
            abortSignal.throwIfAborted()
            const client = http ?? new AgentSdkApprovalReviewModelClient({
              providerId: accountId ?? harnessId, defaultModel: model, cwd: cwd!, oauthToken: token,
              memoryExtraction: { effort: target.reasoningEffort }, pathToClaudeCodeExecutable: claudeCodeSdkExecutable(),
              baseEnv: () => ({ ...sdkProcessBaseEnv(), ...nativeAgentNetworkEnv(definition, process.env) })
            })
            // Only forward the extraction text, not routing overrides, sampling or tool context.
            const item = request.history[0]
            if (request.history.length !== 1 || item?.kind !== 'user_message' || !item.text?.trim()) unavailable()
            await request.beforeProviderDispatch?.()
            for await (const chunk of client.stream({
              threadId: request.threadId, turnId: request.turnId, model, prefix: [],
              history: [makeUserItem({ id: item.id, threadId: request.threadId, turnId: request.turnId, text: item.text })],
              systemPrompt: request.systemPrompt, maxTokens: request.maxTokens, stream: true,
              reasoningEffort: target.reasoningEffort, serviceTier: target.serviceTier,
              abortSignal, tools: [], privateModelUtility: true, beforeProviderDispatch: request.beforeProviderDispatch
            })) {
              abortSignal.throwIfAborted()
              if (chunk.kind === 'error') {
                yield { kind: 'error', message: memoryStreamError(chunk), failure: chunk.failure && {
                  category: chunk.failure.category, retryAfterMs: chunk.failure.retryAfterMs, failoverAllowed: false } }
                return
              }
              if (chunk.kind === 'tool_call_delta' || chunk.kind === 'tool_call_complete') throw new Error('memory_invalid_output')
              if (chunk.kind === 'assistant_text_delta' || chunk.kind === 'usage' ||
                  (chunk.kind === 'completed' && chunk.stopReason === 'stop')) yield chunk
              else if (chunk.kind !== 'assistant_reasoning_delta') unavailable()
            }
            abortSignal.throwIfAborted()
          } catch (error) {
            const code = memoryErrorCode(error)
            if (code !== 'memory_extraction_failed' && code !== 'memory_model_unavailable') throw new Error(code)
            unavailable()
          } finally {
            if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => undefined)
          }
        }
      }
    } catch {
      unavailable()
    }
  }
}
