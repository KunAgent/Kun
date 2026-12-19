import { useEffect, useState } from 'react'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import type { ModelProviderModelGroup as Group } from '@shared/kun-gui-api'
import { memoryNativeAdapter, MemoryExtractionTargetSchema, type MemoryExtractionTarget as Target } from '../../../../../kun/src/contracts/agent-memory-extraction'
import { credentialGroupFromKey, harnessModelGroupKey, offersSystemLoginModels } from '../../lib/ade-composer-harness'
import { loadClaudeAccountModelDetails, loadHarnesses, loadHarnessModels, loadHarnessProviderGroups, useHarnessStore } from '../../store/harness-store'
import { useComposerAgentCatalogPreview } from '../chat/use-composer-agent-catalog-preview'
import { roomsRequest } from '../rooms/rooms-client'

type Providers = Awaited<ReturnType<typeof import('../../../../../kun/src/memory/memory-extraction-model').memoryProviderModels>>
type Catalog = { groups: Group[]; loading: boolean }

export function memoryProviderGroups(options: Providers): Group[] {
  const groups = new Map<string, Group>()
  for (const { providerId, accountId, model, reasoning, serviceTiers, providerLabel, presetSource } of options) {
    const key = JSON.stringify([providerId, accountId])
    const group: Group = groups.get(key) ?? { providerId: key, accountId, label: providerLabel,
      presetSource: presetSource ?? providerId, modelIds: [], modelProfiles: {} }
    group.modelIds.push(model)
    group.modelProfiles = { ...group.modelProfiles, [model]: {
      inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'],
      supportsToolCalling: false, reasoning, serviceTiers } }
    groups.set(key, group)
  }
  return [...groups.values()]
}

// Preserve the full composer rail, but don't launch a model probe for unusable transports.
export function memoryPreviewRow(row: AdeHarnessRow): AdeHarnessRow {
  const native = memoryNativeAdapter(row.definition)
  const readyProfiles = row.readyProfiles?.filter(p => !p.gatewayBinding && p.readiness?.usable !== false &&
    (p.credentialMode === 'provider' || (p.credentialMode === 'native-login' && native &&
      (native !== 'responses' || !p.providerId || p.providerId === 'default'))))
  const credentialModes = row.definition.credentialModes.filter(mode => readyProfiles?.some(p => p.credentialMode === mode))
  return { ...row, readyProfiles, definition: { ...row.definition, credentialModes } }
}

export function memoryAgentGroups(row: AdeHarnessRow, groups: Group[], providers: Group[]): Group[] {
  const adapter = memoryNativeAdapter(row.definition)
  const profiles = readyHarnessProfiles(memoryPreviewRow(row))
  return groups.flatMap<Group>(group => {
    const auth = credentialGroupFromKey(group.providerId)
    if (!auth || !profiles.some(p => harnessModelGroupKey(p.credentialMode, p.providerId) === group.providerId)) return []
    if (auth.mode === 'provider' && auth.providerId) {
      // Never infer an account from a model name or substitute a gateway/native login.
      const matches = providers.filter(p => p.providerId === JSON.stringify([auth.providerId, p.accountId]))
      if (matches.length !== 1) return []
      const direct = matches[0]
      const modelIds = group.modelIds.filter(model => direct.modelIds.includes(model))
      return modelIds.length ? [{ ...direct, label: group.label, modelIds }] : []
    }
    if (auth.mode !== 'native-login' || !adapter || (adapter === 'responses' && auth.providerId)) return []
    const modelIds = group.modelIds.filter(model => group.modelInfo?.[model] &&
      (adapter === 'responses' ? /^(?:gpt-|o\d)/ : /^claude-(?!default$)/).test(model))
    return modelIds.length ? [{ ...group, modelIds }] : []
  })
}

export function useMemoryCatalogs() {
  const [providers, setProviders] = useState<Catalog>({ groups: [], loading: true })
  const [refresh, setRefresh] = useState(0)
  const rows = useHarnessStore(s => s.rows)
  const loading = useHarnessStore(s => s.rowsLoading)
  const accounts = useHarnessStore(s => s.claudeAccounts)
  useEffect(() => {
    for (const row of rows) {
      if (memoryNativeAdapter(row.definition) !== 'claude-sdk') continue
      for (const { providerId, credentialMode } of readyHarnessProfiles(row)) {
        if (credentialMode !== 'native-login' || !providerId || providerId === 'default') continue
        const account = accounts?.find(a => a.id === providerId)
        if (account?.credentialStatus === 'ready' && !account.modelInfo) void loadClaudeAccountModelDetails(providerId).catch(() => undefined)
      }
    }
  }, [rows, accounts])
  useEffect(() => {
    const controller = new AbortController()
    void loadHarnesses(refresh > 0).then(() => {
      if (!refresh || controller.signal.aborted) return
      for (const row of useHarnessStore.getState().rows) {
        if (row.definition.id === 'kun') continue
        if (offersSystemLoginModels(row) && memoryNativeAdapter(row.definition)) void loadHarnessModels(row.definition.id, true)
        for (const p of readyHarnessProfiles(row)) {
          if (p.credentialMode === 'provider') { void loadHarnessProviderGroups(row.definition.id, true); break }
        }
        if (memoryNativeAdapter(row.definition) !== 'claude-sdk') continue
        for (const { providerId, credentialMode } of readyHarnessProfiles(row)) {
          if (credentialMode === 'native-login' && providerId && providerId !== 'default') void loadClaudeAccountModelDetails(providerId, true).catch(() => undefined)
        }
      }
    })
    void roomsRequest<Providers>('/v1/agents/memory-extraction-models', 'GET', undefined, controller.signal)
      .then(list => { if (!controller.signal.aborted) setProviders({ groups: memoryProviderGroups(list), loading: false }) })
      .catch(() => { if (!controller.signal.aborted) setProviders({ groups: [], loading: false }) })
    return () => controller.abort()
  }, [refresh])
  return { rows, loading, providers, reload: () => setRefresh(n => n + 1) }
}

export function useMemoryCatalog(source: ReturnType<typeof useMemoryCatalogs>, engine: string) {
  const row = engine === 'kun' ? undefined : source.rows.find(r => r.definition.id === engine)
  const preview = useComposerAgentCatalogPreview(row && memoryPreviewRow(row), source.providers.groups)
  return engine === 'kun' ? source.providers : { loading: source.providers.loading || preview.loading,
    groups: row ? memoryAgentGroups(row, preview.groups, source.providers.groups) : [] }
}

export function targetGroup(target: Target) {
  return target.kind === 'provider' ? JSON.stringify([target.providerId, target.accountId]) : harnessModelGroupKey('native-login', target.accountId)
}
export function targetEngine(target?: Target) { return target?.kind === 'harness' ? target.harnessId : target?.sourceHarnessId ?? 'kun' }
export function sameMemoryRoute(a: Target, b?: Target) {
  return b && a.kind === b.kind && (a.kind === 'provider' || targetEngine(a) === targetEngine(b)) && a.model === b.model && targetGroup(a) === targetGroup(b)
}
export function pickMemoryTarget(groups: Group[], engine: string, model: string, groupId?: string): Target | undefined {
  const group = groups.find(g => g.providerId === groupId && g.modelIds.includes(model))
  if (!group) return
  const auth = credentialGroupFromKey(groupId)
  if (auth?.mode === 'native-login') return MemoryExtractionTargetSchema.safeParse({ kind: 'harness', harnessId: engine, accountId: auth.providerId, model }).data
  if (!group.accountId || !group.providerId.startsWith('[')) return
  const [providerId] = JSON.parse(group.providerId)
  return MemoryExtractionTargetSchema.safeParse({ kind: 'provider', providerId, accountId: group.accountId, model,
    ...(engine === 'kun' ? {} : { sourceHarnessId: engine }) }).data
}
