import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import { describe, expect, it } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import {
  adeHarnessModelGroups,
  credentialGroupFromKey,
  credentialGroupKey,
  defaultCredentialModeForRow,
  effectiveHarnessId,
  harnessSlashCommandText,
  harnessSwitchNeedsConfirmation
} from './ade-composer-harness'
import { resolveComposerReasoningSelection } from '../components/chat/floating-composer-model-picker-logic'

const labels = {
  nativeLogin: 'Native sign-in',
  provider: 'Provider',
  kunGateway: 'Kun gateway'
}

it('preserves native and gateway image capabilities without inventing unknown capabilities', () => {
  const groups = adeHarnessModelGroups({ row: harnessRow(), labels, hasConfiguredProvider: true,
    models: ['vision', 'text', 'unknown'], modelInfo: [{ id: 'vision', inputModalities: ['text', 'image'] },
      { id: 'text', inputModalities: ['text'] }, { id: 'unknown' }],
    providerGroups: [{ providerId: 'source', label: 'Source', models: ['vision'],
      modelInfo: [{ id: 'vision', inputModalities: ['text', 'image'] }] }] })
  expect(groups[0].modelProfiles?.vision.inputModalities).toContain('image')
  expect(groups[0].modelProfiles?.text.inputModalities).toEqual(['text'])
  expect(groups[0].modelProfiles?.unknown).toBeUndefined()
  expect(groups[1].modelProfiles?.vision.inputModalities).toContain('image')
})

function harnessRow(overrides?: {
  id?: string
  credentialModes?: Array<'native-login' | 'provider' | 'kun-gateway'>
}): AdeHarnessRow {
  return withHarnessReadiness({
    definition: {
      id: overrides?.id ?? 'claude-code',
      displayName: 'Claude Code',
      transport: 'agent-sdk',
      credentialModes: overrides?.credentialModes ?? ['native-login', 'kun-gateway'],
      permissionModes: [],
      modelSource: 'static',
      staticModels: ['claude-opus-4'],
      builtin: false
    },
    status: {
      harnessId: overrides?.id ?? 'claude-code',
      installed: 'yes',
      login: 'signed-in',
      checkedAt: '2026-01-01T00:00:00Z'
    }
  })
}

describe('credential group key codec', () => {
  it('round-trips credential modes through sentinel group keys', () => {
    expect(credentialGroupFromKey(credentialGroupKey('native-login')))
      .toEqual({ mode: 'native-login', providerId: undefined })
    expect(credentialGroupFromKey(credentialGroupKey('kun-gateway')))
      .toEqual({ mode: 'kun-gateway', providerId: undefined })
    expect(credentialGroupFromKey(credentialGroupKey('provider')))
      .toEqual({ mode: 'provider', providerId: undefined })
  })

  it('carries the provider id in per-provider group keys', () => {
    expect(credentialGroupFromKey('ade-cred:kun-gateway:deepseek'))
      .toEqual({ mode: 'kun-gateway', providerId: 'deepseek' })
    expect(credentialGroupFromKey('ade-cred:provider:stepfun'))
      .toEqual({ mode: 'provider', providerId: 'stepfun' })
    expect(credentialGroupFromKey('ade-cred:kun-gateway:')).toBeNull()
  })

  it('returns null for ordinary provider ids and empty input', () => {
    expect(credentialGroupFromKey('deepseek')).toBeNull()
    expect(credentialGroupFromKey('')).toBeNull()
    expect(credentialGroupFromKey(undefined)).toBeNull()
    expect(credentialGroupFromKey('ade-cred:bogus')).toBeNull()
  })
})

describe('effectiveHarnessId', () => {
  it('mirrors legacy provider-kind inference without overriding explicit Kun', () => {
    expect(effectiveHarnessId('', undefined, 'agent-sdk')).toBe('claude-code')
    expect(effectiveHarnessId('', undefined, 'cursor-sdk')).toBe('cursor')
    expect(effectiveHarnessId('', undefined, 'gemini-cli-api')).toBe('kun')
    expect(effectiveHarnessId('kun', 'claude-code', 'agent-sdk')).toBe('kun')
  })
  it('prefers the composer selection, then the thread binding, then kun', () => {
    expect(effectiveHarnessId('cursor', 'claude-code')).toBe('cursor')
    expect(effectiveHarnessId('', 'claude-code')).toBe('claude-code')
    expect(effectiveHarnessId('  ', '  ')).toBe('kun')
    expect(effectiveHarnessId('', undefined)).toBe('kun')
  })
})

describe('adeHarnessModelGroups', () => {
  it('lists the system login separately from each saved Claude Code account and hides removed accounts', () => {
    const base = harnessRow({ credentialModes: ['native-login'] })
    const row = withHarnessReadiness(base, [{ harnessId: 'claude-code', credentialMode: 'native-login' },
      { harnessId: 'claude-code', credentialMode: 'native-login', providerId: 'claude-subscription' },
      { harnessId: 'claude-code', credentialMode: 'native-login', providerId: 'removed-provider' }])
    const groups = adeHarnessModelGroups({ row, models: ['opus'], hasConfiguredProvider: false,
      claudeAccounts: [{ id: 'claude-subscription', name: 'Work account', models: ['sonnet'], credentialStatus: 'ready',
        modelInfo: [{ id: 'sonnet', reasoningEfforts: ['xhigh', 'ultracode'] }] }],
      labels: { ...labels, agentAccount: (agent) => `${agent} account` } })
    expect(groups.map(({ providerId, label, agentIconId, presetSource }) => ({ providerId, label, agentIconId, presetSource }))).toEqual([
      { providerId: 'ade-cred:native-login', label: 'Claude Code account', agentIconId: 'claude-code', presetSource: undefined },
      { providerId: 'ade-cred:native-login:claude-subscription', label: 'Work account', agentIconId: 'claude-code', presetSource: undefined }
    ])
    expect(groups.map((group) => group.modelIds)).toEqual([['opus'], ['sonnet']])
    expect(groups[1]?.modelInfo?.sonnet?.reasoningEfforts).toEqual(['xhigh', 'ultracode'])
    expect(groups[0]?.modelInfo?.sonnet).toBeUndefined()
    // Callers without the hooks keep the plain label.
    expect(adeHarnessModelGroups({ row, models: ['opus'], hasConfiguredProvider: false, labels })[0]?.label).toBe('Native sign-in')
  })

  const exposable = [
    { providerId: 'deepseek', label: 'DeepSeek', models: ['deepseek-chat', 'deepseek-reasoner'] },
    { providerId: 'stepfun', label: 'StepFun', models: ['step-3'] }
  ]

  it('lists harness models under native login and provider models under gateway groups', () => {
    const groups = adeHarnessModelGroups({
      row: harnessRow(),
      models: ['opus', 'sonnet'],
      providerGroups: exposable,
      labels,
      hasConfiguredProvider: true
    })
    expect(groups.map((group) => group.providerId)).toEqual([
      credentialGroupKey('native-login'),
      `${credentialGroupKey('kun-gateway')}:deepseek`,
      `${credentialGroupKey('kun-gateway')}:stepfun`
    ])
    expect(groups[0]?.modelIds).toEqual(['opus', 'sonnet'])
    expect(groups[1]?.label).toBe('Kun gateway · DeepSeek')
    expect(groups[1]?.modelIds).toEqual(['deepseek-chat', 'deepseek-reasoner'])
  })

  it('drops provider-backed groups when no provider is configured', () => {
    const groups = adeHarnessModelGroups({
      row: harnessRow({ credentialModes: ['native-login', 'provider'] }),
      models: ['opus'],
      providerGroups: exposable,
      labels,
      hasConfiguredProvider: false
    })
    expect(groups.map((group) => group.providerId)).toEqual([credentialGroupKey('native-login')])
  })

  it('emits no provider groups until the exposable catalog arrives', () => {
    const groups = adeHarnessModelGroups({
      row: harnessRow(),
      models: ['opus'],
      providerGroups: [],
      labels,
      hasConfiguredProvider: true
    })
    expect(groups.map((group) => group.providerId)).toEqual([credentialGroupKey('native-login')])
  })

  it('keeps a Cursor account catalog addressable by name and thinking level', () => {
    const row = harnessRow({ id: 'cursor', credentialModes: ['provider'] })
    row.definition.displayName = 'Cursor'
    row.definition.transport = 'cursor-sdk'
    const groups = adeHarnessModelGroups({
      row, models: [], labels, hasConfiguredProvider: true,
      providerGroups: [{ providerId: 'cursor-account', label: 'Cursor subscription', models: ['grok-4.6', 'composer-2.5'],
        modelInfo: [
          { id: 'grok-4.6', displayName: 'Grok 4.6', reasoningEfforts: ['high', 'max'], defaultReasoningEffort: 'high', inputModalities: ['text', 'image'] },
          { id: 'composer-2.5', displayName: 'Composer 2.5', reasoningEfforts: [] }
        ] }]
    })
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({
      nativeHarnessId: 'cursor',
      label: 'Cursor subscription',
      modelIds: ['grok-4.6', 'composer-2.5'],
      modelInfo: { 'grok-4.6': { displayName: 'Grok 4.6', reasoningEfforts: ['high', 'max'] } }
    })
    expect(groups[0]?.modelProfiles?.['grok-4.6']?.inputModalities).toContain('image')
  })

  it('returns no groups for an unknown harness row', () => {
    expect(adeHarnessModelGroups({
      row: undefined,
      models: ['opus'],
      providerGroups: exposable,
      labels,
      hasConfiguredProvider: true
    })).toEqual([])
  })
})

describe('defaultCredentialModeForRow', () => {
  it('uses the first declared credential mode', () => {
    expect(defaultCredentialModeForRow(harnessRow())).toBe('native-login')
    expect(defaultCredentialModeForRow(undefined)).toBe('')
  })
})

describe('harnessSwitchNeedsConfirmation', () => {
  it('only prompts when switching to a different harness mid-conversation', () => {
    expect(harnessSwitchNeedsConfirmation({
      threadHasUserMessages: true,
      currentHarnessId: 'kun',
      nextHarnessId: 'claude-code'
    })).toBe(true)
    expect(harnessSwitchNeedsConfirmation({
      threadHasUserMessages: false,
      currentHarnessId: 'kun',
      nextHarnessId: 'claude-code'
    })).toBe(false)
    expect(harnessSwitchNeedsConfirmation({
      threadHasUserMessages: true,
      currentHarnessId: 'claude-code',
      nextHarnessId: 'claude-code'
    })).toBe(false)
  })

  it('treats empty as kun on both sides', () => {
    expect(harnessSwitchNeedsConfirmation({
      threadHasUserMessages: true,
      currentHarnessId: '',
      nextHarnessId: 'kun'
    })).toBe(false)
  })
})

describe('harnessSlashCommandText', () => {
  it('normalizes command names to leading-slash text', () => {
    expect(harnessSlashCommandText({ name: 'review' })).toBe('/review')
    expect(harnessSlashCommandText({ name: '/compact' })).toBe('/compact')
    expect(harnessSlashCommandText({ name: '  login  ' })).toBe('/login')
  })
})

describe('Antigravity composer reasoning selection', () => {
  it('resolves reported levels for explicit and default Antigravity models while hiding all orchestrator variants', () => {
    const row = harnessRow({ id: 'antigravity', credentialModes: ['native-login'] })
    row.definition.displayName = 'Antigravity'
    row.definition.transport = 'acp'
    const groups = adeHarnessModelGroups({
      row,
      models: ['gemini-4-carbon', 'gemini-pro-orchestrator-neon'],
      modelInfo: [
        { id: 'gemini-4-carbon', isDefault: true, reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'high' },
        { id: 'gemini-pro-orchestrator-neon', reasoningEfforts: [] }
      ],
      labels,
      hasConfiguredProvider: false
    })
    expect(resolveComposerReasoningSelection({ groups, model: 'gemini-4-carbon', providerId: groups[0]!.providerId }).options.map((o) => o.id))
      .toEqual(['auto', 'low', 'medium', 'high'])
    expect(resolveComposerReasoningSelection({ groups, model: 'default', providerId: null }).options.map((o) => o.id))
      .toEqual(['auto', 'low', 'medium', 'high'])
    expect(resolveComposerReasoningSelection({ groups, model: 'gemini-pro-orchestrator-neon', providerId: groups[0]!.providerId }))
      .toEqual({ options: [], current: 'auto', availability: 'unsupported' })
  })
})
