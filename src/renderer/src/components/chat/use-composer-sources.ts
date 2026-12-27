import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelProviderModelGroup as Group } from '@shared/kun-gui-api'
import { MODEL_PROVIDER_PRESETS } from '@shared/model-provider-preset-catalog'
import { harnessProfileReady, readyHarnessProfiles } from '@shared/harness-enablement'
import { adeHarnessModelGroups, credentialGroupFromKey, harnessModelGroupKey, offersSystemLoginModels } from '../../lib/ade-composer-harness'
import { isKunModelProviderGroup } from '../../lib/kun-model-provider-groups'
import { loadClaudeAccounts, loadHarnessModels, loadHarnessProviderGroups, useHarnessStore } from '../../store/harness-store'
import { COMPOSER_SUBSCRIPTION_HARNESS_IDS, composerSubscriptionSelection, singleReadyProviderAccountId } from './composer-subscription-selection'
import type { ComposerSource, SourceQuotaTarget } from './composer-source-types'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'
import type { useAdeComposerControls } from './use-ade-composer-controls'

type Controls = ReturnType<typeof useAdeComposerControls>
const EMPTY_GROUPS: readonly Group[] = []
const presets = new Map<string, typeof MODEL_PROVIDER_PRESETS[number]>(MODEL_PROVIDER_PRESETS.map((preset) => [preset.id, preset]))

export function sourceForGroup(group: Group, harnessId: string, agentLabel: string, providers: readonly Group[],
  workspaceRoot: string, zh: boolean): ComposerSource {
  const groupId = group.providerId
  const route = harnessId === 'kun' ? null : credentialGroupFromKey(groupId)
  const providerId = harnessId === 'kun' ? groupId : route?.providerId
  const native = route?.mode === 'native-login'
  const sdkAccount = (harnessId === 'claude-code' && native && providerId && providerId !== 'default') ||
    (harnessId === 'cursor' && route?.mode === 'provider')
  const provider = harnessId === 'kun' ? group : native || sdkAccount ? undefined : providers.find((item) => item.providerId === providerId)
  const presetId = group.presetSource ?? provider?.presetSource
  const preset = native ? undefined : presets.get(presetId ?? providerId ?? '')
  const subscription = native || harnessId === 'cursor' || (group.presetMode ?? provider?.presetMode) === 'token-plan' ||
    preset?.category === 'subscription' || provider?.kind === 'gemini-cli-api'
  const accountId = sdkAccount ? group.accountId : provider?.accountId
  let quota: SourceQuotaTarget
  if (route?.gatewayBinding || providerId === 'route-gateway:local') quota = { kind: 'pool' }
  else if (native || harnessId === 'cursor') {
    const request = composerSubscriptionSelection({ enabled: true, harnessId, credentialMode: route?.mode,
      providerId, model: group.modelIds[0] ?? '', modelGroups: sdkAccount ? [] : providers, workspaceRoot })
    quota = request ? { kind: 'subscription', request: accountId ? { ...request, accountId } : request } : { kind: 'unknown' }
  } else if (preset?.origin === 'local') quota = { kind: 'local' }
  else if (providerId) quota = { kind: 'provider', providerId, ...(accountId ? { accountId } : {}) }
  else quota = { kind: 'unknown' }
  return {
    id: JSON.stringify([harnessId, groupId, accountId]), harnessId, agentLabel, groupId, presetId,
    label: group.label || providerId || agentLabel, models: group.modelIds, quota,
    // A provider-bound harness gateway is restricted by its grant, not the
    // unscoped Kun account-group candidates. Keep its existing quota target.
    ...(harnessId === 'kun' && group.failoverQuotaModelIds?.length ? { failoverQuotaModelIds: group.failoverQuotaModelIds } : {}),
    billing: quota.kind === 'pool' || quota.kind === 'local' || preset?.category === 'free' ? 'other'
      : subscription ? 'subscription' : 'api',
    ...(!group.modelIds.length ? { disabledReason: zh ? '暂无可用模型' : 'No available models' } : {})
  }
}

export function canSelectComposerSource(context: FloatingComposerRenderContext, source: ComposerSource, model: string): boolean {
  const ade: Controls = context.adeComposer
  if (!context.canChangeModel || context.side || !ade.enabled || source.disabledReason || !source.models.includes(model)) return false
  if (source.harnessId !== 'kun') {
    if (ade.workspaceRoots?.length > 1 && !ade.supportsAdditionalRoots(source.harnessId)) return false
    const route = credentialGroupFromKey(source.groupId)
    const row = ade.rows.find((item) => item.definition.id === source.harnessId)
    if (!row || !route || !harnessProfileReady(row, { harnessId: source.harnessId, credentialMode: route.mode,
      providerId: route.providerId, gatewayBinding: route.gatewayBinding })) return false
  }
  return true
}

export function selectComposerSource(context: FloatingComposerRenderContext, source: ComposerSource, model: string): boolean {
  if (!canSelectComposerSource(context, source, model)) return false
  const ade: Controls = context.adeComposer
  if (!ade.selectSourceModel(source.harnessId, model, source.groupId)) return false
  if (ade.harnessId !== source.harnessId && !context.agentSwitcher) context.onTaskSurfaceChange?.('code')
  return true
}

export function useComposerSources({ context, open }: { context: FloatingComposerRenderContext; open: boolean }) {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language?.startsWith('zh') ?? false
  const ade: Controls = context.adeComposer
  const providers: readonly Group[] = context.kunProviderGroups ?? EMPTY_GROUPS
  const workspace: string = context.activeThread?.workspace || context.effectiveWorkspaceRoot || ''
  const models = useHarnessStore((state) => state.models)
  const groups = useHarnessStore((state) => state.providerGroups)
  const accounts = useHarnessStore((state) => state.claudeAccounts)
  const rows = ade.rows.filter((row) => row.definition.id !== 'kun' &&
    (ade.workspaceRoots.length <= 1 || ade.supportsAdditionalRoots(row.definition.id)))
  // The view context is rebuilt on each keystroke. Only changes in admitted
  // catalogs should schedule discovery (in particular after a failed load).
  // The detached bar needs the ready subscription catalogs even before opening
  // the picker. Leave all other Agents and gateway catalogs lazy.
  const discovery = JSON.stringify(!context.side && ade.enabled ? rows.filter((row) =>
    open || COMPOSER_SUBSCRIPTION_HARNESS_IDS.has(row.definition.id)).map((row) => {
    const profiles = readyHarnessProfiles(row)
    return { id: row.definition.id,
      native: offersSystemLoginModels(row) && profiles.some((p) => p.credentialMode === 'native-login'),
      providers: (open || row.definition.id === 'cursor') && profiles.some((p) => p.credentialMode !== 'native-login'),
      named: row.definition.id === 'claude-code' && profiles.some((p) => p.credentialMode === 'native-login' && p.providerId && p.providerId !== 'default') }
  }) : [])
  useEffect(() => {
    for (const item of JSON.parse(discovery)) {
      if (item.native) void loadHarnessModels(item.id)
      if (item.providers) void loadHarnessProviderGroups(item.id)
      if (item.named) void loadClaudeAccounts()
    }
  }, [discovery])
  const kunSources = useMemo(() => providers.filter(isKunModelProviderGroup)
    .map((group) => sourceForGroup(group, 'kun', 'Kun', providers, workspace, zh)), [providers, workspace, zh])
  const sources = [...kunSources]
  if (open && ade.workspaceRoots.length > 1) {
    for (const { definition: { id, displayName } } of ade.rows) {
      if (id === 'kun' || ade.supportsAdditionalRoots(id)) continue
      sources.push({ id: `unsupported:${id}`, agentLabel: displayName, harnessId: id, label: displayName, groupId: '',
        models: [], billing: 'other', quota: { kind: 'unknown' }, disabledReason: zh
          ? '当前 Agent 未声明多仓库支持，移除附加目录后可用' : 'Multi-root support not advertised. Remove the extra folders to use this Agent.' })
    }
  }
  let currentGroup: string | undefined = context.composerProviderId
  for (const row of rows) {
    const { id, displayName } = row.definition
    const catalog = groups[id]
    const native = models[id]
    if (id === 'cursor' && ade.harnessId === id && ade.credentialMode === 'provider' &&
      (!context.rawProviderId || context.rawProviderId === 'default')) {
      currentGroup = harnessModelGroupKey('provider', singleReadyProviderAccountId(row))
    }
    const entries = adeHarnessModelGroups({ row, claudeAccounts: accounts, models: native?.models ?? [],
      providerGroups: catalog?.groups, aliasGroups: catalog?.aliasGroups, hasConfiguredProvider: providers.length > 0,
      labels: { nativeLogin: t('adeCredential.nativeLogin'), provider: t('adeCredential.provider'), kunGateway: t('adeCredential.kunGateway'),
        agentAccount: (agent) => t('adeCredential.agentAccount', { agent }),
        providerName: (providerId) => providers.find((group) => group.providerId === providerId) } })
    for (const group of entries) sources.push(sourceForGroup(group, id, displayName, providers, workspace, zh))
    if (!entries.length && open) {
      const loading = native?.loading || catalog?.loading
      sources.push({ id: `unavailable:${id}`, agentLabel: displayName, harnessId: id, label: displayName, groupId: '',
        models: [], billing: 'other', quota: { kind: 'unknown' }, disabledReason: loading
          ? zh ? '正在加载模型…' : 'Loading models…' : zh ? '暂无可用模型' : 'No available models' })
    }
  }
  const currentMatches = sources.filter((source) => source.harnessId === ade.harnessId &&
    source.groupId && source.groupId === currentGroup && !source.disabledReason && source.models.includes(context.composerModel))
  return { sources, currentId: currentMatches.length === 1 ? currentMatches[0].id : '', select: (source: ComposerSource, model: string) => {
    const latest = sources.find((candidate) => candidate.id === source.id && candidate.presetId === source.presetId)
    return Boolean(latest && selectComposerSource(context, latest, model))
  } }
}
