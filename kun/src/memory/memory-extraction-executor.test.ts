import { describe, expect, it, vi } from 'vitest'
import { MultiProviderModelClient } from '../adapters/model/multi-provider-model-client.js'
import { MemoryExtractionSettingsSchema, type MemoryExtractionSettings, type MemoryExtractionTarget } from '../contracts/agent-memory-extraction.js'
import { ModelConnectionSnapshotSchema } from '../contracts/model-connections.js'
import type { ModelClient, ModelRequest } from '../ports/model-client.js'
import { executeMemoryExtraction } from './memory-extraction-executor.js'
import { memoryProviderModels, selectedMemoryBinding, type MemoryModelDependencies } from './memory-extraction-model.js'

function fixture() {
  const primary = { kind: 'provider', model: 'shared', providerId: 'first', accountId: 'one',
    reasoningEffort: 'medium', serviceTier: 'priority' } as const
  const fallback = { kind: 'provider', model: 'shared', providerId: 'second', accountId: 'two' } as const
  const settings: { current: MemoryExtractionSettings } = { current: { mode: 'custom', primary, fallback } }
  const profile = { kind: 'http', configured: true, models: ['shared'], endpointFormat: 'chat_completions',
    authType: 'api-key', useProxy: false, modelCapabilities: { shared: {
      id: 'shared', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'],
      supportsToolCalling: false, serviceTiers: ['priority'], supportsReasoning: true,
      reasoning: { supportedEfforts: ['medium'], defaultEffort: 'medium', requestProtocol: 'openai-responses' }
    } } }
  const snapshot = ModelConnectionSnapshotSchema.parse({ schemaVersion: 1, proxyRoutingVersion: 1, revision: 12, providers: [
    { ...profile, id: 'first', accountId: 'one', name: 'First' },
    { ...profile, id: 'second', accountId: 'two', name: 'Second' },
    { ...profile, id: 'disabled', accountId: 'three', name: 'Disabled', enabled: false },
    { ...profile, id: 'sdk', accountId: 'four', name: 'SDK', kind: 'agent-sdk' }
  ] })
  const revision = vi.fn(async (_expected: number) => {})
  const deps: MemoryModelDependencies = {
    modelSnapshot: async () => snapshot,
    memoryExtraction: { settings: () => settings.current, assertProviderRevision: revision,
      harnessClient: async () => { throw new Error('unexpected harness') } }
  }
  const requests: ModelRequest[] = []
  const provider = (id: string): ModelClient => ({ provider: id, model: 'shared', async *stream(request) {
    await request.beforeProviderDispatch?.()
    requests.push(request)
    if (id === 'first') yield { kind: 'error', message: '429 insufficient_quota DO_NOT_RETAIN' }
    else yield { kind: 'assistant_text_delta', text: '{"candidates":[]}' }
  } })
  const client = new MultiProviderModelClient({ default: provider('ambient'),
    providers: new Map(['first', 'second'].map(id => [id, provider(id)])) })
  const controller = new AbortController()
  const run = (binding = selectedMemoryBinding(deps)!) => executeMemoryExtraction({ deps, binding,
    signal: controller.signal, maxOutputChars: 16000, timeoutMs: 500, client,
    request: { threadId: 'thread', turnId: 'extraction', systemPrompt: 'extract', history: [], maxTokens: 2400, stream: true }
  })
  return { primary, fallback, deps, requests, controller, settings, run, revision }
}

describe('memory extraction routing', () => {
  it('uses the pinned HTTP account, not the originating Agent session', async () => {
    const f = fixture()
    const primary = { ...f.fallback, sourceHarnessId: 'team-agent-2' }
    f.settings.current = MemoryExtractionSettingsSchema.parse({ mode: 'custom', primary })
    expect(await f.run()).toMatchObject({ result: { candidates: [] }, usedTarget: primary })
    expect(f.requests).toMatchObject([{ providerId: 'second', accountId: 'two', tools: [], privateModelUtility: true }])
    expect(f.requests[0]).not.toHaveProperty('sourceHarnessId')
  })

  it('pins each explicit account separately and clears effort and speed on fallback', async () => {
    const f = fixture()
    expect((await memoryProviderModels(f.deps)).map(p => p.providerId)).toEqual(['first', 'second'])
    expect(await f.run()).toMatchObject({ result: { candidates: [] }, usedTarget: f.fallback })
    expect(f.requests).toMatchObject([
      { providerId: 'first', accountId: 'one', model: 'shared', tools: [], reasoningEffort: 'medium',
        serviceTier: 'priority', privateModelUtility: true, maxRetryAttempts: 0 },
      { providerId: 'second', accountId: 'two', model: 'shared', tools: [], reasoningEffort: undefined,
        serviceTier: undefined, privateModelUtility: true }
    ])
    expect(f.requests[0].turnId).not.toBe(f.requests[1].turnId)
    expect(f.revision).toHaveBeenCalledWith(12)
  })

  it('passes a dynamic harness target unchanged to its one-shot adapter, never the ambient provider', async () => {
    const f = fixture()
    const primary = { kind: 'harness', harnessId: 'team-agent-2', accountId: 'work', model: 'shared' }
    f.settings.current = MemoryExtractionSettingsSchema.parse({ mode: 'custom', primary })
    const received: ModelRequest[] = []
    const adapter = vi.fn(async (): Promise<ModelClient> => ({
      provider: primary.harnessId, model: primary.model,
      async *stream(request) {
        await request.beforeProviderDispatch?.()
        received.push(request)
        yield { kind: 'assistant_text_delta', text: '{"candidates":[]}' }
      }
    }))
    f.deps.memoryExtraction!.harnessClient = adapter
    expect(await f.run()).toMatchObject({ usedTarget: primary, result: { candidates: [] } })
    expect(adapter).toHaveBeenCalledExactlyOnceWith(primary, expect.any(AbortSignal))
    expect(received).toMatchObject([{ tools: [], prefix: [], contextInstructions: [], privateModelUtility: true,
      maxRetryAttempts: 0, providerId: 'harness:team-agent-2', accountId: 'work', model: 'shared' }])
    expect(f.requests).toEqual([])
  })

  it('never falls through to the chat provider and does not expose raw errors', async () => {
    const f = fixture()
    f.settings.current = { mode: 'custom', primary: f.primary }
    const result = await f.run()
    expect(result.error).toBe('memory_quota_exhausted')
    expect(JSON.stringify(result)).not.toContain('DO_NOT_RETAIN')
    expect(f.requests).toHaveLength(1)
  })

  it.each([{ accountId: 'two' }, { reasoningEffort: 'high' }, { serviceTier: 'ultrafast' }, { model: 'unknown' }])(
    'rejects an invalid or stale route %j without sending evidence', async patch => {
      const f = fixture()
      f.settings.current = { mode: 'custom', primary: { ...f.primary, ...patch } as MemoryExtractionTarget }
      expect((await f.run()).error).toBe('memory_model_unavailable')
      expect(f.requests).toEqual([])
    })

  it('rechecks the saved selection after discovery and before sending the request', async () => {
    const f = fixture()
    f.revision.mockImplementationOnce(async () => { f.settings.current = { mode: 'auto' } })
    expect((await f.run()).error).toBe('memory_model_unavailable')
    expect(f.requests).toEqual([])
  })

  it('does not forward a malformed response or a cancelled request to another account', async () => {
    const f = fixture()
    const primary = { kind: 'harness', harnessId: 'codex', model: 'gpt-5' } as const
    f.settings.current = { mode: 'custom', primary, fallback: f.fallback }
    f.deps.memoryExtraction!.harnessClient = async () => ({ provider: 'codex', model: primary.model,
      async *stream() { yield { kind: 'assistant_text_delta', text: 'not json' } } })
    expect((await f.run()).error).toBe('memory_invalid_output')
    f.deps.memoryExtraction!.harnessClient = () => new Promise(() => {})
    const run = f.run()
    f.controller.abort()
    expect((await run).error).toBeDefined()
    expect(f.requests).toEqual([])
  })
})
