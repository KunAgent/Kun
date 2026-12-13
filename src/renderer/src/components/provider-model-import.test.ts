import { describe, expect, it } from 'vitest'
import type {
  ModelProviderModelProfileV1,
  ModelProviderProfileV1
} from '@shared/app-settings'
import type { ModelsDevCatalogResult } from '@shared/kun-gui-api'
import {
  buildProviderModelImportEntries,
  defaultSelectedProviderModelImportKeys,
  enrichCursorProviderModelProfiles,
  enrichProviderModelProfiles as enrichProfiles,
  mergeProviderModelIdsCaseInsensitive,
  providerModelImportEntryKey,
  providerModelImportResult
} from './provider-model-import'
import { applyProviderModelImport } from './use-provider-probe-operations'

// These fixture rows represent exact provider catalog matches unless overridden.
function enrichProviderModelProfiles(...args: Parameters<typeof enrichProfiles>) {
  return enrichProfiles(args[0], args[1], args[2].map((model) => ({ ...model, matchSpecificity: model.matchSpecificity ?? 'exact' })), args[3])
}

function provider(overrides: Partial<ModelProviderProfileV1> = {}): ModelProviderProfileV1 {
  return {
    id: 'acme',
    name: 'Acme',
    apiKey: 'sk-test',
    baseUrl: 'https://api.example.com/v1',
    endpointFormat: 'chat_completions',
    useProxy: false,
    models: [],
    modelProfiles: {},
    ...overrides
  }
}

function catalog(
  models: Extract<ModelsDevCatalogResult, { status: 'ok' }>['models'],
  matchMode: 'catalog' | 'enrichment-only' = 'catalog'
): ModelsDevCatalogResult {
  return {
    status: 'ok',
    providerKey: 'acme',
    providerName: 'Acme',
    matchMode,
    stale: false,
    models
  }
}

describe('provider model import merging', () => {
  it('deduplicates ids case-insensitively, preserves API casing, and does not advertise unobserved catalog-only models', () => {
    const entries = buildProviderModelImportEntries(
      provider(),
      ['Model-A', 'model-a', 'api-only'],
      catalog([
        {
          id: 'model-a',
          inputModalities: ['text', 'image'],
          outputModalities: ['text'],
          toolCalling: true
        },
        {
          id: 'catalog-only',
          inputModalities: ['text'],
          outputModalities: ['text']
        }
      ])
    )

    expect(entries.map((entry) => entry.modelId)).toEqual(['Model-A', 'api-only'])
    expect(entries[0]?.sources).toEqual(['provider-api', 'models-dev'])
    expect(entries.some((entry) => entry.modelId === 'catalog-only')).toBe(false)
    const selected = defaultSelectedProviderModelImportKeys(entries)
    expect(selected).toEqual(new Set([
      providerModelImportEntryKey('chat', 'Model-A'),
      providerModelImportEntryKey('chat', 'api-only')
    ]))
  })

  it('uses catalog modalities for endpoint classification before id fallback', () => {
    const entries = buildProviderModelImportEntries(provider(), ['visual-maker', 'sound-reader', 'omni-chat', 'voice-maker', 'movie-maker', 'music-2.6'], catalog([
      { id: 'visual-maker', inputModalities: ['text'], outputModalities: ['image'] },
      { id: 'sound-reader', inputModalities: ['audio'], outputModalities: ['text'] },
      { id: 'omni-chat', inputModalities: ['text', 'image', 'audio'], outputModalities: ['text'] },
      { id: 'voice-maker', inputModalities: ['text'], outputModalities: ['audio'] },
      { id: 'movie-maker', inputModalities: ['text'], outputModalities: ['video'] },
      { id: 'music-2.6', inputModalities: ['text'], outputModalities: ['audio'] }
    ]))
    expect(entries.map(({ modelId, kind }) => [modelId, kind])).toEqual([
      ['visual-maker', 'image'],
      ['sound-reader', 'speech'],
      ['omni-chat', 'chat'],
      ['voice-maker', 'tts'],
      ['movie-maker', 'video'],
      ['music-2.6', 'music']
    ])
  })

  it('reclassifies an existing speech entry as multimodal chat from explicit catalog metadata', () => {
    const target = provider({
      speech: {
        protocol: 'openai-transcriptions',
        baseUrl: 'https://api.example.com/v1',
        models: ['omni-chat']
      }
    })
    const entries = buildProviderModelImportEntries(target, ['omni-chat'], catalog([{
      id: 'omni-chat',
      inputModalities: ['text', 'image', 'audio'],
      outputModalities: ['text'],
      toolCalling: true
    }]))

    expect(entries[0]).toMatchObject({ kind: 'chat', alreadyExists: false })
    const picked = providerModelImportResult(
      entries,
      defaultSelectedProviderModelImportKeys(entries)
    )
    const profiles = enrichProviderModelProfiles(target, picked.chat, picked.catalogModels)
    expect(picked.chat).toEqual(['omni-chat'])
    expect(picked.speech).toEqual([])
    expect(profiles['omni-chat']).toMatchObject({
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      messageParts: ['text', 'image_url']
    })
  })

  it('keeps enrichment-only catalog rows limited to provider-confirmed ids', () => {
    const entries = buildProviderModelImportEntries(provider(), ['model-a'], catalog([
      { id: 'model-a', inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'catalog-only', inputModalities: ['text'], outputModalities: ['text'] }
    ], 'enrichment-only'))
    expect(entries.map((entry) => entry.modelId)).toEqual(['model-a'])
    expect(entries[0]?.sources).toEqual(['provider-api', 'models-dev'])
  })

  it('imports official gpt-6 IDs without models.dev metadata but never imports catalog-only IDs', () => {
    const codex = provider({ id: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex/responses' })
    const entries = buildProviderModelImportEntries(
      codex,
      ['gpt-6-sol', 'gpt-6-luna'],
      catalog([
        { id: 'gpt-6-sol', inputModalities: ['text'], outputModalities: ['text'] },
        { id: 'gpt-6-unavailable', inputModalities: ['text'], outputModalities: ['text'] }
      ], 'enrichment-only')
    )
    expect(entries.map(({ modelId, sources }) => [modelId, sources])).toEqual([
      ['gpt-6-sol', ['provider-api', 'models-dev']],
      ['gpt-6-luna', ['provider-api']]
    ])
    const picked = providerModelImportResult(entries, defaultSelectedProviderModelImportKeys(entries))
    expect(picked.chat).toEqual(['gpt-6-sol', 'gpt-6-luna'])
    expect(picked.catalogModels.map(({ id }) => id)).toEqual(['gpt-6-sol'])
  })

  it('imports Ollama Cloud API models while using its catalog only for matching metadata', () => {
    const ollama = provider({
      id: 'ollama',
      name: 'Ollama Cloud',
      baseUrl: 'https://ollama.com/v1'
    })
    const entries = buildProviderModelImportEntries(
      ollama,
      ['gpt-oss:120b', 'ollama-new:model'],
      {
        status: 'ok',
        providerKey: 'ollama-cloud',
        providerName: 'Ollama Cloud',
        matchMode: 'enrichment-only',
        stale: false,
        models: [
          {
            id: 'gpt-oss:120b',
            reasoning: true,
            toolCalling: true,
            inputModalities: ['text'],
            outputModalities: ['text'],
            contextWindowTokens: 131_072,
            maxOutputTokens: 32_768
          },
          {
            id: 'catalog-only',
            inputModalities: ['text'],
            outputModalities: ['text']
          }
        ]
      }
    )

    expect(entries.map((entry) => entry.modelId)).toEqual([
      'gpt-oss:120b',
      'ollama-new:model'
    ])
    expect(entries[0]).toMatchObject({
      sources: ['provider-api', 'models-dev'],
      catalog: {
        id: 'gpt-oss:120b',
        contextWindowTokens: 131_072,
        maxOutputTokens: 32_768
      }
    })
    expect(entries[1]?.sources).toEqual(['provider-api'])

    const picked = providerModelImportResult(
      entries,
      defaultSelectedProviderModelImportKeys(entries)
    )
    const profiles = enrichProviderModelProfiles(ollama, picked.chat, picked.catalogModels)
    expect(picked.chat).toEqual(['gpt-oss:120b', 'ollama-new:model'])
    expect(profiles['gpt-oss:120b']).toMatchObject({
      contextWindowTokens: 131_072,
      maxOutputTokens: 32_768,
      supportsToolCalling: true,
      reasoning: {
        supportedEfforts: ['auto'],
        defaultEffort: 'auto',
        requestProtocol: 'none'
      }
    })
    expect(profiles['ollama-new:model']).toBeUndefined()
  })

  it('can preselect existing ids when the provider list is authoritative', () => {
    const entries = buildProviderModelImportEntries(
      provider({ models: ['old-model', 'current-model'] }),
      ['current-model', 'new-model'],
      catalog([], 'enrichment-only')
    )

    expect(defaultSelectedProviderModelImportKeys(entries, true)).toEqual(new Set([
      providerModelImportEntryKey('chat', 'current-model'),
      providerModelImportEntryKey('chat', 'new-model')
    ]))
  })

  it('returns metadata only for selected rows', () => {
    const entries = buildProviderModelImportEntries(provider(), ['model-a', 'catalog-only'], catalog([
      { id: 'model-a', inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'catalog-only', inputModalities: ['text'], outputModalities: ['text'] }
    ]))
    const selected = new Set([providerModelImportEntryKey('chat', 'catalog-only')])
    expect(providerModelImportResult(entries, selected)).toEqual({
      chat: ['catalog-only'],
      image: [],
      speech: [],
      tts: [],
      music: [],
      video: [],
      catalogModels: [{
        id: 'catalog-only',
        inputModalities: ['text'],
        outputModalities: ['text']
      }]
    })
  })

  it('merges stored ids without case-only duplicates', () => {
    expect(mergeProviderModelIdsCaseInsensitive(
      ['Existing-Model'],
      ['existing-model', 'New-Model']
    )).toEqual(['Existing-Model', 'New-Model'])
  })
})

describe('models.dev profile enrichment', () => {
  it('adds the Cursor SDK adaptive reasoning default even without catalog metadata', () => {
    const target = provider({ modelProfiles: {} })
    const next = enrichCursorProviderModelProfiles(
      target,
      ['auto', 'composer-2.5'],
      []
    )

    expect(next.auto).toEqual({
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: true,
      messageParts: ['text'],
      reasoning: {
        supportedEfforts: ['auto'],
        defaultEffort: 'auto',
        requestProtocol: 'none'
      }
    })
    expect(next['composer-2.5']?.reasoning).toEqual({
      supportedEfforts: ['auto'],
      defaultEffort: 'auto',
      requestProtocol: 'none'
    })
  })

  it('creates a runtime-safe profile for a new imported chat model', () => {
    const target = provider()
    const next = enrichProviderModelProfiles(
      target,
      ['vision-model'],
      [{
        id: 'vision-model',
        providerKey: 'google',
        inputModalities: ['text', 'image', 'pdf'],
        outputModalities: ['text'],
        contextWindowTokens: 256_000,
        maxOutputTokens: 32_000,
        toolCalling: false,
        reasoning: true,
        description: 'Display-only field'
      }],
      { 'Vision-Model': ['vision-latest'] }
    )
    expect(next['vision-model']).toMatchObject({
      aliases: ['vision-latest'],
      contextWindowTokens: 256_000,
      maxOutputTokens: 32_000,
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      supportsToolCalling: false,
      messageParts: ['text', 'image_url'],
      reasoning: {
        supportedEfforts: ['auto'],
        defaultEffort: 'auto',
        requestProtocol: 'none'
      }
    })
    expect(next['vision-model'].evidence?.pricing?.status).toBe('unknown')
    expect(next['vision-model'].evidence?.supportsToolCalling).toMatchObject({ source: 'catalog', status: 'declared' })
    expect(next['vision-model']).not.toHaveProperty('description')
  })

  it('preserves explicit limits while recording fresh automatic capabilities', () => {
    const explicitProfile: ModelProviderModelProfileV1 = {
      aliases: ['writer'],
      maxOutputTokens: 4_096,
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: false,
      messageParts: ['text'],
      endpointFormat: 'messages',
      responsesMode: 'lite',
      reasoning: {
        supportedEfforts: ['off', 'high'],
        defaultEffort: 'high',
        requestProtocol: 'anthropic-thinking'
      }
    }
    const target = provider({ modelProfiles: { 'Model-A': explicitProfile } })
    const next = enrichProviderModelProfiles(target, ['model-a'], [{
      id: 'MODEL-A',
      inputModalities: ['text', 'image'],
      outputModalities: ['text', 'image'],
      contextWindowTokens: 1_000_000,
      maxOutputTokens: 128_000,
      toolCalling: true
    }])
    expect(next['Model-A']).toMatchObject({
      ...explicitProfile,
      contextWindowTokens: 1_000_000,
      maxOutputTokens: 4_096
    })
    expect(next['Model-A'].metadata?.observations.some((row) => row.values.maxOutputTokens === 128_000)).toBe(true)
  })

  it('retains unknown tool capability when public metadata omits it', () => {
    const next = enrichProviderModelProfiles(provider({ modelProfiles: {} }), ['unlisted'], [{ id: 'unlisted', inputModalities: ['text'], outputModalities: ['text'] }])
    expect(next.unlisted.evidence?.supportsToolCalling).toMatchObject({ status: 'unknown' })
    expect(next.unlisted.evidence?.contextWindowTokens?.status).toBe('unknown')
  })

  it('imports only explicitly reported parallel, streaming, and structured facts with their observation time', () => {
    const observedAt = '2026-09-01T00:00:00.000Z'
    const next = enrichProviderModelProfiles(provider({ modelProfiles: {} }), ['declared'], [{ id: 'declared',
      inputModalities: ['text'], outputModalities: ['text'], parallelTools: false, structuredOutput: true, observedAt }])
    expect(next.declared).toMatchObject({ parallelTools: false, structuredOutput: true })
    expect(next.declared.streaming).toBeUndefined()
    expect(next.declared.evidence?.parallelTools).toMatchObject({ source: 'catalog', status: 'declared', observedAt })
    expect(next.declared.evidence?.streaming?.status).toBe('unknown')
  })
  it('records new observations without changing existing user limits', () => {
    const profile: ModelProviderModelProfileV1 = {
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_000,
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: true,
      messageParts: ['text']
    }
    const target = provider({ modelProfiles: { 'model-a': profile } })
    expect(enrichProviderModelProfiles(target, ['model-a'], [{
      id: 'model-a',
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_000,
      toolCalling: false
    }])['model-a']).toMatchObject(profile)
  })

  it('refreshes catalog pricing on an existing profile when it differs', () => {
    const profile: ModelProviderModelProfileV1 = {
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_000,
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: true,
      messageParts: ['text']
    }
    const target = provider({ modelProfiles: { 'model-a': profile } })
    const next = enrichProviderModelProfiles(target, ['model-a'], [{
      id: 'model-a',
      inputModalities: ['text'],
      outputModalities: ['text'],
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_000,
      pricing: { inputUsdPerMillion: 2, outputUsdPerMillion: 6 }
    }])
    expect(next['model-a']?.pricing).toEqual({
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 6
    })
    // Unchanged pricing keeps the original profile map identity.
    expect(enrichProviderModelProfiles(target, ['model-a'], [{
      id: 'model-a',
      inputModalities: ['text'],
      outputModalities: ['text'],
      contextWindowTokens: 128_000,
      maxOutputTokens: 8_000
    }])['model-a']).toMatchObject(profile)
  })

  it('hydrates existing unprofiled models with current models.dev capabilities', () => {
    const target = provider({ models: ['glm-5.2', 'kimi-k2.5'] })
    const entries = buildProviderModelImportEntries(
      target,
      ['glm-5.2', 'kimi-k2.5'],
      catalog([
        {
          id: 'glm-5.2',
          inputModalities: ['text'],
          outputModalities: ['text'],
          contextWindowTokens: 1_000_000,
          maxOutputTokens: 131_072,
          reasoning: true,
          toolCalling: true,
          pricing: {
            inputUsdPerMillion: 1,
            outputUsdPerMillion: 3,
            cacheReadUsdPerMillion: 0.1
          }
        },
        {
          id: 'kimi-k2.5',
          inputModalities: ['text', 'image', 'video'],
          outputModalities: ['text'],
          contextWindowTokens: 262_144,
          maxOutputTokens: 65_536,
          reasoning: true,
          toolCalling: true
        }
      ])
    )
    const result = providerModelImportResult(entries, new Set())
    const next = enrichProviderModelProfiles(target, target.models, result.catalogModels)

    expect(next['glm-5.2']).toMatchObject({
      contextWindowTokens: 1_000_000,
      maxOutputTokens: 131_072,
      inputModalities: ['text'],
      supportsToolCalling: true,
      reasoning: { requestProtocol: 'none' },
      pricing: {
        inputUsdPerMillion: 1,
        outputUsdPerMillion: 3,
        cacheReadUsdPerMillion: 0.1
      }
    })
    expect(next['kimi-k2.5']).toMatchObject({
      contextWindowTokens: 262_144,
      maxOutputTokens: 65_536,
      inputModalities: ['text', 'image'],
      messageParts: ['text', 'image_url'],
      supportsToolCalling: true,
      reasoning: { requestProtocol: 'none' }
    })
  })

  it('returns metadata for matching existing rows even when no new model is selected', () => {
    const entries = buildProviderModelImportEntries(
      provider({ models: ['glm-5.2'] }),
      ['glm-5.2'],
      catalog([{
        id: 'glm-5.2',
        inputModalities: ['text'],
        outputModalities: ['text'],
        contextWindowTokens: 1_000_000,
        maxOutputTokens: 131_072,
        reasoning: true,
        toolCalling: true
      }])
    )

    expect(providerModelImportResult(entries, new Set()).catalogModels).toHaveLength(1)
  })

  it('surfaces deepseek-asr and deepseek-tts from live DeepSeek API pull and configures capabilities', () => {
    const deepseek = provider({
      id: 'deepseek',
      name: 'DeepSeek',
      presetSource: { presetId: 'deepseek', mode: 'api' },
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-ds',
      models: []
    })
    const entries = buildProviderModelImportEntries(
      deepseek,
      ['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash'],
      catalog([])
    )

    expect(entries.find((entry) => entry.kind === 'speech' && entry.modelId === 'deepseek-asr')).toMatchObject({
      kind: 'speech',
      modelId: 'deepseek-asr',
      sources: ['provider-api']
    })
    expect(entries.find((entry) => entry.kind === 'tts' && entry.modelId === 'deepseek-tts')).toMatchObject({
      kind: 'tts',
      modelId: 'deepseek-tts',
      sources: ['provider-api']
    })

    const picked = providerModelImportResult(
      entries,
      new Set(entries.map((entry) => providerModelImportEntryKey(entry.kind, entry.modelId)))
    )
    expect(picked.chat).toEqual(['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash'])
    expect(picked.speech).toEqual(['deepseek-asr'])
    expect(picked.tts).toEqual(['deepseek-tts'])

    const updated = applyProviderModelImport(deepseek, picked, true)
    expect(updated.speech).toMatchObject({
      protocol: 'deepseek-asr',
      models: ['deepseek-asr'],
      baseUrl: 'https://api.deepseek.com'
    })
    expect(updated.textToSpeech).toMatchObject({
      protocol: 'deepseek-tts',
      models: ['deepseek-tts'],
      baseUrl: 'https://api.deepseek.com'
    })
  })

  it('matches models/-prefixed Gemini API ids against unprefixed Google models.dev entries', () => {
    const gemini = provider({
      id: 'gemini-api',
      name: 'Google Gemini API',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      models: []
    })
    const entries = buildProviderModelImportEntries(
      gemini,
      ['models/gemini-4-hydrogen', 'models/gemini-2.5-flash-image'],
      {
        status: 'ok',
        providerKey: 'google',
        providerName: 'Google',
        matchMode: 'catalog',
        stale: false,
        models: [
          {
            id: 'gemini-4-hydrogen',
            inputModalities: ['text', 'image'],
            outputModalities: ['text'],
            contextWindowTokens: 1_048_576,
            maxOutputTokens: 65_536,
            reasoning: true,
            toolCalling: true,
            pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 3 },
            matchSpecificity: 'exact'
          },
          {
            id: 'gemini-2.5-flash-image',
            inputModalities: ['text', 'image'],
            outputModalities: ['image'],
            matchSpecificity: 'exact'
          }
        ]
      }
    )
    expect(entries.find((entry) => entry.modelId === 'models/gemini-4-hydrogen')).toMatchObject({
      kind: 'chat',
      sources: ['provider-api', 'models-dev']
    })
    expect(entries.find((entry) => entry.modelId === 'models/gemini-2.5-flash-image')).toMatchObject({
      kind: 'image',
      sources: ['provider-api', 'models-dev']
    })
    const picked = providerModelImportResult(entries, defaultSelectedProviderModelImportKeys(entries))
    const profiles = enrichProviderModelProfiles(gemini, picked.chat, picked.catalogModels)
    expect(profiles['models/gemini-4-hydrogen']).toMatchObject({
      contextWindowTokens: 1_048_576,
      maxOutputTokens: 65_536,
      inputModalities: ['text', 'image'],
      messageParts: ['text', 'image_url'],
      supportsReasoning: true,
      pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 3 }
    })
  })
})
