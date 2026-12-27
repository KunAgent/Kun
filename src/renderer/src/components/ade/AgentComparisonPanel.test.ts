// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow, AdeHarnessReadiness } from '@shared/ade-harnesses'
import { defaultKunHarnessSettings } from '@shared/app-settings-kun-harness'
import { LEGACY_DERIVATION_BASE } from '@shared/harness-capabilities'
import { harnessProfileKey } from '@shared/harness-enablement'
import { compareAgent, matchAgents } from './agent-comparison'
import { AgentComparisonPanel } from './AgentComparisonPanel'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh' } }) }))
vi.mock('../../store/chat-store', () => ({ useChatStore: (select: (s: unknown) => unknown) =>
  select({ activeThreadId: 't', threads: [{ id: 't', workspace: '/repo' }] }) }))
vi.mock('../../store/harness-update-runner', () => ({ useAgentUpdateRunner: (select: (s: unknown) => unknown) => select({ items: {} }) }))

const now = Date.parse('2026-01-01T00:00:00Z')
const iso = (offset = 0) => new Date(now + offset).toISOString()
function fixture(id = 'opencode', transport: 'acp' | 'agent-sdk' = 'acp') {
  const profile = { harnessId: id, credentialMode: 'native-login' as const }
  const settings = { ...defaultKunHarnessSettings(), enabledProfiles: [profile] }
  const readiness: AdeHarnessReadiness = { profileKey: harnessProfileKey(profile), usable: true,
    authentication: 'verified', checkedAt: iso(), additionalDirectories: true,
    checks: (['installation', 'configuration', 'credentials', 'protocol'] as const).map(id => ({ id, ok: true })),
    diagnostics: [{ id: 'version', value: '1.2.0', status: 'ok' }] }
  const definition = { id, displayName: id, transport, credentialModes: [profile.credentialMode], permissionModes: [],
    modelSource: 'probe' as const, staticModels: [], builtin: true,
    capabilities: { ...LEGACY_DERIVATION_BASE, statuses: { ...LEGACY_DERIVATION_BASE.statuses,
      imageInput: { supported: true }, nativeResume: { supported: true }, planMode: { supported: true } } } }
  const row: AdeHarnessRow = { definition, enabled: true, enabledProfiles: [profile], workspaceSupport: { additionalRoots: true },
    status: { harnessId: id, installed: 'yes', ready: 'yes', login: 'signed-in', checkedAt: iso(), version: '1.2.0', versionSupported: true },
    readyProfiles: [{ ...profile, readiness, expiresAt: iso(86400000), verifiedUntil: iso(1000),
      negotiated: { protocolVersion: 1, imageInput: true, nativeResume: false } }] }
  return { row, settings, proof: row.readyProfiles![0], readiness, compare: () => compareAgent(row, settings, { now }) }
}
const request = { task: 'screenshot' as const, extra: [], verifiedOnly: false, roots: 1 }
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('Agent Center task matching', () => {
  it('uses the actual handshake for ACP; requires every requested capability and directory', () => {
    const { compare, proof, readiness } = fixture()
    const agent = compare()
    expect(agent.state).toBe('ready')
    expect(agent.support('nativeResume')).toBe('unsupported')
    expect(agent.support('imageInput')).toBe('verified')
    expect(matchAgents([agent], { ...request, extra: ['nativeResume'] }).eligible).toHaveLength(0)
    expect(matchAgents([agent], { ...request, roots: 0 }).eligible).toHaveLength(0)
    expect(matchAgents([agent], { ...request, roots: 2, verifiedOnly: true }).eligible).toHaveLength(1)
    readiness.additionalDirectories = false
    expect(matchAgents([compare()], { ...request, roots: 2 }).matches[0].unmet).toEqual(['additionalRoots'])
    proof.negotiated = undefined
    expect(matchAgents([compare()], request).eligible).toHaveLength(0)
  })
  it('ranks verified evidence above declarations and never recommends a disabled or unverified identity', () => {
    const sdk = fixture('claude-code', 'agent-sdk'), acp = fixture()
    sdk.proof.negotiated = undefined
    const agents = [sdk.compare(), acp.compare()]
    expect(matchAgents(agents, request).eligible.map(m => m.agent)).toEqual([agents[1], agents[0]])
    expect(matchAgents(agents, { ...request, verifiedOnly: true }).eligible.map(m => m.agent)).toEqual([agents[1]])
    sdk.readiness.authentication = 'unverified'
    expect(sdk.compare().state).toBe('unverified')
    acp.settings.enabledProfiles = []
    expect(acp.compare().state).toBe('disabled')
    expect(matchAgents([acp.compare(), sdk.compare()], request).eligible).toHaveLength(0)
  })
  it('does not reuse a different profile, stale display evidence, a newer failed test or a changed version', () => {
    const { row, proof, settings, readiness, compare } = fixture()
    expect(compareAgent(row, settings, { now, last: { at: now + 1, profileKey: readiness.profileKey,
      error: 'failed', errorDetail: '' } }).state).toBe('failed')
    expect(compareAgent(row, settings, { now, busy: true }).state).toBe('checking')
    expect(compareAgent(row, settings, { now, changed: true }).state).toBe('recheck')
    row.status.version = '1.3.0'
    expect(compare().state).toBe('changed')
    row.status.versionSupported = false
    expect(compare().state).toBe('unsupported')
    row.status.versionSupported = true
    row.status.version = '1.2.0'
    const key = readiness.profileKey
    readiness.profileKey = 'other'
    expect(compare().state).toBe('recheck')
    readiness.profileKey = key
    proof.verifiedUntil = undefined
    expect(compare().state).toBe('recheck')
    expect(compare().support('imageInput')).not.toBe('verified')
  })
  it('expires the on-screen recommendation, and opens the correct version tab only on user action', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers({ now })
    const { row, settings } = fixture()
    const inspect = vi.fn()
    const container = document.createElement('div'), root = createRoot(container)
    try {
      await act(async () => root.render(createElement(AgentComparisonPanel, { rows: [row], settings, inspect, refreshing: false })))
      const select = container.querySelector('select')!
      await act(async () => { select.value = 'screenshot'; select.dispatchEvent(new Event('change', { bubbles: true })) })
      const result = () => container.querySelector('[role=status]')?.textContent
      expect(result()).toContain('推荐: opencode')
      await act(async () => { vi.advanceTimersByTime(1001) })
      expect(result()).toContain('没有符合全部条件')
      expect(inspect).not.toHaveBeenCalled()
      await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '1.2.0')!.click())
      expect(inspect).toHaveBeenCalledWith('opencode', 'version')
    } finally { await act(async () => root.unmount()) }
  })
})
