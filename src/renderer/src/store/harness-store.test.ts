import { withHarnessReadiness } from '@shared/test-support/harness-readiness'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { watchLocalAgentCatalog, rescanLocalAgents } from './local-agent-discovery'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import {
  hydrateHarnessSessionState,
  warmHarnessReadiness,
  loadHarnesses,
  loadHarnessModels,
  receiveHarnessSessionState,
  loadHarnessProviderGroups,
  resetHarnessPolling,
  applyHarnessEnablementSettings,
  harnessIdsWithChangedLaunchSettings,
  HARNESS_CATALOG_TTL_MS,
  HARNESS_DETECTING_POLL_MS,
  nextReadinessPoll,
  READINESS_REFRESH_AHEAD_MS,
  useHarnessStore
} from './harness-store'

const provider = vi.hoisted(() => ({
  listHarnesses: vi.fn(),
  probeHarness: vi.fn(),
  listHarnessModels: vi.fn()
}))

vi.mock('../agent/registry', () => ({
  getProvider: () => provider
}))

function row(
  id: string,
  status: Partial<AdeHarnessRow['status']> = {}
): AdeHarnessRow {
  return withHarnessReadiness({
    definition: {
      id,
      displayName: id,
      transport: 'acp',
      credentialModes: ['native-login'],
      permissionModes: [],
      modelSource: 'static',
      staticModels: [],
      builtin: false
    },
    status: {
      harnessId: id,
      installed: 'yes',
      login: 'signed-in',
      checkedAt: '2026-01-01T00:00:00.000Z',
      ...status
    }
  })
}

const detectingRow = (): AdeHarnessRow =>
  row('fake-cli', { installed: 'unknown', login: 'unknown', detecting: true })

function resetStore(): void {
  useHarnessStore.setState({
    rows: [],
    rowsLoadedAt: undefined,
    rowsLoading: false,
    rowsError: undefined,
    models: {},
    providerGroups: {},
    sessions: {}
  })
}

describe('harness-store loadHarnesses polling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    provider.listHarnesses.mockReset()
    provider.listHarnessModels.mockReset()
    resetStore()
    resetHarnessPolling()
  })

  afterEach(() => {
    resetHarnessPolling()
    vi.useRealTimers()
  })

  it('only warms a uniquely authorized current desktop profile and never posts prompt data', async () => {
    const request = vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({ ok: true, status: 202, body: '{}' })
    vi.stubGlobal('window', { kunGui: { runtimeRequest: request } })
    try {
      const selected = row('codex')
      const profile = { credentialMode: 'native-login', harnessId: 'codex' } as const
      useHarnessStore.setState({ rows: [selected] })
      warmHarnessReadiness('not-listed', profile)
      warmHarnessReadiness('codex', { ...profile, providerId: 'another' })
      useHarnessStore.setState({ rows: [{ ...selected, enabledProfiles: [profile, { ...profile, providerId: 'another' }] }] })
      warmHarnessReadiness('codex', profile)
      useHarnessStore.setState({ rows: [{ ...selected, enabled: false }] })
      warmHarnessReadiness('codex', profile)
      expect(request).not.toHaveBeenCalled()
      useHarnessStore.setState({ rows: [{ ...selected, enabled: true, enabledProfiles: [profile] }] })
      warmHarnessReadiness('codex', profile)
      warmHarnessReadiness('codex', profile)
      await Promise.resolve()
      expect(request).toHaveBeenCalledExactlyOnceWith('/v1/harnesses/codex/warm', 'POST', '{}')
    } finally { request.mockRestore(); vi.unstubAllGlobals() }
  })

  it('keeps a restored picker entry visible and reads the new verification after an in-flight list and a slow warm', async () => {
    const request = vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockResolvedValue({ ok: true, status: 202, body: '{"checking":true}' })
    vi.stubGlobal('window', { kunGui: { runtimeRequest: request } })
    try {
      const cached = row('opencode')
      const live = row('opencode')
      const verifiedUntil = new Date(Date.now() + 60_000).toISOString()
      live.readyProfiles![0].verifiedUntil = verifiedUntil
      let resolveList!: (rows: AdeHarnessRow[]) => void
      provider.listHarnesses.mockImplementationOnce(() => new Promise(resolve => { resolveList = resolve }))
        .mockResolvedValueOnce([{ ...cached, readinessRefreshing: true }])
        .mockResolvedValueOnce([live])
      useHarnessStore.setState({ rows: [cached] })
      const firstList = loadHarnesses(false)
      warmHarnessReadiness('opencode', cached.enabledProfiles![0])
      await vi.advanceTimersByTimeAsync(0)
      resolveList([cached]); await firstList
      await vi.advanceTimersByTimeAsync(0)
      expect(useHarnessStore.getState().rows[0].readyProfiles).toHaveLength(1)
      expect(useHarnessStore.getState().rows[0].status.detecting).toBeFalsy()
      expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(HARNESS_DETECTING_POLL_MS * 3)
      expect(useHarnessStore.getState().rows[0].readyProfiles?.[0].verifiedUntil).toBe(verifiedUntil)
      expect(provider.listHarnesses).toHaveBeenCalledTimes(3)
      for (const [options] of provider.listHarnesses.mock.calls) expect(options.cachedOnly).toBe(true)
      expect(request).toHaveBeenCalledExactlyOnceWith('/v1/harnesses/opencode/warm', 'POST', '{}')
    } finally { request.mockRestore(); vi.unstubAllGlobals() }
  })

  it('only scans a visible desktop at startup and on stale attention, and removes listeners', async () => {
    const win = Object.assign(new EventTarget(), { kunGui: { runtimeRequest: vi.fn(), isRemoteWeb: true } })
    const doc = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    provider.listHarnesses.mockResolvedValue([])
    try {
      expect(watchLocalAgentCatalog()).toBeUndefined()
      expect(provider.listHarnesses).not.toHaveBeenCalled()
      win.kunGui.isRemoteWeb = false
      const stop = watchLocalAgentCatalog()!
      expect(provider.listHarnesses).toHaveBeenCalledWith(expect.objectContaining({ cachedOnly: true }))
      win.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
      win.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(HARNESS_CATALOG_TTL_MS)
      doc.hidden = true
      win.dispatchEvent(new Event('focus'))
      expect(provider.listHarnesses).toHaveBeenCalledTimes(1)
      doc.hidden = false
      doc.dispatchEvent(new Event('visibilitychange'))
      win.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(HARNESS_CATALOG_TTL_MS)
      stop()
      win.dispatchEvent(new Event('focus'))
      doc.dispatchEvent(new Event('visibilitychange'))
      expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllGlobals() }
  })

  it('a manual rescan probes a cached miss, not hidden, custom or already usable Agents', async () => {
    const missing = row('codex', { installed: 'no' })
    missing.definition.builtin = true
    const hidden = row('antigravity', { installed: 'no' })
    hidden.definition.builtin = true
    const ready = row('claude-code')
    ready.definition.builtin = true
    provider.listHarnesses.mockResolvedValue([row('codex')])
    await rescanLocalAgents([missing, hidden, ready, row('custom', { installed: 'no' })], ['antigravity'])
    expect(provider.probeHarness).toHaveBeenCalledExactlyOnceWith('codex')
    expect(useHarnessStore.getState().rows[0]?.status.installed).toBe('yes')
  })

  it('passes waitMs through to the provider list request', async () => {
    provider.listHarnesses.mockResolvedValue([row('kun')])
    await loadHarnesses(true, { waitMs: 3_000 })
    expect(provider.listHarnesses).toHaveBeenCalledWith({ waitMs: 3_000, includeDisabled: true })
  })

  it('reuses a fresh catalog across repeated opens and keeps rows during one background refresh', async () => {
    const cached = row('devin')
    provider.listHarnesses.mockResolvedValue([cached])
    await loadHarnesses()
    for (let open = 0; open < 5; open++) await loadHarnesses()
    expect(provider.listHarnesses).toHaveBeenCalledTimes(1)
    // Age only the catalog; readiness-expiry timers have their own coverage below.
    vi.setSystemTime(Date.now() + HARNESS_CATALOG_TTL_MS + 1)
    let finish!: (rows: AdeHarnessRow[]) => void
    provider.listHarnesses.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const refresh = loadHarnesses()
    expect(useHarnessStore.getState()).toMatchObject({ rows: [cached], rowsLoading: true })
    await loadHarnesses()
    expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
    finish([row('devin', { version: 'new' })])
    await refresh
    expect(useHarnessStore.getState().rows[0]?.status.version).toBe('new')
    await loadHarnesses()
    expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
  })

  it('explicit refresh bypasses the cache and revoked profiles cannot be restored by an older request', async () => {
    const cached = row('devin')
    provider.listHarnesses.mockResolvedValue([cached])
    await loadHarnesses()
    let finish!: (rows: AdeHarnessRow[]) => void
    provider.listHarnesses.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const refresh = loadHarnesses(true)
    applyHarnessEnablementSettings({ disabledIds: ['devin'], enabledProfiles: [], defaults: {}, providers: {},
      defaultHarnessId: 'kun', agentOrder: [] }, true)
    expect(useHarnessStore.getState().rowsLoadedAt).toBeUndefined()
    expect(useHarnessStore.getState().rows[0]?.readyProfiles).toEqual([])
    finish([cached])
    await refresh
    expect(useHarnessStore.getState().rows[0]?.enabled).toBe(false)
    provider.listHarnesses.mockResolvedValue([])
    await loadHarnesses()
    expect(provider.listHarnesses).toHaveBeenCalledTimes(3)
  })

  it('editing one Agent drops only that Agent\'s readiness proof', () => {
    const before = { disabledIds: [], defaults: {}, providers: {}, defaultHarnessId: 'kun', agentOrder: [],
      enabledProfiles: [{ harnessId: 'claude-code', credentialMode: 'native-login' as const }, { harnessId: 'devin', credentialMode: 'native-login' as const }] }
    const after = { ...before, defaults: { 'claude-code': { model: 'opus' } }, providers: { codex: { command: '/opt/codex' } } }
    expect(harnessIdsWithChangedLaunchSettings(before, after).sort()).toEqual(['claude-code', 'codex'])
    expect(harnessIdsWithChangedLaunchSettings(before, { ...before })).toEqual([])
    useHarnessStore.setState({ rows: [row('claude-code'), row('devin')] })
    applyHarnessEnablementSettings(after, harnessIdsWithChangedLaunchSettings(before, after))
    const [claude, devin] = useHarnessStore.getState().rows
    expect(claude?.readyProfiles).toEqual([])
    expect(devin?.readyProfiles).toHaveLength(1)
  })

  it('retains cached rows after a refresh error while retrying in the background', async () => {
    const cached = row('devin')
    provider.listHarnesses.mockResolvedValueOnce([cached]).mockRejectedValueOnce(new Error('offline'))
    await loadHarnesses()
    // Age only the catalog; readiness-expiry timers have their own coverage below.
    vi.setSystemTime(Date.now() + HARNESS_CATALOG_TTL_MS + 1)
    await loadHarnesses()
    expect(useHarnessStore.getState()).toMatchObject({ rows: [cached], rowsLoading: false, rowsError: 'offline' })
  })

  it('polls while a row is still detecting and stops once it settles', async () => {
    provider.listHarnesses
      .mockResolvedValueOnce([detectingRow()])
      .mockResolvedValueOnce([row('fake-cli')])
    await loadHarnesses(true)
    expect(provider.listHarnesses).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(HARNESS_DETECTING_POLL_MS)
    expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
    expect(useHarnessStore.getState().rows[0]?.status.installed).toBe('yes')

    // Settled — no further polls.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
  })

  it('keeps polling on provisional unknown verdicts without the flag', async () => {
    provider.listHarnesses
      .mockResolvedValueOnce([row('fake-cli', { installed: 'unknown', login: 'unknown' })])
      .mockResolvedValueOnce([row('fake-cli')])
    await loadHarnesses(true)
    await vi.advanceTimersByTimeAsync(HARNESS_DETECTING_POLL_MS)
    expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
    expect(useHarnessStore.getState().rows[0]?.status.installed).toBe('yes')
  })

  it('retries a failed list with backoff and records the error', async () => {
    provider.listHarnesses
      .mockRejectedValueOnce(new Error('runtime offline'))
      .mockResolvedValueOnce([row('fake-cli')])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().rowsError).toBe('runtime offline')

    await vi.advanceTimersByTimeAsync(1_000)
    expect(provider.listHarnesses).toHaveBeenCalledTimes(2)
    expect(useHarnessStore.getState().rowsError).toBeUndefined()
    expect(useHarnessStore.getState().rows[0]?.status.installed).toBe('yes')
  })

  it('stops polling once the detecting budget is spent', async () => {
    provider.listHarnesses.mockResolvedValue([detectingRow()])
    await loadHarnesses(true)
    await vi.advanceTimersByTimeAsync(40_000)
    const callsAfterBudget = provider.listHarnesses.mock.calls.length
    expect(callsAfterBudget).toBeGreaterThan(1)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(provider.listHarnesses).toHaveBeenCalledTimes(callsAfterBudget)
  })
})

describe('harness model cache identity', () => {
  it('loads selected native details while preserving only previously learned reasoning facts', async () => {
    useHarnessStore.setState({ models: { devin: { loading: false, models: ['first', 'second'],
      loadedAt: Date.now(), modelInfo: [{ id: 'first', displayName: 'Old label', isDefault: true,
        reasoningEfforts: ['medium', 'high'] }] } } })
    provider.listHarnessModels.mockResolvedValue({ models: ['first', 'second'], modelInfo: [
      { id: 'first', displayName: 'New label' }, { id: 'second', isDefault: true, reasoningEfforts: ['low'] }
    ] })
    await loadHarnessModels('devin', false, 'second')
    expect(provider.listHarnessModels).toHaveBeenCalledWith('devin', undefined, 'second')
    const cache = useHarnessStore.getState().models.devin
    expect(cache.modelInfo?.[0]).toEqual({ id: 'first', displayName: 'New label',
      reasoningEfforts: ['medium', 'high'], defaultReasoningEffort: undefined })
    expect(cache.detailsModel).toBe('second')
  })

  beforeEach(() => {
    resetStore()
    resetHarnessPolling()
    provider.listHarnesses.mockReset()
    provider.listHarnessModels.mockReset()
  })

  it('invalidates model and gateway groups when the same harness changes transport', async () => {
    const old = row('codex')
    useHarnessStore.setState({ rows: [old] })
    provider.listHarnessModels.mockImplementation(async (_id: string, mode?: string) =>
      mode === 'kun-gateway' ? { groups: [{ providerId: 'old', label: 'Old', models: ['old'] }] } : { models: ['old'] })
    await loadHarnessModels('codex')
    await loadHarnessProviderGroups('codex')
    expect(useHarnessStore.getState().models.codex?.models).toEqual(['old'])
    const native = { ...old, definition: { ...old.definition, transport: 'codex-app-server' as const } }
    provider.listHarnesses.mockResolvedValue([native])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().models.codex).toBeUndefined()
    expect(useHarnessStore.getState().providerGroups.codex).toBeUndefined()
    provider.listHarnessModels.mockResolvedValue({ models: ['new'] })
    await loadHarnessModels('codex')
    expect(useHarnessStore.getState().models.codex?.models).toEqual(['new'])
  })

  it('does not let an old in-flight model response replace the new transport catalog', async () => {
    const old = row('codex')
    useHarnessStore.setState({ rows: [old] })
    let resolveOld!: (value: { models: string[] }) => void
    provider.listHarnessModels.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce({ models: ['native-model'] })
    const pending = loadHarnessModels('codex')
    const native = { ...old, definition: { ...old.definition, transport: 'codex-app-server' as const } }
    provider.listHarnesses.mockResolvedValue([native])
    await loadHarnesses(true)
    await loadHarnessModels('codex')
    resolveOld({ models: ['stale-acp-model'] })
    await pending
    expect(useHarnessStore.getState().models.codex?.models).toEqual(['native-model'])
  })

  it('reloads models after the native network policy changes without exposing the proxy URL', async () => {
    const old = row('codex', { networkSource: 'system', networkFingerprint: 'opaque-old' })
    useHarnessStore.setState({ rows: [old], models: { codex: { models: ['cached'], loading: false } } })
    provider.listHarnesses.mockResolvedValue([row('codex', { networkSource: 'system', networkFingerprint: 'opaque-new' })])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().models.codex).toBeUndefined()
    provider.listHarnessModels.mockResolvedValue({ models: ['refreshed'] })
    await loadHarnessModels('codex')
    expect(useHarnessStore.getState().models.codex?.models).toEqual(['refreshed'])
  })

  it('invalidates cached empty models when native sign-in changes', async () => {
    const old = row('claude-code', { login: 'signed-out' })
    useHarnessStore.setState({ rows: [old], models: { 'claude-code': { models: [], loading: false } } })
    provider.listHarnesses.mockResolvedValue([row('claude-code', { login: 'signed-in' })])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().models['claude-code']).toBeUndefined()
  })

  it('preserves a model cache through a volatile checkedAt refresh', async () => {
    const old = row('codex')
    useHarnessStore.setState({ rows: [old], models: { codex: { models: ['cached'], loading: false } } })
    provider.listHarnesses.mockResolvedValue([{ ...old, status: { ...old.status, checkedAt: '2026-02-01T00:00:00.000Z' } }])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().models.codex?.models).toEqual(['cached'])
  })

  it('does not abort an in-flight model load when initial or detecting rows settle', async () => {
    let resolveModels!: (value: { models: string[]; catalogStatus: { source: 'native'; fetchedAt: string; version: string } }) => void
    provider.listHarnessModels.mockImplementationOnce(() => new Promise((resolve) => { resolveModels = resolve }))
    const pendingModels = loadHarnessModels('antigravity')
    provider.listHarnesses.mockResolvedValueOnce([row('antigravity', { installed: 'unknown', login: 'unknown', detecting: true })])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().models.antigravity?.loading).toBe(true)

    provider.listHarnesses.mockResolvedValueOnce([row('antigravity', { version: '1.5.9', resolvedCommand: '/local/bin/agy' })])
    await loadHarnesses(true)
    resolveModels({ models: ['gemini-4-carbon', 'claude-opus-5-5'], catalogStatus: { source: 'native', fetchedAt: 'x', version: '1.5.9' } })
    await pendingModels
    expect(useHarnessStore.getState().models.antigravity?.models).toEqual(['gemini-4-carbon', 'claude-opus-5-5'])
    expect(provider.listHarnessModels).toHaveBeenCalledTimes(1)
  })
})

describe('harnessRowUnavailableCode', () => {
  it('prefers the wire reasonCode and honors the detecting sentinel', async () => {
    const { harnessRowUnavailableCode } = await import('./harness-store')
    expect(harnessRowUnavailableCode(detectingRow())).toBe('detecting')
    expect(harnessRowUnavailableCode(row('devin', { detecting: true }))).toBeNull()
    expect(
      harnessRowUnavailableCode(row('a', { installed: 'no', reasonCode: 'adapter_missing' }))
    ).toBe('adapter_missing')
  })

  it('derives codes from fields for statuses predating reasonCode', async () => {
    const { harnessRowUnavailableCode } = await import('./harness-store')
    expect(harnessRowUnavailableCode(row('a', { installed: 'no' }))).toBe('not_installed')
    expect(
      harnessRowUnavailableCode(row('a', { versionSupported: false }))
    ).toBe('version_too_low')
    expect(
      harnessRowUnavailableCode(row('a', { ready: 'no', login: 'signed-out' }))
    ).toBe('handshake_failed')
    // Inconclusive protocol checks fail closed for new routes.
    expect(harnessRowUnavailableCode(row('a', { ready: 'unknown' }))).toBe('readiness_required')
    expect(harnessRowUnavailableCode(row('a', { login: 'signed-out' }))).toBe('signed_out')
    expect(harnessRowUnavailableCode(row('a', { ready: 'yes' }))).toBeNull()
  })
})

describe('harnessRowRunsTurns', () => {
  it('keeps structured CLI selections and the Muse terminal path through settings normalization', async () => {
    const { normalizeKunHarnessSettings } = await import('@shared/app-settings-kun-harness')
    const { harnessDisplayNames } = await import('../lib/harness-display-name')
    const { harnessRowAvailable, harnessRowRunsTurns } = await import('./harness-store')
    const ids = ['gemini-cli', 'qwen-code', 'kiro', 'muse', 'kilo-code', 'auggie']
    const settings = normalizeKunHarnessSettings({ agentOrder: ids, binaryPaths: { muse: '/tools/muse' } })
    expect(settings.agentOrder).toEqual(ids)
    expect(settings.providers.muse?.command).toBe('/tools/muse')
    expect(harnessDisplayNames(ids, [])).toBe('Gemini CLI, Qwen Code, Kiro CLI, Muse Code, Kilo Code, Auggie')
    for (const id of ids) {
      const agent = row(id)
      if (id === 'muse') agent.definition.terminal = { argv: [] }
      expect(harnessRowRunsTurns(agent)).toBe(true)
      expect(harnessRowAvailable({ ...agent, readyProfiles: [] })).toBe(false)
      expect(harnessRowAvailable(agent)).toBe(true)
    }
  })

  it('excludes terminal-only rows from turn pickers', async () => {
    const { harnessRowRunsTurns } = await import('./harness-store')
    const terminalRow = row('zed-shell')
    terminalRow.definition.transport = 'terminal'
    expect(harnessRowRunsTurns(terminalRow)).toBe(false)
    expect(harnessRowRunsTurns(row('mine'))).toBe(true)
    const kunRow = row('kun')
    kunRow.definition.transport = 'native-loop'
    expect(harnessRowRunsTurns(kunRow)).toBe(true)
  })
})

describe('session-backed ACP model catalog', () => {
  beforeEach(() => { resetStore(); provider.listHarnessModels.mockReset() })

  it('refreshes the fallback after a real session publishes its catalog', async () => {
    useHarnessStore.setState({ rows: [row('devin')] })
    provider.listHarnessModels.mockResolvedValueOnce({ harnessId: 'devin', models: ['default'],
      catalogStatus: { source: 'fallback', fetchedAt: 'x' } })
      .mockResolvedValueOnce({ harnessId: 'devin', models: ['native-model'],
        catalogStatus: { source: 'cache', fetchedAt: 'y' } })
    await loadHarnessModels('devin')
    expect(useHarnessStore.getState().models.devin?.models).toEqual(['default'])
    receiveHarnessSessionState({ threadId: 'thread', harnessId: 'devin' })
    await vi.waitFor(() => expect(useHarnessStore.getState().models.devin?.models).toEqual(['native-model']))
    expect(provider.listHarnessModels).toHaveBeenCalledTimes(2)
  })

  it('refreshes after an in-flight fallback resolves when the session arrives first', async () => {
    useHarnessStore.setState({ rows: [row('devin')] })
    let finish!: (value: unknown) => void
    provider.listHarnessModels.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce({ harnessId: 'devin', models: ['native-model'], catalogStatus: { source: 'cache', fetchedAt: 'y' } })
    const pending = loadHarnessModels('devin')
    receiveHarnessSessionState({ threadId: 'thread', harnessId: 'devin' })
    finish({ harnessId: 'devin', models: ['default'], catalogStatus: { source: 'fallback', fetchedAt: 'x' } })
    await pending
    await vi.waitFor(() => expect(useHarnessStore.getState().models.devin?.models).toEqual(['native-model']))
    expect(provider.listHarnessModels).toHaveBeenCalledTimes(2)
  })
})

describe('native catalog failures', () => {
  beforeEach(() => { resetStore(); provider.listHarnessModels.mockReset() })

  it('records a failed live lookup as an error and keeps models already shown', async () => {
    provider.listHarnessModels.mockResolvedValueOnce({ harnessId: 'devin', models: ['swe-2'], catalogStatus: { source: 'native', fetchedAt: 'x' } })
    await loadHarnessModels('devin')
    provider.listHarnessModels.mockResolvedValueOnce({ harnessId: 'devin', models: [],
      catalogStatus: { source: 'fallback', fetchedAt: 'y', error: { code: 'agent_error', message: 'team settings timed out' } } })
    await loadHarnessModels('devin', true)
    expect(useHarnessStore.getState().models.devin).toMatchObject({
      models: ['swe-2'], error: 'team settings timed out', errorCode: 'agent_error', failures: 1, loading: false
    })
  })

  it('counts consecutive empty failures so the composer can back off', async () => {
    const failed = { harnessId: 'devin', models: [], catalogStatus: { source: 'fallback', fetchedAt: 'y', error: { code: 'timeout' } } }
    provider.listHarnessModels.mockResolvedValue(failed)
    await loadHarnessModels('devin')
    await loadHarnessModels('devin')
    expect(useHarnessStore.getState().models.devin).toMatchObject({ models: [], errorCode: 'timeout', failures: 2 })
    provider.listHarnessModels.mockResolvedValue({ harnessId: 'devin', models: ['ok'], catalogStatus: { source: 'native', fetchedAt: 'z' } })
    await loadHarnessModels('devin')
    expect(useHarnessStore.getState().models.devin?.error).toBeUndefined()
    expect(useHarnessStore.getState().models.devin?.failures).toBeUndefined()
  })
})

describe('cold-start catalog seed', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    resetStore(); provider.listHarnessModels.mockReset(); store.clear()
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) } })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('shows the last live catalog while a cold-start lookup fails, then stays honest about the failure', async () => {
    provider.listHarnessModels.mockResolvedValueOnce({ harnessId: 'devin', models: ['swe-2'], catalogStatus: { source: 'native', fetchedAt: 'x', version: '3000.11.3' } })
    await loadHarnessModels('devin')
    resetStore()
    provider.listHarnessModels.mockResolvedValueOnce({ harnessId: 'devin', models: [],
      catalogStatus: { source: 'fallback', fetchedAt: 'y', error: { code: 'timeout' } } })
    await loadHarnessModels('devin')
    expect(useHarnessStore.getState().models.devin).toMatchObject({ models: ['swe-2'], errorCode: 'timeout' })
  })

  it('hydrates enabled native Agent models on catalog load and persists per-model reasoning details', async () => {
    provider.listHarnessModels
      .mockResolvedValueOnce({
        harnessId: 'antigravity',
        models: ['gemini-4-carbon', 'claude-opus-5-5'],
        modelInfo: [{ id: 'gemini-4-carbon', isDefault: true, reasoningEfforts: ['low', 'high'] }, { id: 'claude-opus-5-5' }],
        catalogStatus: { source: 'native', fetchedAt: 'x', version: '1.5.9' }
      })
      .mockResolvedValueOnce({
        harnessId: 'antigravity',
        models: ['gemini-4-carbon', 'claude-opus-5-5'],
        modelInfo: [{ id: 'gemini-4-carbon' }, { id: 'claude-opus-5-5', reasoningEfforts: ['low', 'medium', 'high'] }],
        catalogStatus: { source: 'native', fetchedAt: 'y', version: '1.5.9' }
      })
    await loadHarnessModels('antigravity')
    await loadHarnessModels('antigravity', false, 'claude-opus-5-5')
    resetStore()

    provider.listHarnesses.mockResolvedValueOnce([row('antigravity', { version: '1.5.9' })])
    await loadHarnesses(true)
    expect(useHarnessStore.getState().models.antigravity).toMatchObject({
      models: ['gemini-4-carbon', 'claude-opus-5-5'],
      loading: false,
      modelInfo: [
        { id: 'gemini-4-carbon', reasoningEfforts: ['low', 'high'] },
        { id: 'claude-opus-5-5', reasoningEfforts: ['low', 'medium', 'high'] }
      ]
    })
  })
})

describe('readiness refresh-ahead polling', () => {
  it('polls inside the runtime refresh window, then at expiry once it has passed', () => {
    const now = 1_000_000
    expect(nextReadinessPoll([now + 300_000], now)).toBe(now + 300_000 - READINESS_REFRESH_AHEAD_MS)
    expect(nextReadinessPoll([now + 30_000], now)).toBe(now + 30_001)
  })
})

describe('receiveHarnessSessionState isolation', () => {
  beforeEach(() => { resetStore() })

  it('retains commands and mode for the same harness and clears them on harness switch', () => {
    receiveHarnessSessionState({
      threadId: 'thr_1',
      harnessId: 'devin',
      commands: [{ name: 'compact', description: 'Force conversation compaction' }],
      currentModeId: 'bypass'
    })
    receiveHarnessSessionState({ threadId: 'thr_1', harnessId: 'devin' })
    expect(useHarnessStore.getState().sessions.thr_1?.commands).toEqual([
      { name: 'compact', description: 'Force conversation compaction' }
    ])
    expect(useHarnessStore.getState().sessions.thr_1?.currentModeId).toBe('bypass')

    receiveHarnessSessionState({ threadId: 'thr_1', harnessId: 'opencode' })
    expect(useHarnessStore.getState().sessions.thr_1?.harnessId).toBe('opencode')
    expect(useHarnessStore.getState().sessions.thr_1?.commands).toBeUndefined()
    expect(useHarnessStore.getState().sessions.thr_1?.currentModeId).toBeUndefined()
  })

  it('hydrates persisted harness session state without clobbering newer live fields or switched harness', () => {
    hydrateHarnessSessionState({
      threadId: 'thr_2',
      harnessId: 'opencode',
      commands: [{ name: 'compact', description: 'Compact session' }],
      currentModeId: 'build'
    })
    expect(useHarnessStore.getState().sessions.thr_2?.commands).toEqual([
      { name: 'compact', description: 'Compact session' }
    ])
    receiveHarnessSessionState({ threadId: 'thr_2', harnessId: 'opencode', currentModeId: 'plan' })
    hydrateHarnessSessionState({
      threadId: 'thr_2',
      harnessId: 'opencode',
      commands: [{ name: 'stale' }],
      currentModeId: 'build'
    })
    expect(useHarnessStore.getState().sessions.thr_2?.commands).toEqual([
      { name: 'compact', description: 'Compact session' }
    ])
    expect(useHarnessStore.getState().sessions.thr_2?.currentModeId).toBe('plan')

    // Never overwrite a newer live switch to another harness.
    receiveHarnessSessionState({ threadId: 'thr_2', harnessId: 'cursor' })
    hydrateHarnessSessionState({ threadId: 'thr_2', harnessId: 'opencode', commands: [{ name: 'compact' }] })
    expect(useHarnessStore.getState().sessions.thr_2?.harnessId).toBe('cursor')
    expect(useHarnessStore.getState().sessions.thr_2?.commands).toBeUndefined()
  })
})
