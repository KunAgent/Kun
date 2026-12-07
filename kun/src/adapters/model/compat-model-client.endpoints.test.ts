import { describe, expect, it, vi } from 'vitest'
import type { ModelRequest, ModelStreamChunk } from '../../ports/model-client.js'
import { CompatModelClient } from './compat-model-client.js'

function request(): ModelRequest {
  return {
    threadId: 't1',
    turnId: 'u1',
    model: 'claude-test',
    systemPrompt: 'You are a helpful assistant.',
    prefix: [],
    history: [],
    tools: [],
    abortSignal: new AbortController().signal
  }
}

async function drain(iterable: AsyncIterable<ModelStreamChunk>): Promise<ModelStreamChunk[]> {
  const chunks: ModelStreamChunk[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

function messagesOkJson(): Response {
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 }
  })
}

describe('CompatModelClient per-format endpoint overrides', () => {
  it('sends messages-format requests to endpoints.messages instead of baseUrl', async () => {
    const fetchImpl = vi.fn(async () => messagesOkJson()) as unknown as typeof fetch
    const client = new CompatModelClient({
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      model: 'claude-test',
      endpointFormat: 'messages',
      endpoints: { messages: 'https://relay.example.com/anthropic' },
      nonStreaming: true,
      retry: { initialDelayMs: 0 },
      fetchImpl
    })

    const chunks = await drain(client.stream(request()))

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://relay.example.com/anthropic/v1/messages',
      expect.anything()
    )
    expect(chunks.at(-1)).toEqual({ kind: 'completed', stopReason: 'stop' })
  })

  it('falls back to baseUrl when the active format has no override', async () => {
    const fetchImpl = vi.fn(async () => messagesOkJson()) as unknown as typeof fetch
    const client = new CompatModelClient({
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      model: 'claude-test',
      endpointFormat: 'messages',
      endpoints: { chat_completions: 'https://relay.example.com/openai/v1' },
      nonStreaming: true,
      retry: { initialDelayMs: 0 },
      fetchImpl
    })

    await drain(client.stream(request()))

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://relay.example.com/v1/messages',
      expect.anything()
    )
  })

  it('sends StepThesis step-5 only to the fixed Chat Completions URL using resolved credentials', async () => {
    const fetchImpl = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => Response.json({
      choices: [{ index: 0, finish_reason: 'stop', message: { content: 'ok' } }]
    }))
    const resolveCredentials = vi.fn(async () => ({ apiKey: 'synthetic-plan-key', refreshable: false }))
    const config = {
      presetSource: 'stepthesis', providerId: 'stepthesis-2', baseUrl: 'https://co.air-outer.com/v1',
      apiKey: '', model: 'step-5', endpointFormat: 'chat_completions' as const,
      nonStreaming: true, fetchImpl, resolveCredentials,
      modelCapabilities: (id: string) => ({ id, maxOutputTokens: 64_000,
        inputModalities: ['text', 'image'] as ('text' | 'image')[], outputModalities: ['text'] as 'text'[],
        supportsToolCalling: true, messageParts: ['text', 'image_url'] as ('text' | 'image_url')[],
        reasoning: { supportedEfforts: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[],
          defaultEffort: 'medium' as const, requestProtocol: 'openai-chat-completions' as const } })
    }
    const input = { ...request(), model: 'step-5', responseFormat: 'json_object' as const,
      reasoningEffort: 'high', maxTokens: 70_000 }
    const chunks = await drain(new CompatModelClient(config).stream(input))
    expect(chunks.at(-1)).toEqual({ kind: 'completed', stopReason: 'stop' })
    expect(resolveCredentials).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://co.air-outer.com/v1/chat/completions')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-plan-key')
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'step-5', reasoning_effort: 'high',
      max_tokens: 64_000, response_format: { type: 'json_object' } })

    fetchImpl.mockClear()
    const overridden = new CompatModelClient({ ...config, endpoints: { chat_completions: 'https://unrelated.example.test/v1' } })
    await drain(overridden.stream(input))
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('custom_endpoint always uses the raw baseUrl', async () => {
    const fetchImpl = vi.fn(async () => Response.json({
      choices: [{ index: 0, finish_reason: 'stop', message: { content: 'ok' } }]
    })) as unknown as typeof fetch
    const client = new CompatModelClient({
      baseUrl: 'https://relay.example.com/full/chat/completions',
      apiKey: 'sk-test',
      model: 'claude-test',
      endpointFormat: 'custom_endpoint',
      endpoints: { chat_completions: 'https://relay.example.com/openai/v1' },
      nonStreaming: true,
      retry: { initialDelayMs: 0 },
      fetchImpl
    })

    await drain(client.stream(request()))

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://relay.example.com/full/chat/completions',
      expect.anything()
    )
  })
})
