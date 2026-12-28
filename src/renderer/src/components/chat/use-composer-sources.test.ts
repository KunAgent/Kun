// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import { aliasCredentialGroupKey } from '../../lib/ade-composer-harness'
import { selectComposerSource, sourceForGroup, useComposerSources } from './use-composer-sources'
import { sourceChange, sourceMatches } from './composer-source-picker-logic'

import '../../i18n'
const api = { providerId: 'work', accountId: 'acct', label: 'Work', modelIds: ['shared', 'custom'] }
const plan = { ...api, providerId: 'plan', label: 'Personal', presetSource: 'codex', accountId: 'p' }
const providers = [api, plan]
const profile = sourceForGroup(plan, 'kun', 'Kun', providers, '', true)
const key = sourceForGroup(api, 'kun', 'Kun', providers, '', true)
const native = sourceForGroup({ ...api, providerId: 'ade-cred:native-login' }, 'codex', 'Codex', providers, '/repo', true)

describe('composer source routes', () => {
  it('uses only the explicit group, even when two accounts share a model', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const root = createRoot(document.createElement('div'))
    const selectSourceModel = vi.fn(() => true)
    const context = { kunProviderGroups: [...providers, { ...api, providerId: 'sdk', kind: 'agent-sdk' }],
      composerProviderId: 'plan', composerModel: 'shared', canChangeModel: true,
      adeComposer: { enabled: true, rows: [], harnessId: 'kun', workspaceRoots: [], selectSourceModel } }
    let value!: ReturnType<typeof useComposerSources>
    function Probe() { value = useComposerSources({ context, open: true }); return null }
    try {
      await act(async () => root.render(createElement(Probe)))
      expect(value.sources).toEqual([key, profile])
      expect(value.currentId).toBe(profile.id)
      const previousSource = value.sources[0]
      context.kunProviderGroups = [...context.kunProviderGroups]
      await act(async () => root.render(createElement(Probe)))
      expect(value.sources[0]).not.toBe(previousSource)
      expect(value.select(previousSource, 'shared')).toBe(true)
      expect(selectSourceModel).toHaveBeenCalledWith('kun', 'shared', 'work')
      context.composerModel = 'custom-model-not-in-catalog'
      await act(async () => root.render(createElement(Probe)))
      expect(value.currentId).toBe('')
      context.composerModel = 'shared'
      context.composerProviderId = 'missing'
      await act(async () => root.render(createElement(Probe)))
      expect(value.currentId).toBe('')
    } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
  })

  it('never maps a credential sentinel, native account or pool to an HTTP balance', () => {
    expect(key.quota).toEqual({ kind: 'provider', providerId: 'work', accountId: 'acct' })
    expect(profile.billing).toBe('subscription')
    expect(native.quota).toEqual({ kind: 'subscription', request: { harnessId: 'codex', credentialMode: 'native-login', providerId: 'default', workspaceRoot: '/repo' } })
    const alias = aliasCredentialGroupKey({ main: { routeId: 'route', allowedConnectionIds: ['work'] } })
    const source = (providerId: string, agent = 'codex') => sourceForGroup({ ...api, providerId }, agent, agent, providers, '', false)
    expect(source(alias).quota.kind).toBe('pool')
    expect(source('route-gateway:local', 'kun').quota.kind).toBe('pool')
    expect(source('ade-cred:kun-gateway:work').quota).toEqual(key.quota)
    expect(source('ade-cred:native-login:work', 'claude-code').quota).toMatchObject({ request: { providerId: 'work' } })
    expect(source('ade-cred:native-login', 'custom').quota.kind).toBe('unknown')
  })

  it('distinguishes Token Plans from API keys without changing their quota endpoint', () => {
    const plan = sourceForGroup({ ...api, providerId: 'team-plan', presetSource: 'minimax', presetMode: 'token-plan' }, 'kun', 'Kun', [], '', false)
    const standard = sourceForGroup({ ...api, presetSource: 'minimax', presetMode: 'api' }, 'kun', 'Kun', [], '', false)
    expect(plan.billing).toBe('subscription')
    expect(plan.quota).toEqual({ kind: 'provider', providerId: 'team-plan', accountId: 'acct' })
    expect(standard.billing).toBe('api')
    expect(sourceChange(plan, 'shared', standard)).toMatchObject({ paid: true, confirm: true })
  })

  it('checks the exact ready profile before switching agents and never updates a side thread', () => {
    const row = withHarnessReadiness({ definition: { id: 'codex', credentialModes: ['native-login'] }, status: { installed: 'yes' } } as AdeHarnessRow)
    const selectSourceModel = vi.fn(() => true)
    const context = { side: false, canChangeModel: true, adeComposer: { harnessId: 'kun', rows: [row], enabled: true, selectSourceModel } }
    expect(selectComposerSource(context, native, 'shared')).toBe(true)
    expect(selectSourceModel).toHaveBeenCalledWith('codex', 'shared', native.groupId)
    expect(selectComposerSource({ ...context, side: true }, native, 'shared')).toBe(false)
    expect(selectComposerSource(context, native, 'missing')).toBe(false)
    row.readyProfiles = []
    expect(selectComposerSource(context, native, 'shared')).toBe(false)
    expect(selectSourceModel).toHaveBeenCalledTimes(1)
  })

  it('reviews identity and billing changes but permits a model change on the same account', () => {
    expect(sourceChange(profile, 'shared', key)).toMatchObject({ paid: true, confirm: true })
    expect(sourceChange(profile, 'shared', native)).toMatchObject({ agent: true, confirm: true })
    const named = (accountId: string) => sourceForGroup({ ...api, providerId: 'ade-cred:native-login:slot', accountId },
      'claude-code', 'Claude Code', [], '/repo', true)
    expect(sourceChange(named('work'), 'shared', named('personal'))).toMatchObject({ agent: false, paid: false, confirm: true, isolated: true })
    expect(sourceChange(named('work'), 'shared', named('work'), 'custom')).toMatchObject({ confirm: false, isolated: false })
    expect(sourceChange(key, 'shared', { ...key, id: 'second' }).confirm).toBe(true)
    const [hit] = sourceMatches([profile, key], 'work CUSTOM')
    expect(sourceChange(key, 'shared', hit.source, hit.match)).toMatchObject({ next: 'custom', confirm: true })
    expect(sourceForGroup({ ...api, modelIds: [] }, 'kun', 'Kun', [], '', true).disabledReason).toBeTruthy()
  })
})
