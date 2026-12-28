import { describe, expect, it } from 'vitest'
import {
  defaultClawSettings,
  defaultModelProviderSettings,
  mergeKunRuntimeSettings,
  defaultKunRuntimeSettings,
  defaultScheduleSettings,
  defaultWorkflowSettings,
  defaultTerminalSettings,
  defaultRemoteAccessSettings,
  defaultDesignSettings,
  defaultWriteSettings,
  getModelProviderPreset,
  defaultKeyboardShortcuts,
  modelProviderPresetProfile,
  normalizeWriteAgentPresets,
  normalizeAppSettings,
  type AppSettingsV1
} from './app-settings'

function settings(): AppSettingsV1 {
  return {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 0.82,
    chatContentMaxWidthPx: 896,
    composerSendKey: 'enter',
    provider: defaultModelProviderSettings(),
    agents: {
      kun: defaultKunRuntimeSettings()
    },
    workspaceRoot: '/tmp/workspace',
    conversationWorkspaceRoot: '~/Documents/Kun',
    log: { enabled: false, retentionDays: 7 },
    checkpointCleanup: { createEnabled: false, enabled: false, intervalDays: 3 },
    notifications: { turnComplete: true },
    appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
    keyboardShortcuts: defaultKeyboardShortcuts(),
    write: defaultWriteSettings(),
    claw: defaultClawSettings(),
    schedule: defaultScheduleSettings(),
    workflow: defaultWorkflowSettings(),
    design: defaultDesignSettings(),
    terminal: defaultTerminalSettings(),
    remote: defaultRemoteAccessSettings(),
    guiUpdate: { channel: 'stable' },
    codePromptPrefix: '',
    chatWelcomeMessage: '',
    codeAgentPresets: [],
    disabledSkillIds: []
  }
}

describe('write agent presets', () => {
  it('defaults to no agents (opt-in, ships no preset templates)', () => {
    expect(defaultWriteSettings().agentPresets).toEqual([])
  })

  it('drops pristine built-in templates left over from older builds', () => {
    expect(
      normalizeWriteAgentPresets([
        { id: 'coordinator', name: '', emoji: '🧭', persona: '' },
        { id: 'editor', name: '', emoji: '✒️', persona: '' }
      ])
    ).toEqual([])
  })

  it('keeps customized built-ins and user-defined agents', () => {
    expect(
      normalizeWriteAgentPresets([
        { id: 'coordinator', name: '我的统筹', emoji: '🧭', persona: '' },
        { id: 'custom-1', name: '', emoji: '🤖', persona: '专属人设' }
      ])
    ).toEqual([
      { id: 'coordinator', name: '我的统筹', emoji: '🧭', persona: '' },
      { id: 'custom-1', name: '', emoji: '🤖', persona: '专属人设' }
    ])
  })
})

describe('Fast Context settings', () => {
  it('defaults Fast Context to enabled with follow-main model and no fast', () => {
    const fastContext = defaultKunRuntimeSettings().fastContext
    expect(fastContext).toEqual({
      enabled: true,
      model: '',
      providerId: '',
      fast: false
    })
  })

  it('defaults kundive on for old settings and preserves only the independent model pin across toggles', () => {
    const app = settings()
    const empty = { enabled: true, providerId: '', accountId: '', model: '' }
    expect(app.agents.kun.lab.kundive).toEqual(empty)
    Reflect.deleteProperty(app.agents.kun.lab, 'kundive')
    const old = normalizeAppSettings(app).agents.kun
    expect(old.lab.kundive).toEqual(empty)
    const pin = { providerId: 'Example', accountId: 'account', model: 'Org/RAW' }
    const configured = mergeKunRuntimeSettings(old, { lab: { kundive: pin, projectBoard: { enabled: true } } })
    const disabled = mergeKunRuntimeSettings(configured, { lab: { kundive: { enabled: false } } })
    const restored = normalizeAppSettings({ ...app, agents: { kun: disabled } }).agents.kun
    expect(restored.lab.kundive).toEqual({ ...pin, enabled: false })
    expect(restored.lab.projectBoard.enabled).toBe(true)
    expect(restored.model).toBe(old.model)
    expect(mergeKunRuntimeSettings(restored, { lab: { kundive: { providerId: 'next' } } }).lab.kundive)
      .toEqual({ ...empty, enabled: false, providerId: 'next' })
    expect(mergeKunRuntimeSettings(restored, { lab: { kundive: { accountId: 'other' } } }).lab.kundive.model).toBe('')
  })

  it('ignores the retired lab.pptAgent switch while preserving image defaults', () => {
    const lab = defaultKunRuntimeSettings().lab
    expect(lab.pptAgent).toEqual({ enabled: true, imageAssets: true })

    const next = mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
      lab: {
        pptAgent: {
          enabled: false
        }
      }
    })
    expect(next.lab.pptAgent).toEqual({ enabled: true, imageAssets: true })
  })

  it('drops the retired Gen UI and MCP Apps Lab switches during normalization', () => {
    const defaults = defaultKunRuntimeSettings()
    const legacy = {
      agents: {
        kun: {
          ...defaults,
          lab: {
            ...defaults.lab,
            genUi: { enabled: false },
            mcpApps: { enabled: false }
          }
        }
      }
    } as unknown as Parameters<typeof normalizeAppSettings>[0]

    const normalized = normalizeAppSettings(legacy)
    expect(normalized.agents.kun.lab).not.toHaveProperty('genUi')
    expect(normalized.agents.kun.lab).not.toHaveProperty('mcpApps')
  })

  it('defaults and merges GUI-only Automatic plan-build settings independently', () => {
    const defaults = defaultKunRuntimeSettings().lab.autoPlanBuild
    expect(defaults).toEqual({
      enabled: false,
      confirmation: 'always',
      defaultBuildMode: 'direct',
      useWorktreeByDefault: true,
      scheduledDefaults: {
        providerId: '',
        model: '',
        reasoningEffort: 'auto',
        timeZone: ''
      }
    })

    const configured = mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
      lab: {
        autoPlanBuild: {
          enabled: true,
          confirmation: 'defaults',
          defaultBuildMode: 'scheduled',
          useWorktreeByDefault: false,
          scheduledDefaults: {
            providerId: 'codex',
            model: 'gpt-5.4',
            reasoningEffort: 'high',
            timeZone: 'Asia/Shanghai'
          }
        }
      }
    })
    expect(configured.lab.autoPlanBuild).toEqual({
      enabled: true,
      confirmation: 'defaults',
      defaultBuildMode: 'scheduled',
      useWorktreeByDefault: false,
      scheduledDefaults: {
        providerId: 'codex',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        timeZone: 'Asia/Shanghai'
      }
    })
    expect(configured.planExecution.useWorktreeByDefault).toBe(true)

    const partial = mergeKunRuntimeSettings(configured, {
      lab: { autoPlanBuild: { scheduledDefaults: { reasoningEffort: 'low' } } }
    })
    expect(partial.lab.autoPlanBuild.scheduledDefaults).toEqual({
      providerId: 'codex',
      model: 'gpt-5.4',
      reasoningEffort: 'low',
      timeZone: 'Asia/Shanghai'
    })

    const invalid = mergeKunRuntimeSettings({
      ...defaultKunRuntimeSettings(),
      lab: {
        ...defaultKunRuntimeSettings().lab,
        autoPlanBuild: {
          ...defaults,
          confirmation: 'never' as never,
          defaultBuildMode: 'graph' as never,
          scheduledDefaults: {
            ...defaults.scheduledDefaults,
            reasoningEffort: 'ultra' as never
          }
        }
      }
    }, undefined)
    expect(invalid.lab.autoPlanBuild).toMatchObject({
      confirmation: 'always',
      defaultBuildMode: 'direct',
      scheduledDefaults: { reasoningEffort: 'auto' }
    })
  })

  it('merges top-level Fast Context patches field by field', () => {
    const current = defaultKunRuntimeSettings()
    const next = mergeKunRuntimeSettings(current, {
      fastContext: {
        enabled: false
      }
    })
    expect(next.fastContext).toEqual({
      enabled: false,
      model: '',
      providerId: '',
      fast: false
    })

    const configured = mergeKunRuntimeSettings(current, {
      fastContext: {
        model: 'gpt-5.4',
        providerId: 'codex-2',
        reasoningEffort: 'medium',
        fast: true
      }
    })
    expect(configured.fastContext).toEqual({
      enabled: true,
      model: 'gpt-5.4',
      providerId: 'codex-2',
      reasoningEffort: 'medium',
      fast: true
    })
  })

  it('migrates a historical Lab fastContext patch to the top level', () => {
    const next = mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
      lab: {
        fastContext: {
          model: 'gpt-5.4',
          providerId: 'codex-2'
        }
      } as never
    })
    expect(next.fastContext.model).toBe('gpt-5.4')
    expect(next.fastContext.providerId).toBe('codex-2')
  })

  it('drops a half-configured model override (follow-main fallback)', () => {
    const next = mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
      fastContext: {
        model: 'gpt-5.4',
        providerId: ''
      }
    })
    expect(next.fastContext.model).toBe('')
    expect(next.fastContext.providerId).toBe('')
  })

  it('ignores an invalid reasoning effort value', () => {
    const next = mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
      fastContext: {
        model: 'gpt-5.4',
        providerId: 'codex-2',
        reasoningEffort: 'bogus' as never
      }
    })
    expect(next.fastContext.reasoningEffort).toBeUndefined()
  })

  it('clears invalid Fast Context Codex Fast settings during normalization', () => {
    const codex = modelProviderPresetProfile(getModelProviderPreset('codex')!)
    codex.id = 'codex-2'
    const priorityModel = codex.models[0]!
    codex.modelProfiles[priorityModel] = {
      ...codex.modelProfiles[priorityModel],
      serviceTiers: ['priority']
    }

    const normalizeFastContext = (providerId: string, model: string) => normalizeAppSettings({
      ...settings(),
      provider: { ...settings().provider, providers: [codex] },
      agents: {
        kun: mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
          fastContext: { providerId, model, fast: true }
        })
      }
    }).agents.kun.fastContext.fast

    expect(normalizeFastContext('deepseek', 'deepseek-v4-flash')).toBe(false)
    expect(normalizeFastContext('codex-2', priorityModel)).toBe(true)
    expect(normalizeFastContext('', '')).toBe(false)
  })

  it('normalizes Fast Context through the full settings envelope', () => {
    const runtime = mergeKunRuntimeSettings(defaultKunRuntimeSettings(), {
      fastContext: {
        model: 'deepseek-v4-flash',
        providerId: 'deepseek',
        fast: true
      }
    })
    const normalized = normalizeAppSettings({
      ...settings(),
      agents: { kun: runtime }
    }).agents.kun.fastContext
    expect(normalized).toEqual({
      enabled: true,
      model: 'deepseek-v4-flash',
      providerId: 'deepseek',
      fast: false
    })
  })
})

it('defaults read-only Code Mode on and preserves explicit opt-out across Lab updates', () => {
  const initial = defaultKunRuntimeSettings()
  expect(initial.lab.codeMode?.enabled).toBe(true)
  delete initial.lab.codeMode
  expect(mergeKunRuntimeSettings(initial, { lab: {} }).lab.codeMode?.enabled).toBe(true)
  const off = mergeKunRuntimeSettings(initial, { lab: { codeMode: { enabled: false } } })
  expect(mergeKunRuntimeSettings(off, { lab: { projectBoard: { enabled: true } } }).lab.codeMode?.enabled).toBe(false)
  const enabled = mergeKunRuntimeSettings(off, { lab: { codeMode: { enabled: true } } })
  const saved = mergeKunRuntimeSettings(enabled, { lab: { projectBoard: { enabled: true } } })
  expect(saved.lab.codeMode?.enabled).toBe(true)
  expect(mergeKunRuntimeSettings(saved, { lab: { codeMode: { enabled: false } } }).lab.codeMode?.enabled).toBe(false)
})
