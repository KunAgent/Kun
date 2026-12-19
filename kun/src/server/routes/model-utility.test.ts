import { describe, expect, it, vi } from 'vitest'
import { CompatModelClient } from '../../adapters/model/compat-model-client.js'
import { MultiProviderModelClient } from '../../adapters/model/multi-provider-model-client.js'
import { RoutePoolModelClient } from '../../adapters/model/route-pool-model-client.js'
import { LlmDebugRecorder } from '../../services/llm-debug-recorder.js'
import { Router } from '../router.js'
import { registerModelUtilityRoutes } from './model-utility.js'
import type { ServerRuntime } from './server-runtime.js'
import type { ModelRequest } from '../../ports/model-client.js'
import type { JsonResponse } from '../response.js'

describe('runtime text utilities', () => {
  it('requires the runtime token and sends provider IDs to the shared model client without accepting credentials or endpoints', async () => {
    const seen: ModelRequest[] = []
    const runtime = { runtimeToken: 'runtime-token', insecure: true,
      modelConnections: { snapshot: async () => ({ providers: [{ id: 'one', configured: true }] }) },
      modelClient: { async *stream(input: ModelRequest) { seen.push(input); yield { kind: 'assistant_text_delta', text: 'result' }; yield { kind: 'completed', stopReason: 'stop' } } }
    } as unknown as ServerRuntime
    const router = new Router(); registerModelUtilityRoutes(router, runtime)
    const route = router.match('POST', '/v1/model-requests')!
    const call = (token: string, extra = {}) => route.handler(new Request('http://127.0.0.1/v1/model-requests', {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ purpose: 'prompt-optimization',
        providerId: 'one', model: 'model', messages: [{ role: 'user', content: 'text' }], ...extra }) }), { params: {} }) as Promise<JsonResponse>
    expect((await call('gateway-token')).status).toBe(401)
    expect((await call('runtime-token', { baseUrl: 'https://malicious.test', apiKey: 'key' })).status).toBe(400)
    expect(JSON.parse((await call('runtime-token')).body)).toEqual({ ok: true, text: 'result' })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ providerId: 'one', model: 'model', tools: [] })
    expect((await call('runtime-token', { providerId: 'removed' })).status).toBe(409)
    expect(seen).toHaveLength(1)
  })

  it('dispatches predictions to the pinned connection without exporting it, recording transcript diagnostics, or trying fallbacks', async () => {
    const debugSink = new LlmDebugRecorder({ shouldCapture: () => true })
    const primary = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '验收手机。' } }]
    }), { headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('private prompt echoed by provider', { status: 503 }))
    const backup = vi.fn<typeof fetch>()
    const http = (providerId: string, fetchImpl: typeof fetch) => new CompatModelClient({
      providerId, baseUrl: `https://${providerId}.example`, model: 'model', apiKey: 'key', nonStreaming: true, debugSink, fetchImpl
    })
    const pinned = http('default', primary)
    const ambient = http('backup', backup)
    const direct = new MultiProviderModelClient({
      default: ambient, providers: new Map([['default', pinned], ['backup', ambient]])
    })
    const routed = new RoutePoolModelClient(direct, [], () => ({
      id: 'model', inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: false, messageParts: ['text']
    }))
    routed.replaceFailoverGroups([{ providerId: 'default', strategy: 'order',
      members: [{ providerId: 'default', enabled: true, models: ['model'] }],
      fallbackTargets: [{ providerId: 'backup', modelId: 'model' }] }])

    let enabled = true
    const recorder = { observe: vi.fn(), finish: vi.fn(async () => undefined), attribution: { threadId: 'utility', turnId: 'prediction' } }
    const begin = vi.fn(async () => recorder)
    const runtime = { runtimeToken: 'runtime-token', modelClient: routed,
      modelGateway: { usage: { begin } }, modelConnections: {
        snapshot: async () => ({ revision: 1, providers: [{ id: 'default', configured: true, enabled, models: ['model'] }] }),
        assertActiveConfiguration: async () => undefined
      }
    } as unknown as ServerRuntime
    const router = new Router()
    registerModelUtilityRoutes(router, runtime)
    const route = router.match('POST', '/v1/model-requests')!
    const call = () => route.handler(new Request('http://127.0.0.1/v1/model-requests', {
      method: 'POST', headers: { authorization: 'Bearer runtime-token' }, body: JSON.stringify({
        purpose: 'composer-prediction', providerId: 'default', model: 'model', maxOutputTokens: 128, timeoutMs: 8_000,
        messages: [{ role: 'user', content: 'private visible conversation' }]
      })
    }), { params: {} }) as Promise<JsonResponse>
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(JSON.parse((await call()).body)).toEqual({ ok: true, text: '验收手机。' })
      expect(JSON.parse((await call()).body)).toMatchObject({ ok: false })
      enabled = false
      expect((await call()).status).toBe(409)
      expect(primary).toHaveBeenCalledTimes(2)
      expect(backup).not.toHaveBeenCalled()
      expect(debugSink.snapshot()).toEqual([])
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private prompt echoed by provider')
      expect(begin).toHaveBeenCalledWith(expect.objectContaining({
        source: 'utility', client: expect.objectContaining({ name: 'composer-prediction' })
      }))
      expect(recorder.finish).toHaveBeenCalledWith('completed')
      expect(recorder.finish).toHaveBeenCalledWith('failed')
    } finally { warn.mockRestore() }
  })

  it('lowers reasoning effort and reserves thinking output budget for always-thinking prediction models', async () => {
    const seenBodies: Record<string, unknown>[] = []
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        seenBodies.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify({
          content: [
            { type: 'thinking', thinking: 'Brief reasoning about the next step.' },
            { type: 'text', text: '接下来验证手机。' }
          ],
          stop_reason: 'end_turn'
        }), { headers: { 'content-type': 'application/json' } })
      })
      .mockImplementationOnce(async (_url, init) => {
        seenBodies.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify({
          content: [{ type: 'thinking', thinking: 'Truncated mid-thought' }],
          stop_reason: 'max_tokens'
        }), { headers: { 'content-type': 'application/json' } })
      })
    const minimaxCapabilities = {
      id: 'MiniMax-M3.1-Flash',
      inputModalities: ['text', 'image'] as ('text' | 'image')[],
      outputModalities: ['text'] as ('text')[],
      supportsToolCalling: true,
      messageParts: ['text'] as ('text')[],
      reasoning: {
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] as ('low' | 'medium' | 'high' | 'xhigh' | 'max')[],
        defaultEffort: 'max' as const,
        requestProtocol: 'anthropic-thinking' as const
      }
    }
    const client = new CompatModelClient({
      providerId: 'minimax-token-plan',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      endpointFormat: 'messages',
      model: 'MiniMax-M3.1-Flash',
      apiKey: 'key',
      nonStreaming: true,
      modelCapabilities: () => minimaxCapabilities,
      fetchImpl
    })
    const direct = new MultiProviderModelClient({
      default: client,
      providers: new Map([['minimax-token-plan', client]])
    })
    const runtime = {
      runtimeToken: 'runtime-token',
      modelClient: direct,
      modelGateway: { modelCapabilities: () => minimaxCapabilities },
      modelConnections: {
        snapshot: async () => ({
          revision: 1,
          providers: [{ id: 'minimax-token-plan', configured: true, enabled: true, models: ['MiniMax-M3.1-Flash'] }]
        }),
        assertActiveConfiguration: async () => undefined
      }
    } as unknown as ServerRuntime
    const router = new Router()
    registerModelUtilityRoutes(router, runtime)
    const route = router.match('POST', '/v1/model-requests')!
    const call = (extra: Record<string, unknown> = {}) => route.handler(new Request('http://127.0.0.1/v1/model-requests', {
      method: 'POST',
      headers: { authorization: 'Bearer runtime-token' },
      body: JSON.stringify({
        purpose: 'composer-prediction',
        providerId: 'minimax-token-plan',
        model: 'MiniMax-M3.1-Flash',
        maxOutputTokens: 128,
        timeoutMs: 15_000,
        messages: [{ role: 'user', content: '先验证桌面' }],
        ...extra
      })
    }), { params: {} }) as Promise<JsonResponse>

    expect(JSON.parse((await call()).body)).toEqual({ ok: true, text: '接下来验证手机。' })
    expect(seenBodies[0]).toMatchObject({
      model: 'MiniMax-M3.1-Flash',
      max_tokens: 1_536,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' }
    })

    // Even if a caller passes 'off', never degrade to the provider default ('max').
    expect(JSON.parse((await call({ reasoningEffort: 'off' })).body)).toEqual({
      ok: false,
      message: 'Model response stopped before completion (length).'
    })
    expect(seenBodies[1]).toMatchObject({
      max_tokens: 1_536,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' }
    })
  })
})
