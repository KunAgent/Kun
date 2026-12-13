import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_KUN_CAPABILITIES_CONFIG } from '../contracts/capabilities.js'
import { expandHomePath, FastContextConfigSchema, LabConfigSchema, LabPptAgentConfigSchema, readKunConfigFile, RuntimeTuningConfigSchema } from './kun-config.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

describe('RuntimeTuningConfigSchema streamIdleTimeoutMs', () => {
  it('accepts a custom timeout, including 0 to disable the guard', () => {
    expect(RuntimeTuningConfigSchema.safeParse({ streamIdleTimeoutMs: 300_000 }).success).toBe(true)
    expect(RuntimeTuningConfigSchema.safeParse({ streamIdleTimeoutMs: 0 }).success).toBe(true)
  })

  it('rejects negative or fractional timeouts', () => {
    expect(RuntimeTuningConfigSchema.safeParse({ streamIdleTimeoutMs: -1 }).success).toBe(false)
    expect(RuntimeTuningConfigSchema.safeParse({ streamIdleTimeoutMs: 1.5 }).success).toBe(false)
  })
})

describe('RuntimeTuningConfigSchema turn admission', () => {
  it('accepts a bounded positive global turn concurrency cap', () => {
    expect(RuntimeTuningConfigSchema.safeParse({
      turnLimits: { maxConcurrentTurns: 4 }
    }).success).toBe(true)
  })

  it('rejects zero, fractions, and excessive global turn caps', () => {
    expect(RuntimeTuningConfigSchema.safeParse({
      turnLimits: { maxConcurrentTurns: 0 }
    }).success).toBe(false)
    expect(RuntimeTuningConfigSchema.safeParse({
      turnLimits: { maxConcurrentTurns: 1.5 }
    }).success).toBe(false)
    expect(RuntimeTuningConfigSchema.safeParse({
      turnLimits: { maxConcurrentTurns: 257 }
    }).success).toBe(false)
  })
})

describe('RuntimeTuningConfigSchema Agent Perspective capture', () => {
  it('defaults an existing llmDebug block to enabled', () => {
    expect(RuntimeTuningConfigSchema.parse({
      llmDebug: {}
    }).llmDebug).toEqual({ enabled: true })
  })

  it('preserves explicit facility and new-thread capture defaults', () => {
    expect(RuntimeTuningConfigSchema.parse({
      llmDebug: { enabled: true, defaultThreadCaptureEnabled: true }
    }).llmDebug).toEqual({ enabled: true, defaultThreadCaptureEnabled: true })
    expect(RuntimeTuningConfigSchema.parse({
      llmDebug: { enabled: false, defaultThreadCaptureEnabled: false }
    }).llmDebug).toEqual({ enabled: false, defaultThreadCaptureEnabled: false })
  })
})

describe('default subagent parallelism', () => {
  it('defaults max parallel subagent runs to 256', () => {
    expect(DEFAULT_KUN_CAPABILITIES_CONFIG.subagents.maxParallel).toBe(256)
  })

  it('defaults proactive retry to three main-agent attempts', () => {
    expect(DEFAULT_KUN_CAPABILITIES_CONFIG.subagents.proactiveRetry).toEqual({
      enabled: true,
      maxAttempts: 3
    })
  })
})

describe('expandHomePath', () => {
  it('expands Windows-style home-relative paths', () => {
    expect(expandHomePath('~\\kun\\config.json')).toBe(join(homedir(), 'kun', 'config.json'))
  })

  it('leaves non-home tilde prefixes untouched', () => {
    expect(expandHomePath('~other/config.json')).toBe('~other/config.json')
  })
})

describe('readKunConfigFile provider compatibility', () => {
  async function withConfigFile(contents: string, run: (path: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'kun-config-'))
    const path = join(dir, 'config.json')
    await writeFile(path, contents, 'utf8')
    try {
      await run(path)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  it('accepts providers.modelProfiles written by the current GUI', async () => {
    await withConfigFile(JSON.stringify({
      serve: {
        providers: {
          deepseek: {
            kind: 'http',
            baseUrl: 'https://api.deepseek.com',
            modelProfiles: {
              'deepseek-v4-pro': { contextWindowTokens: 128_000 }
            }
          }
        }
      }
    }), async (path) => {
      const loaded = readKunConfigFile(path)
      const profile = loaded.config.serve?.providers?.deepseek?.modelProfiles
      expect(profile?.['deepseek-v4-pro']?.contextWindowTokens).toBe(128_000)
    })
  })

  it('migrates the legacy gemini-cli-subscription kind idempotently', async () => {
    await withConfigFile(JSON.stringify({
      serve: {
        providers: {
          'gemini-cli-subscription': {
            kind: 'gemini-cli-subscription',
            modelProfiles: { 'gemini-2.5-flash': { contextWindowTokens: 1_000_000 } }
          }
        }
      }
    }), async (path) => {
      const loaded = readKunConfigFile(path)
      expect(loaded.config.serve?.providers?.['gemini-cli-subscription']?.kind)
        .toBe('gemini-cli-api')
    })
  })

  it('fails closed with the offending provider path for unknown kinds', async () => {
    await withConfigFile(JSON.stringify({
      serve: {
        providers: {
          mystery: { kind: 'not-a-kind', baseUrl: 'https://example.test' }
        }
      }
    }), async (path) => {
      let message = ''
      try {
        readKunConfigFile(path)
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('Invalid Kun config')
      expect(message).toContain('providers')
      expect(message).toContain('mystery')
      expect(message).toContain('kind')
    })
  })

  it('preserves capabilities.browserUse during forward-compatible config fallback', async () => {
    await withConfigFile(JSON.stringify({
      capabilities: {
        browserUse: { enabled: true, mode: 'public', approvalMode: 'auto-safe' },
        futureCapability: { enabled: true }
      }
    }), async (path) => {
      const loaded = readKunConfigFile(path)
      expect(loaded.config.capabilities.browserUse.enabled).toBe(true)
      expect(loaded.config.capabilities.browserUse.mode).toBe('public')
      expect(loaded.config.capabilities.browserUse.approvalMode).toBe('auto-safe')
    })
  })
})

describe('LabPptAgentConfigSchema', () => {
  it('defaults the PPT tools and generated image assets on', () => {
    expect(LabPptAgentConfigSchema.parse({})).toEqual({ enabled: true, imageAssets: true })
  })

  it('drops retired PPT sub-agent keys from older config files', () => {
    expect(LabPptAgentConfigSchema.parse({
      imageFirst: false,
      imageAssets: false,
      model: 'gpt-5.4',
      providerId: 'codex-2',
      reasoningEffort: 'high',
      fast: true
    })).toEqual({ enabled: true, imageAssets: false })
  })

  it('defaults pptAgent inside LabConfigSchema', () => {
    const lab = LabConfigSchema.parse({})
    expect(lab.pptAgent).toEqual({ enabled: true, imageAssets: true })
  })

  it('accepts the retired master switch for compatibility without dropping image preference', () => {
    expect(LabConfigSchema.parse({ pptAgent: { enabled: false, imageAssets: false } }).pptAgent)
      .toEqual({ enabled: false, imageAssets: false })
  })

  it('drops the retired Gen UI and MCP Apps Lab flags', () => {
    const lab = LabConfigSchema.parse({ genUi: { enabled: false }, mcpApps: { enabled: false } })
    expect(lab).not.toHaveProperty('genUi')
    expect(lab).not.toHaveProperty('mcpApps')
  })

  it('defaults Fast Context at the config root', () => {
    expect(FastContextConfigSchema.parse({})).toEqual({ enabled: true, fast: false })
  })
})

describe('Rooms scheduler capacity', () => {
  it('accepts a bounded global ceiling and rejects invalid ceilings', () => {
    expect(RuntimeTuningConfigSchema.parse({ rooms: { maxConcurrentTasks: 4 } }).rooms?.maxConcurrentTasks).toBe(4)
    for (const maxConcurrentTasks of [0, -1, 1.5, 33]) {
      expect(RuntimeTuningConfigSchema.safeParse({ rooms: { maxConcurrentTasks } }).success).toBe(false)
    }
  })
})
