import type { ModelCapabilityMetadata } from '../../contracts/capabilities.js'
import type { ModelEndpointFormat } from '../../contracts/model-endpoint-format.js'
import type { ToolCallProviderMetadata } from '../../contracts/items.js'
import type { ModelRequest, ModelToolSpec } from '../../ports/model-client.js'
import { promptCacheKey } from '../../cache/prompt-cache-partition.js'
import { isFixedSamplingModel } from './fixed-sampling.js'
import { projectAnthropicToolInputSchema } from './anthropic-tool-schema-projection.js'
import { isDeepSeekHost, isGeminiOpenAiHost } from './model-error-probe.js'

export const COMPAT_HISTORY_CONTEXT = Symbol('compat-history-context')
export const COMPAT_ANTHROPIC_THINKING = Symbol('compat-anthropic-thinking')
export const COMPAT_TOOL_RESULT_ERROR = Symbol('compat-tool-result-error')
export const COMPAT_RESPONSES_REASONING = Symbol('compat-responses-reasoning')
export const COMPAT_GEMINI_THOUGHT_SIGNATURE = Symbol('compat-gemini-thought-signature')

export type CompatChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | CompatChatMessageContentPart[] | null
  [COMPAT_HISTORY_CONTEXT]?: true
  [COMPAT_ANTHROPIC_THINKING]?: NonNullable<
    NonNullable<ToolCallProviderMetadata['anthropic']>['thinkingBlocks']
  >
  [COMPAT_TOOL_RESULT_ERROR]?: boolean
  name?: string
  tool_call_id?: string
  reasoning_content?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
    /**
     * Opaque Responses-API reasoning items that precede this call when the
     * turn is replayed. Symbol-keyed so it never serializes into a
     * chat-completions body.
     */
    [COMPAT_RESPONSES_REASONING]?: Array<Record<string, unknown>>
    /** Opaque Gemini thought signature lifted into extra_content only on the official Gemini OpenAI host. */
    [COMPAT_GEMINI_THOUGHT_SIGNATURE]?: string
    extra_content?: { google: { thought_signature: string } }
  }>
}

export type CompatChatMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

type ReasoningCapability = ModelCapabilityMetadata['reasoning']

// Scope guidance to this request, never to saved history or subsequent turns.
function persistentInstructions({ request, reasoning }: CompatRequestCodecInput): string {
  const guidance = 'Persistent mode: keep working on the requested task through recoverable setbacks. ' +
    'Try alternative approaches, verify the result against the user’s requirements and fix remaining gaps. ' +
    'Finish when verified or genuinely blocked. Respect all permission, plan, runtime and stop limits.'
  const budget = reasoning?.persistentBudget
  if (!budget) return guidance
  const start = Date.parse(request.persistentTurnStartedAt ?? '')
  if (!Number.isFinite(start)) return guidance
  const interval = (budget.refreshSeconds ?? 0) * 1000
  const elapsed = Math.max(0, Date.now() - start)
  const renewed = interval ? Math.floor(elapsed / interval) * interval : 0
  const deadline = new Date(start + renewed + budget.seconds * 1000)
  return Number.isFinite(deadline.getTime()) ? `${guidance} Task deadline: ${deadline.toISOString()}.` : guidance
}

export type CompatRequestCodecInput = {
  request: ModelRequest
  model: string
  /** Name sent upstream in the body's model field; heuristics keep using `model`. */
  wireModel?: string
  messages: CompatChatMessage[]
  tools: ModelToolSpec[]
  stream: boolean
  endpointFormat: ModelEndpointFormat
  includeStreamUsage?: boolean
  baseUrl: string
  reasoning?: ReasoningCapability
  maxTokens?: number
  isCodex: boolean
  isCodexLite: boolean
  serviceTiers?: readonly ('priority' | 'flex' | 'ultrafast')[]
  codexNativeImageGeneration: boolean
  /**
   * Drop function_call/tool-result rounds that carry no replayable reasoning
   * items. Used by the reasoning-required error fallback so a turn recorded
   * before reasoning capture existed does not brick the whole thread.
   */
  dropUnreplayableResponsesToolRounds?: boolean
}

export type CompatRequestCodecDeps = {
  splitOpenAiMessages: (messages: CompatChatMessage[]) => CompatChatMessage[]
  responsesInput: (messages: CompatChatMessage[]) => Array<Record<string, unknown>>
  toAnthropic: (
    messages: CompatChatMessage[],
    thinkingMode: boolean
  ) => { system: string; messages: Array<{ content: unknown }> }
  applyAnthropicCacheControl: (messages: Array<{ content: unknown }>) => void
  plainText: (content: CompatChatMessage['content']) => string
  applyChatReasoning: (
    body: Record<string, unknown>,
    effort: string | undefined,
    input: {
      includeThinking: boolean
      nativeDeepSeekHost: boolean
      geminiOpenAiHost: boolean
      reasoning?: ReasoningCapability
    }
  ) => void
  responsesReasoning: (
    effort: string | undefined,
    reasoning: ReasoningCapability,
    options: { maxEffort: 'high' | 'xhigh'; includeSummary: boolean; isCodex: boolean }
  ) => Record<string, unknown> | null
  applyAnthropicReasoning: (
    body: Record<string, unknown>,
    effort: string | undefined,
    reasoning: ReasoningCapability
  ) => void
  resolveReasoning: (
    effort: string | undefined,
    reasoning: NonNullable<ReasoningCapability>
  ) => string | undefined
}

const DEFAULT_MESSAGES_MAX_TOKENS = 8_192
const DEFAULT_MESSAGES_REASONING_MAX_TOKENS = 32_768
const SAFE_REPLAY_TOOL_NAME = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/

/**
 * Normalizes a persisted historical tool name for wire replay across OpenAI
 * Responses, Chat Completions, Anthropic Messages, and Gemini APIs. External
 * harness items (such as ACP `acp:other` or `acp:fs.write`) can contain
 * characters like `:` that providers reject with HTTP 400 `invalid_value`.
 */
export function sanitizeReplayToolName(
  name: string,
  declaredToolNames?: ReadonlySet<string>
): string {
  const trimmed = name.trim()
  if (trimmed && declaredToolNames?.has(trimmed)) return trimmed
  if (SAFE_REPLAY_TOOL_NAME.test(trimmed)) return trimmed
  let sanitized = trimmed.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (!sanitized) return 'tool'
  if (!/^[a-zA-Z_]/.test(sanitized)) sanitized = `tool_${sanitized}`
  return sanitized.slice(0, 64)
}

function isGpt56FamilyModel(model: string): boolean {
  const normalized = model.trim().toLowerCase()
  const basename = normalized.split('/').at(-1) ?? normalized
  return /^gpt-5\.6(?:-|$)/.test(basename)
}

export class CompatRequestCodecs {
  constructor(private readonly deps: CompatRequestCodecDeps) {}

  build(input: CompatRequestCodecInput): Record<string, unknown> {
    switch (input.endpointFormat) {
      case 'responses':
        return this.responses(input)
      case 'messages':
        return this.messages(input)
      default:
        return this.chatCompletions(input)
    }
  }

  private chatCompletions(input: CompatRequestCodecInput): Record<string, unknown> {
    const nativeDeepSeekHost = isDeepSeekHost(input.baseUrl)
    const geminiOpenAiHost = isGeminiOpenAiHost(input.baseUrl)
    const projectedMessages = this.deps.splitOpenAiMessages(input.messages)
    const body: Record<string, unknown> = {
      model: input.wireModel ?? input.model,
      stream: input.stream,
      messages: geminiOpenAiHost ? attachGeminiThoughtSignatures(projectedMessages) : projectedMessages,
      ...((input.request.gatewayRouting || input.request.paperReadOnly ||
        (input.request.googleWorkspaceData && !nativeDeepSeekHost)) ? { store: false } : {})
    }
    if (input.maxTokens !== undefined) body.max_tokens = input.maxTokens
    applySamplingParams(body, input)
    if (input.request.responseFormat === 'json_object') body.response_format = { type: 'json_object' }
    if (input.stream && input.includeStreamUsage !== false) body.stream_options = { include_usage: true }
    const includeThinking = !isAzureOpenAiEndpoint(input.baseUrl) && !geminiOpenAiHost
    const requiredToolChoice = namedToolChoice(input)
    // DeepSeek V4 can call tools while thinking, but its Chat Completions API
    // rejects any tool_choice parameter in thinking mode. Keep the hard named
    // tool gate and disable thinking only for this constrained request.
    const reasoningEffort = nativeDeepSeekHost && requiredToolChoice
      ? 'off'
      : input.request.reasoningEffort
    this.deps.applyChatReasoning(body, reasoningEffort, {
      includeThinking,
      nativeDeepSeekHost,
      geminiOpenAiHost,
      reasoning: input.reasoning
    })
    if (
      includeThinking && nativeDeepSeekHost &&
      !Object.prototype.hasOwnProperty.call(body, 'thinking') &&
      isThinkingProducerModel(input.model)
    ) {
      body.thinking = { type: 'enabled' }
    }
    if (input.tools.length) {
      body.tools = input.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema
        }
      }))
    }
    if (input.request.parallelToolCalls !== undefined && input.tools.length) body.parallel_tool_calls = input.request.parallelToolCalls
    if (requiredToolChoice) body.tool_choice = {
      type: 'function',
      function: { name: requiredToolChoice }
    }
    return body
  }

  private responses(input: CompatRequestCodecInput): Record<string, unknown> {
    const system = input.isCodex
      ? input.messages.filter(
          (message) => message.role === 'system' && message[COMPAT_HISTORY_CONTEXT] !== true
        )
      : []
    const nonSystem = input.isCodex
      ? input.messages.filter(
          (message) => message.role !== 'system' || message[COMPAT_HISTORY_CONTEXT] === true
        )
      : input.messages
    const replayable = input.dropUnreplayableResponsesToolRounds === true
      ? dropUnreplayableResponsesToolRounds(nonSystem)
      : nonSystem
    let instructions = system
      .map((message) => this.deps.plainText(message.content).trim())
      .filter(Boolean)
      .join('\n\n')
    const reasoning = this.deps.responsesReasoning(
      input.request.reasoningEffort,
      input.reasoning,
      { maxEffort: input.isCodex ? 'xhigh' : 'high', includeSummary: input.isCodex, isCodex: input.isCodex }
    )
    if (input.isCodex && input.request.reasoningEffort === 'persistent' && reasoning?.effort === 'disabled') {
      instructions = [instructions, persistentInstructions(input)].filter(Boolean).join('\n\n')
    }
    // Responses otherwise tries to strict-normalize schemas (making optional
    // fields required), which can make discriminated action unions unsatisfiable.
    // Keep the canonical schemas; ToolHost still validates arguments locally.
    const responseTools = input.tools.map((tool) => ({
      type: 'function', name: tool.name, description: tool.description,
      parameters: tool.inputSchema, strict: false
    }))
    let responseInput = this.deps.responsesInput(this.deps.splitOpenAiMessages(replayable))
    if (input.isCodex && !input.isCodexLite && responseInput.length === 0 && instructions) {
      // The Responses endpoint requires input even when the request has only
      // system context. Move (rather than duplicate) that context into a
      // supported system-role input item so the wire request remains valid.
      responseInput = [{ role: 'system', content: instructions }]
      instructions = ''
    }
    const litePrefix: Array<Record<string, unknown>> = input.isCodexLite
      ? [
          { type: 'additional_tools', role: 'developer', tools: responseTools },
          ...(instructions ? [{
            type: 'message', role: 'developer',
            content: [{ type: 'input_text', text: instructions }]
          }] : [])
        ]
      : []
    const requiredToolChoice = namedToolChoice(input)
    const useThreadPromptCacheKey = input.isCodex || isGpt56FamilyModel(input.model)
    const body: Record<string, unknown> = {
      model: input.wireModel ?? input.model,
      stream: input.stream,
      input: input.isCodexLite ? [...litePrefix, ...responseInput] : responseInput,
      ...((input.request.gatewayRouting || input.request.privateModelUtility || input.request.paperReadOnly || input.request.googleWorkspaceData) ? { store: false } : {}),
      ...(input.isCodexLite
        ? {
            store: false,
            tool_choice: requiredToolChoice
              ? { type: 'function', name: requiredToolChoice }
              : 'auto',
            parallel_tool_calls: false
          }
        : input.isCodex ? { instructions: instructions || ' ', store: false } : {}),
      ...(useThreadPromptCacheKey
        ? {
            prompt_cache_key: promptCacheKey(
              input.request.threadId,
              input.request.promptCachePartition
            )
          }
        : {})
    }
    if (input.maxTokens !== undefined && !input.isCodex) body.max_output_tokens = input.maxTokens
    const serviceTier = input.request.serviceTier
    if (
      input.isCodex &&
      (serviceTier === 'priority' || serviceTier === 'ultrafast') &&
      input.serviceTiers?.includes(serviceTier)
    ) {
      body.service_tier = serviceTier
    }
    applySamplingParams(body, input)
    if (input.request.responseFormat === 'json_object') body.text = { format: { type: 'json_object' } }
    if (reasoning || input.isCodexLite) {
      body.reasoning = input.isCodexLite ? { ...(reasoning ?? {}), context: 'all_turns' } : reasoning!
    }
    // Codex runs with store:false, so encrypted reasoning content must be
    // requested on every call to keep tool-call rounds replayable — even
    // when the resolved model advertises no explicit reasoning control.
    if (input.isCodex) body.include = ['reasoning.encrypted_content']
    if (!input.isCodexLite && responseTools.length) body.tools = responseTools
    if (!input.request.gatewayRouting && !input.request.privateModelUtility && !input.isCodexLite && input.isCodex && input.codexNativeImageGeneration) {
      body.tools = [...((body.tools ?? []) as Record<string, unknown>[]), { type: 'image_generation' }]
    }
    if (!input.isCodexLite && input.request.parallelToolCalls !== undefined && input.tools.length) body.parallel_tool_calls = input.request.parallelToolCalls
    if (requiredToolChoice && !input.isCodexLite) {
      body.tool_choice = { type: 'function', name: requiredToolChoice }
      // The server must not emit additional calls beside a hard-gated one.
      body.parallel_tool_calls = false
    }
    return body
  }

  private messages(input: CompatRequestCodecInput): Record<string, unknown> {
    const requiredToolChoice = namedToolChoice(input)
    // Anthropic rejects forced named tool choice together with extended
    // thinking. The gate is an execution-safety invariant, so temporarily
    // disable thinking for this request instead of silently weakening choice.
    const anthropicThinking = !requiredToolChoice && input.reasoning?.requestProtocol === 'anthropic-thinking'
    const converted = this.deps.toAnthropic(input.messages, anthropicThinking)
    this.deps.applyAnthropicCacheControl(converted.messages)
    const resolvedEffort = anthropicThinking && input.reasoning
      ? this.deps.resolveReasoning(input.request.reasoningEffort, input.reasoning)
      : undefined
    const thinkingEnabled = resolvedEffort !== undefined && resolvedEffort !== 'off'
    const body: Record<string, unknown> = {
      model: input.wireModel ?? input.model,
      stream: input.stream,
      max_tokens: input.maxTokens ?? (
        thinkingEnabled ? DEFAULT_MESSAGES_REASONING_MAX_TOKENS : DEFAULT_MESSAGES_MAX_TOKENS
      ),
      messages: converted.messages
    }
    const systemText = input.request.responseFormat === 'json_object'
      ? [converted.system, 'Return a valid JSON object only.'].filter((item) => item.trim()).join('\n\n')
      : converted.system
    if (systemText) {
      body.system = [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }]
    }
    applySamplingParams(body, input)
    if (!requiredToolChoice) {
      this.deps.applyAnthropicReasoning(body, input.request.reasoningEffort, input.reasoning)
    }
    if (input.tools.length) {
      body.tools = input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: projectAnthropicToolInputSchema(tool.inputSchema)
      }))
    }
    if (requiredToolChoice) body.tool_choice = { type: 'tool', name: requiredToolChoice }
    if (input.request.parallelToolCalls === false && input.tools.length) body.tool_choice = {
      ...(requiredToolChoice ? { type: 'tool', name: requiredToolChoice } : { type: 'auto' }), disable_parallel_tool_use: true
    }
    return body
  }
}

/**
 * Drops tool-call rounds that carry no replayable Responses reasoning items,
 * plus their orphaned function_call_output entries. Reasoning attached to
 * ANY call in a round covers the whole round — OpenAI emits one reasoning
 * item per assistant output block, not per call.
 */
function dropUnreplayableResponsesToolRounds(messages: CompatChatMessage[]): CompatChatMessage[] {
  const droppedCallIds = new Set<string>()
  const out: CompatChatMessage[] = []
  for (const message of messages) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const replayable = message.tool_calls.some(
        (call) => (call[COMPAT_RESPONSES_REASONING]?.length ?? 0) > 0
      )
      if (!replayable) {
        for (const call of message.tool_calls) droppedCallIds.add(call.id)
        const content = message.content
        const hasContent = typeof content === 'string'
          ? content.trim().length > 0
          : Array.isArray(content) && content.length > 0
        if (hasContent) out.push({ ...message, tool_calls: undefined })
        continue
      }
    }
    if (
      message.role === 'tool' &&
      message.tool_call_id &&
      droppedCallIds.has(message.tool_call_id)
    ) continue
    out.push(message)
  }
  return out
}

function namedToolChoice(input: CompatRequestCodecInput): string | undefined {
  const name = input.request.requiredToolName?.trim()
  if (!name) return undefined
  if (!input.tools.some((tool) => tool.name === name)) {
    throw new Error(`required_tool_unsupported: required tool ${JSON.stringify(name)} is not advertised`)
  }
  return name
}

function applySamplingParams(body: Record<string, unknown>, input: CompatRequestCodecInput): void {
  if (isFixedSamplingModel(input.model, input.request.providerId)) return
  if (input.request.temperature !== undefined) body.temperature = input.request.temperature
  if (input.request.topP !== undefined) body.top_p = input.request.topP
}

function isAzureOpenAiEndpoint(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host.endsWith('.openai.azure.com') || host.endsWith('.cognitiveservices.azure.com')
  } catch {
    return /\.openai\.azure\.com\b|\.cognitiveservices\.azure\.com\b/i.test(baseUrl)
  }
}

function attachGeminiThoughtSignatures(messages: CompatChatMessage[]): CompatChatMessage[] {
  let changed = false
  const mapped = messages.map((message) => {
    if (!message.tool_calls?.some((call) => call[COMPAT_GEMINI_THOUGHT_SIGNATURE])) return message
    changed = true
    return {
      ...message,
      tool_calls: message.tool_calls.map((call) => {
        const signature = call[COMPAT_GEMINI_THOUGHT_SIGNATURE]
        return signature
          ? { ...call, extra_content: { google: { thought_signature: signature } } }
          : call
      })
    }
  })
  return changed ? mapped : messages
}

function isThinkingProducerModel(model: string): boolean {
  const normalized = model.trim().toLowerCase()
  return normalized === 'deepseek-v4-pro' || normalized === 'deepseek-v4-flash' ||
    normalized.includes('deepseek-reasoner') || normalized.endsWith('/deepseek-v4-pro') ||
    normalized.endsWith('/deepseek-v4-flash')
}
