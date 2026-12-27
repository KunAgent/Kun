import { describe, expect, it, vi } from 'vitest'
import {
  contextThresholdsForModel,
  modelCapabilitiesForModel,
  modelCapabilitiesForProviderModel,
  modelContextProfilesForProvider,
  modelContextProfilesFromConfig,
  resolveModelContextProfile,
  safeProviderReasoningCapability,
  type ModelContextProfileConfig
} from './model-context-profile.js'

describe('DeepSeek flash aliases', () => {
  it.each(['models.profiles', 'contextCompaction.modelProfiles'])('preserves a global relay alias from %s', (source) => {
    const model = 'deepseek-flash'
    const relay = { model, baseUrl: 'https://relay.example/v1' }
    const limits = { contextWindowTokens: 128_000, maxOutputTokens: 4096,
      inputModalities: ['text', 'image'], messageParts: ['text', 'image_url'] } as const
    const read = (exact?: ModelContextProfileConfig) => {
      const saved = { 'deepseek-v4-flash': { aliases: [model], ...limits }, ...(exact ? { [model]: exact } : {}) }
      return modelContextProfilesFromConfig(source === 'models.profiles'
        ? { models: { profiles: saved } } : { contextCompaction: { modelProfiles: saved } })
    }
    const profiles = read()
    const scoped = modelContextProfilesForProvider(relay, profiles)
    expect.soft(modelCapabilitiesForProviderModel(relay, profiles)).toMatchObject(limits)
    expect.soft(modelCapabilitiesForModel(model, scoped)).toMatchObject(limits)
    expect.soft(contextThresholdsForModel(model, undefined, scoped)).toEqual({ softThreshold: 96_000, hardThreshold: 108_800 })
    expect(modelCapabilitiesForProviderModel({ model, baseUrl: 'https://api.deepseek.com' }, profiles))
      .toMatchObject({ contextWindowTokens: 1_000_000, inputModalities: ['text', 'image'] })

    const exact = { contextWindowTokens: 64_000, maxOutputTokens: 2048,
      inputModalities: ['text'], messageParts: ['text'] } as const
    const explicit = read(exact)
    expect(modelCapabilitiesForProviderModel(relay, explicit)).toMatchObject(exact)
    expect(modelCapabilitiesForModel(model, modelContextProfilesForProvider(relay, explicit))).toMatchObject(exact)
  })
  it('gives the harness catalog short id the same reasoning facts as v4-flash', () => {
    for (const id of ['deepseek-v4-flash', 'deepseek-flash']) {
      const capabilities = modelCapabilitiesForModel(id)
      expect(capabilities.contextWindowTokens).toBe(1_000_000)
      expect(capabilities.reasoning?.supportedEfforts).toEqual(['off', 'high', 'max'])
      expect(capabilities.reasoning?.defaultEffort).toBe('max')
      expect(capabilities.evidence?.reasoning?.status).not.toBe('unknown')
    }
  })
  it('keeps DeepSeek V4.1 Flash multimodal under its vendor model id', () => {
    // Vendors serve this model as `deepseek-v4.1-flash`; without a declared
    // profile the id matched nothing and fell back to text-only input.
    const capabilities = modelCapabilitiesForModel('deepseek-v4.1-flash')
    expect(capabilities.inputModalities).toEqual(['text', 'image'])
    expect(capabilities.messageParts).toEqual(['text', 'image_url'])
    expect(capabilities.contextWindowTokens).toBe(1_000_000)
    expect(capabilities.reasoning?.supportedEfforts).toEqual(['off', 'high', 'max'])
    expect(resolveModelContextProfile('deepseek-v4.1-flash')?.canonicalModel).toBe('deepseek-v4.1-flash')
  })
})

describe('contextThresholdsForModel safety cap', () => {
  it('caps soft/hard thresholds to 75%/85% of the context window', () => {
    // A config-provided profile that sets thresholds dangerously close to
    // the full window (98%/99%) must be clamped so compaction still has
    // headroom to run before the real window is exceeded.
    const profiles = [
      {
        canonicalModel: 'deepseek-v4-pro',
        modelIds: ['deepseek-v4-pro'] as readonly string[],
        contextWindowTokens: 1_000_000,
        softThreshold: 980_000,
        hardThreshold: 990_000,
        inputModalities: ['text'] as const,
        outputModalities: ['text'] as const,
        supportsToolCalling: true,
        messageParts: ['text'] as const
      }
    ]
    const thresholds = contextThresholdsForModel('deepseek-v4-pro', undefined, profiles)
    expect(thresholds.softThreshold).toBe(750_000)
    expect(thresholds.hardThreshold).toBe(850_000)
  })

  it('leaves already-safe thresholds untouched', () => {
    const profiles = [
      {
        canonicalModel: 'deepseek-v4-pro',
        modelIds: ['deepseek-v4-pro'] as readonly string[],
        contextWindowTokens: 1_000_000,
        softThreshold: 500_000,
        hardThreshold: 600_000,
        inputModalities: ['text'] as const,
        outputModalities: ['text'] as const,
        supportsToolCalling: true,
        messageParts: ['text'] as const
      }
    ]
    const thresholds = contextThresholdsForModel('deepseek-v4-pro', undefined, profiles)
    expect(thresholds.softThreshold).toBe(500_000)
    expect(thresholds.hardThreshold).toBe(600_000)
  })

  it('returns the fallback when no profile matches', () => {
    const fallback = { softThreshold: 1234, hardThreshold: 5678 }
    const thresholds = contextThresholdsForModel('unknown-model', fallback, [])
    expect(thresholds).toEqual(fallback)
  })

  it('keeps explicit fallback thresholds while unknown models assume a 1M window', () => {
    expect(contextThresholdsForModel('private-model')).toEqual({ softThreshold: 750_000, hardThreshold: 850_000 })
    const declared = { softThreshold: 750_000, hardThreshold: 850_000 }
    expect(contextThresholdsForModel('capacity-supplied-by-resolver', declared, [])).toEqual(declared)
  })

  it('derives safe thresholds from a Gemini context-window-only profile', () => {
    const profiles = modelContextProfilesFromConfig({
      models: {
        profiles: {
          'gemini-2.5-flash': {
            contextWindowTokens: 1_048_576,
            maxOutputTokens: 65_536
          }
        }
      }
    })

    expect(contextThresholdsForModel('gemini-2.5-flash', undefined, profiles)).toEqual({
      softThreshold: 786_432,
      hardThreshold: 891_289
    })
    expect(modelCapabilitiesForModel('gemini-2.5-flash', profiles)).toMatchObject({
      contextWindowTokens: 1_048_576,
      maxOutputTokens: 65_536
    })
  })
})

describe('sparse provider model profiles', () => {
  it('merges a pricing/reasoning-only profile for an unknown model without throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const profiles = modelContextProfilesFromConfig({
        models: {
          profiles: {
            'my-private-model': {
              pricing: { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6 },
              reasoning: {
                supportedEfforts: ['low', 'high'],
                defaultEffort: 'low',
                requestProtocol: 'openai-chat-completions'
              }
            }
          }
        }
      })

      // No window/thresholds configured -> the assumed 1M window applies,
      // with thresholds derived at the standard 75%/85% ratios.
      expect(resolveModelContextProfile('my-private-model', profiles)).toMatchObject({
        contextWindowTokens: 1_000_000,
        softThreshold: 750_000,
        hardThreshold: 850_000,
        pricing: { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6 },
        reasoning: { requestProtocol: 'openai-chat-completions' }
      })
      expect(warn).toHaveBeenCalledOnce()
      expect(warn.mock.calls[0]?.[0]).toContain('my-private-model')
      expect(modelCapabilitiesForModel('my-private-model', profiles)).toMatchObject({
        contextWindowTokens: 1_000_000,
        pricing: { inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6 }
      })
    } finally {
      warn.mockRestore()
    }
  })

  it('derives the window from configured thresholds when no window is given', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const profiles = modelContextProfilesFromConfig({
        models: {
          profiles: {
            'thresholds-only': { softThreshold: 24_000, hardThreshold: 30_000 }
          }
        }
      })

      expect(resolveModelContextProfile('thresholds-only', profiles)).toMatchObject({
        contextWindowTokens: 30_000,
        softThreshold: 24_000,
        hardThreshold: 30_000
      })
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('still rejects a hard threshold below the soft threshold', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(() => modelContextProfilesFromConfig({
        models: {
          profiles: {
            'inverted': { softThreshold: 30_000, hardThreshold: 24_000 }
          }
        }
      })).toThrow('hard threshold must be >= soft threshold')
      // A lone threshold is still not enough capacity information.
      expect(() => modelContextProfilesFromConfig({
        models: { profiles: { 'half-configured': { softThreshold: 30_000 } } }
      })).toThrow('needs a context window or thresholds')
    } finally {
      warn.mockRestore()
    }
  })
})

describe('per-model endpointFormat', () => {
  it('carries a configured maxOutputTokens from models.profiles into capabilities', () => {
    const profiles = modelContextProfilesFromConfig({
      models: {
        profiles: {
          'long-writer': { contextWindowTokens: 256_000, maxOutputTokens: 32_000 }
        }
      }
    })

    expect(modelCapabilitiesForModel('long-writer', profiles).maxOutputTokens).toBe(32_000)
  })

  it('carries a configured endpointFormat from models.profiles into capabilities', () => {
    const profiles = modelContextProfilesFromConfig({
      models: {
        profiles: {
          'minimax-m3': { contextWindowTokens: 256_000, endpointFormat: 'messages' },
          'glm-5.1': { contextWindowTokens: 131_072 }
        }
      }
    })
    expect(modelCapabilitiesForModel('minimax-m3', profiles).endpointFormat).toBe('messages')
    // A model without an override inherits (no endpointFormat emitted).
    expect(modelCapabilitiesForModel('glm-5.1', profiles).endpointFormat).toBeUndefined()
  })

  it('omits endpointFormat for unknown models so they inherit the provider format', () => {
    const model = modelCapabilitiesForModel('unknown-model', [])

    expect(model.contextWindowTokens).toBe(1_000_000)
    expect(model.endpointFormat).toBeUndefined()
  })
})

describe('built-in reasoning compatibility profiles', () => {
  it('suppresses a stale thinking toggle only for OpenCode Go accounts', () => {
    const stale = {
      supportedEfforts: ['off', 'low', 'medium', 'high', 'max'],
      defaultEffort: 'max',
      requestProtocol: 'thinking-toggle-chat-completions'
    } satisfies NonNullable<Parameters<typeof safeProviderReasoningCapability>[1]>
    expect(safeProviderReasoningCapability({
      providerId: 'opencode-go-2',
      presetSource: 'opencode-go',
      model: 'muse-spark-1.2-contributor'
    }, stale)).toEqual({
      supportedEfforts: ['auto'],
      defaultEffort: 'auto',
      requestProtocol: 'none'
    })
    expect(safeProviderReasoningCapability({
      providerId: 'custom-provider',
      model: 'muse-spark-1.2-contributor'
    }, stale)).toEqual(stale)
  })

  it('keeps audited Codex Responses variants available for legacy snapshots', () => {
    expect(modelCapabilitiesForModel('gpt-5.6-luna')).toMatchObject({
      contextWindowTokens: 372_000,
      inputModalities: ['text', 'image'],
      responsesMode: 'lite',
      reasoning: {
        supportedEfforts: ['low', 'medium', 'high', 'max'],
        defaultEffort: 'high',
        requestProtocol: 'openai-responses'
      }
    })
  })

  it('keeps audited GLM variants available when provider metadata is missing', () => {
    expect(modelCapabilitiesForModel('glm-5.2')).toMatchObject({
      contextWindowTokens: 1_000_000,
      reasoning: {
        supportedEfforts: ['off', 'high', 'max'],
        defaultEffort: 'max',
        requestProtocol: 'glm-chat-completions'
      }
    })

    const configured = modelContextProfilesFromConfig({
      models: {
        profiles: {
          'glm-5.2': {
            contextWindowTokens: 131_072,
            inputModalities: ['text', 'image']
          }
        }
      }
    })
    expect(modelCapabilitiesForModel('opencode-go/glm-5.2', configured)).toMatchObject({
      contextWindowTokens: 131_072,
      inputModalities: ['text', 'image'],
      reasoning: {
        supportedEfforts: ['off', 'high', 'max'],
        requestProtocol: 'glm-chat-completions'
      }
    })
  })

  it('does not invent reasoning variants for unknown custom models', () => {
    expect(modelCapabilitiesForModel('my-private-model').reasoning).toBeUndefined()
  })

  it.each([
    ['kimi-code', 'k3', 'https://api.kimi.com/coding/v1', 'openai-chat-completions', ['low', 'high', 'max']],
    ['grok-subscription', 'grok-4.5', 'https://cli-chat-proxy.grok.com/v1', 'openai-responses', ['low', 'medium', 'high']],
    ['opencode-go', 'grok-4.5', 'https://opencode.ai/zen/go/v1', 'openai-chat-completions', ['low', 'medium', 'high']],
    ['claude-subscription', 'claude-sonnet-4-6', 'https://api.anthropic.com', 'anthropic-thinking', ['low', 'medium', 'high', 'max']],
    ['xiaomi-token-plan', 'mimo-v2.5-pro', 'https://token-plan-cn.xiaomimimo.com/v1', 'mimo-chat-completions', ['off', 'low', 'medium', 'high']],
    ['minimax', 'MiniMax-M3', 'https://api.minimaxi.com/anthropic', 'anthropic-thinking', ['auto', 'off']],
    ['aliyun', 'qwq-plus', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-chat-completions', ['auto', 'off']],
    ['tencentcloud-token-plan', 'hunyuan-t1-latest', 'https://api.lkeap.cloud.tencent.com/plan/v3', 'thinking-toggle-chat-completions', ['auto', 'off']],
    ['volcengine-coding-plan', 'doubao-seed-1-6-250615', 'https://ark.cn-beijing.volces.com/api/coding/v3', 'thinking-toggle-chat-completions', ['auto', 'off']],
    ['zenmux', 'openai/gpt-5.4', 'https://zenmux.ai/api/v1', 'openai-chat-completions', ['low', 'medium', 'high']]
  ])('restores %s/%s provider-scoped variants', (
    providerId,
    model,
    baseUrl,
    requestProtocol,
    supportedEfforts
  ) => {
    expect(modelCapabilitiesForProviderModel({
      providerId,
      baseUrl,
      kind: providerId === 'claude-subscription' ? 'agent-sdk' : 'http',
      model
    }).reasoning).toEqual({
      supportedEfforts,
      defaultEffort: providerId === 'minimax' || providerId.startsWith('aliyun') ||
        providerId.startsWith('tencentcloud') || providerId.startsWith('volcengine')
        ? 'auto'
        : providerId === 'zenmux' || providerId === 'opencode-go' ? 'medium' : 'high',
      requestProtocol
    })
  })

  it('publishes the MiniMax-M3.1-Flash five-effort profile without inheriting M3 off semantics', () => {
    expect(modelCapabilitiesForProviderModel({
      providerId: 'minimax',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      kind: 'http',
      model: 'MiniMax-M3.1-Flash'
    }).reasoning).toEqual({
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'max',
      requestProtocol: 'anthropic-thinking'
    })
  })

  it('does not apply aggregator variants to an unknown custom endpoint', () => {
    expect(modelCapabilitiesForProviderModel({
      providerId: 'private',
      baseUrl: 'https://private.example/v1',
      model: 'private-reasoning-model'
    }).reasoning).toBeUndefined()
  })

  it.each([
    ['grok-4.5', 'https://cli-chat-proxy.grok.com.attacker.test', 'openai-responses'],
    ['mimo-private', 'https://xiaomimimo.com.attacker.test', 'mimo-chat-completions'],
    ['minimax-m3-private', 'https://minimaxi.com.attacker.test', 'anthropic-thinking'],
    ['minimax-m3-private', 'https://minimax.io.attacker.test', 'anthropic-thinking'],
    ['qwq-private', 'https://dashscope.aliyuncs.com.attacker.test', 'qwen-chat-completions'],
    ['qwq-private', 'https://region.maas.aliyuncs.com.attacker.test', 'qwen-chat-completions'],
    ['hunyuan-t1-private', 'https://hunyuan.cloud.tencent.com.attacker.test', 'thinking-toggle-chat-completions'],
    ['hunyuan-t1-private', 'https://lkeap.cloud.tencent.com.attacker.test', 'thinking-toggle-chat-completions'],
    ['doubao-private', 'https://volces.com.attacker.test', 'thinking-toggle-chat-completions']
  ])('does not trust a provider domain embedded in an attacker hostname for %s', (
    model,
    baseUrl,
    requestProtocol
  ) => {
    expect(modelCapabilitiesForProviderModel({
      providerId: 'private',
      baseUrl,
      model
    }).reasoning?.requestProtocol).not.toBe(requestProtocol)
  })

  it('advertises priority only for eligible Codex subscription models', () => {
    for (const model of ['gpt-5.4', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6.1-sol']) {
      expect(modelCapabilitiesForProviderModel({
        providerId: 'codex-2',
        presetSource: 'codex',
        model
      }).serviceTiers).toEqual(['priority'])
    }
    expect(modelCapabilitiesForProviderModel({
      providerId: 'codex-2',
      presetSource: 'codex',
      model: 'gpt-5.4-mini'
    }).serviceTiers).toBeUndefined()
    expect(modelCapabilitiesForProviderModel({
      providerId: 'codex-2',
      presetSource: 'codex',
      model: 'gpt-5.3-codex-spark'
    }).serviceTiers).toBeUndefined()
    expect(modelCapabilitiesForProviderModel({
      providerId: 'private-openai',
      model: 'gpt-6-astra'
    }).serviceTiers).toBeUndefined()
  })

  it('uses ZenMux chat reasoning for routed DeepSeek models and excludes non-reasoning ids', () => {
    expect(modelCapabilitiesForProviderModel({
      providerId: 'zenmux',
      baseUrl: 'https://zenmux.ai/api/v1',
      model: 'deepseek/deepseek-v4-pro'
    }).reasoning?.requestProtocol).toBe('openai-chat-completions')
    expect(modelCapabilitiesForProviderModel({
      providerId: 'zenmux',
      baseUrl: 'https://zenmux.ai/api/v1',
      model: 'x-ai/grok-4.2-fast-non-reasoning'
    }).reasoning).toBeUndefined()
  })

  it.each([
    ['models/gemini-4-hydrogen', ['low', 'medium', 'high', 'xhigh'], 'high', undefined],
    ['gemini-4-neon', ['low', 'medium', 'high', 'xhigh'], 'high', undefined],
    ['models/gemini-4-carbon', ['low', 'medium', 'high'], 'medium', undefined],
    ['models/gemini-4-argon', ['low', 'medium', 'high'], 'medium', undefined],
    ['models/gemini-3-pro-preview', ['low', 'high'], 'high', undefined],
    ['models/gemini-3.5-flash-lite', ['low', 'medium', 'high'], 'low', undefined],
    ['models/gemini-3.1-pro-preview', ['low', 'medium', 'high'], 'high', undefined],
    ['models/gemini-3-flash-preview', ['low', 'medium', 'high'], 'medium', undefined],
    ['models/gemini-2.5-pro', ['low', 'medium', 'high'], 'high', undefined],
    ['models/gemini-2.5-flash', ['off', 'low', 'medium', 'high'], 'medium', { off: 'none', low: 'low', medium: 'medium', high: 'high' }],
    ['models/gemini-2.5-flash-lite', ['off', 'low', 'medium', 'high'], 'off', { off: 'none', low: 'low', medium: 'medium', high: 'high' }]
  ])('declares Google Gemini API vision, 1M window, and reasoning efforts for %s', (
    model,
    supportedEfforts,
    defaultEffort,
    effortMapping
  ) => {
    const capabilities = modelCapabilitiesForProviderModel({
      providerId: 'gemini-api',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      kind: 'http',
      model
    })
    expect(capabilities).toMatchObject({
      contextWindowTokens: 1_048_576,
      inputModalities: ['text', 'image'],
      messageParts: ['text', 'image_url'],
      supportsToolCalling: true,
      supportsReasoning: true,
      reasoning: {
        supportedEfforts,
        defaultEffort,
        requestProtocol: 'openai-chat-completions',
        ...(effortMapping ? { effortMapping } : {})
      }
    })
    expect(capabilities.evidence?.reasoning?.status).toBe('declared')
    expect(capabilities.evidence?.contextWindowTokens?.status).toBe('declared')
  })

  it('excludes non-thinking Gemini variants and untrusted endpoints from Gemini API defaults', () => {
    const base = {
      providerId: 'gemini-api',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      kind: 'http' as const
    }
    for (const model of ['models/gemini-2.0-flash', 'models/gemini-2.5-flash-image', 'models/gemini-2.5-flash-preview-tts', 'models/gemma-3-27b-it']) {
      expect(modelCapabilitiesForProviderModel({ ...base, model }).reasoning).toBeUndefined()
    }
    for (const bad of [
      { providerId: 'gemini-api', presetSource: 'gemini-api', baseUrl: 'https://relay.example/v1' },
      { providerId: 'custom', baseUrl: 'https://generativelanguage.googleapis.com.attacker.test/v1beta/openai' },
      { providerId: 'gemini-api', baseUrl: base.baseUrl, endpoints: { chat_completions: 'https://relay.example/v1' } }
    ]) {
      const capabilities = modelCapabilitiesForProviderModel({ ...bad, model: 'models/gemini-4-hydrogen' })
      expect(capabilities.reasoning).toBeUndefined()
      expect(capabilities.evidence?.contextWindowTokens?.status).toBe('unknown')
    }
    expect(modelCapabilitiesForProviderModel({
      providerId: 'my-google',
      baseUrl: base.baseUrl,
      model: 'models/gemini-4-hydrogen'
    }).reasoning?.supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])
  })
})
