import { useEffect, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyRound, Network, UserRound } from 'lucide-react'
import type { AdeHarnessCredentialMode, AdeHarnessRow } from '@shared/ade-harnesses'
import type { KunHarnessDefaultsEntryV1, KunHarnessEnabledProfileV1 } from '@shared/app-settings'
import { managedAccountForRoute, namedClaudeAccountId } from '../../../../../kun/src/contracts/harness-accounts'
import { loadHarnessModels, loadHarnessProviderGroups, useHarnessStore } from '../../store/harness-store'
import { useChatStore } from '../../store/chat-store'
import { SettingRow } from '../settings-controls'
import { AgentAliasSettings } from './AgentAliasSettings'
import { AgentSettingsModelPicker } from './AgentSettingsModelPicker'
import { AgentSettingsSelect } from './AgentSettingsSelect'
import { AgentSubscriptionAccounts, useAgentSubscriptionAccounts } from './AgentSubscriptionAccounts'

const MODE_ICON: Record<AdeHarnessCredentialMode, ReactElement> = {
  'native-login': <UserRound size={15} aria-hidden="true" />,
  'kun-gateway': <Network size={15} aria-hidden="true" />,
  provider: <KeyRound size={15} aria-hidden="true" />
}
const MODE_KEY: Record<AdeHarnessCredentialMode, string> = {
  'native-login': 'nativeLogin', 'kun-gateway': 'kunGateway', provider: 'provider'
}

/**
 * How an Agent reaches its models: connection mode cards, then the account,
 * provider or gateway route that mode needs, and the default model. The same
 * fields serve the first-time setup step and the Connection tab; the caller
 * decides whether an edit is saved at once or kept as a draft.
 */
export function AgentConnectionFields({ row, value, profile, modelsEnabled, onChange }: {
  row: AdeHarnessRow
  /** The effective defaults entry, including any unsaved edit. */
  value: KunHarnessDefaultsEntryV1
  profile: KunHarnessEnabledProfileV1
  /** Native model lists load only for an Agent that is turned on. */
  modelsEnabled: boolean
  onChange: (patch: Partial<KunHarnessDefaultsEntryV1>) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const id = row.definition.id
  const groups = useHarnessStore((state) => state.providerGroups[id])
  const models = useHarnessStore((state) => state.models[id])
  const native = profile.credentialMode === 'native-login'
  const accountScope = managedAccountForRoute(id, profile.credentialMode)
  const named = namedClaudeAccountId(id, profile.credentialMode, profile.providerId)
  const accounts = useAgentSubscriptionAccounts(accountScope)
  const account = accounts.snapshot?.accounts.find((entry) => entry.id === profile.providerId)
  const terminal = row.definition.transport === 'terminal'
  useEffect(() => {
    if (!native) void loadHarnessProviderGroups(id)
    // Opening the model picker is the explicit native catalog lookup.
  }, [id, native])
  const selectedGroup = groups?.groups.find((entry) => entry.providerId === profile.providerId)
  const selectedAlias = groups?.aliasGroups?.find((entry) => entry.routeId === profile.gatewayBinding?.main.routeId)
  const systemModels = native && !named
  const modelOptions = named ? account?.models ?? [] : systemModels ? models?.models ?? row.definition.staticModels
    : selectedAlias ? [selectedAlias.modelId] : selectedGroup?.models ?? account?.models ?? []
  const selectMode = (mode: AdeHarnessCredentialMode): void => {
    if (mode !== profile.credentialMode) onChange({ credentialMode: mode, providerId: undefined, gatewayBinding: undefined, model: undefined })
  }

  const modes = row.definition.credentialModes
  const modeText = (mode: AdeHarnessCredentialMode): string => t(id === 'cursor' && mode === 'provider'
    ? 'agentCenter.accounts.cursorMode' : `adeCredential.${MODE_KEY[mode]}`)
  const modeLabel = (mode: AdeHarnessCredentialMode): ReactElement => <>{MODE_ICON[mode]}{modeText(mode)}</>

  return <>
    <div className="px-3 py-3.5" data-agent-mode-block>
      {modes.length === 1 ? <div role="radiogroup" aria-label={t('agentEnablement.profile')} data-agent-profile-mode
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <div role="radio" aria-checked="true" aria-label={modeText(modes[0]!)} data-agent-profile-mode-option={modes[0]} className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-ds-ink">{modeLabel(modes[0]!)}</div>
          <p className="mt-0.5 text-[12px] leading-[1.45] text-ds-muted">{t(id === 'cursor' ? 'agentCenter.accounts.cursorModeDesc' : `agentCenter.modeDesc.${MODE_KEY[modes[0]!]}`)}</p>
        </div>
        <span className="text-[12px] text-ds-faint">{t('agentCenter.onlyMode', { name: row.definition.displayName })}</span>
      </div> : <>
        <div role="radiogroup" aria-label={t('agentEnablement.profile')} data-agent-profile-mode
          className="inline-flex max-w-full flex-wrap gap-0.5 rounded-[10px] bg-ds-subtle p-[3px]">
          {modes.map((mode) => {
            const selected = mode === profile.credentialMode
            return <button key={mode} type="button" role="radio" aria-checked={selected} data-agent-profile-mode-option={mode}
              onClick={() => selectMode(mode)}
              className={`inline-flex h-[30px] items-center gap-1.5 rounded-lg px-3 text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/40 ${selected
                ? 'bg-ds-card font-semibold text-ds-ink shadow-[0_1px_2px_rgba(20,24,40,0.08),0_0_0_1px_var(--ds-border)]' : 'text-ds-muted hover:text-ds-ink'}`}>
              {modeLabel(mode)}
            </button>
          })}
        </div>
        <p className="mt-2 text-[12px] leading-[1.45] text-ds-muted" data-agent-mode-desc>{t(`agentCenter.modeDesc.${MODE_KEY[profile.credentialMode]}`)}</p>
      </>}
    </div>
    {accountScope ? <AgentSubscriptionAccounts id={accountScope} displayName={row.definition.displayName}
      accountId={native ? named : profile.providerId} store={accounts} onSelect={(providerId) => onChange({ providerId, model: undefined })} /> : null}
    {!native && !accountScope ? <SettingRow title={t('agentEnablement.provider')} control={<div className="flex w-full flex-col items-end gap-1.5"><AgentSettingsSelect
      marker="data-agent-profile-provider" label={t('agentEnablement.provider')}
      value={profile.gatewayBinding ? `@alias:${profile.gatewayBinding.main.routeId}` : profile.providerId ?? ''}
      onChange={(next) => {
        const alias = groups?.aliasGroups?.find((entry) => next === `@alias:${entry.routeId}`)
        onChange(alias ? { providerId: undefined, model: alias.modelId, gatewayBinding: { main: { routeId: alias.routeId, allowedConnectionIds: alias.connectionIds } } }
          : { providerId: next || undefined, gatewayBinding: undefined, model: undefined })
      }}
      options={[{ value: '', label: t('agentEnablement.chooseProvider') },
        ...(profile.credentialMode === 'kun-gateway' ? groups?.aliasGroups ?? [] : []).map((alias) => ({ value: `@alias:${alias.routeId}`, label: `${t('agentEnablement.alias')} · ${alias.label}`, icon: <Network size={15} /> })),
        ...(groups?.groups ?? []).map((group) => ({ value: group.providerId, label: group.label, icon: <KeyRound size={15} /> }))]} />
      <button type="button" data-agent-manage-providers onClick={() => useChatStore.getState().openSettings('providers')}
        className="text-[12px] font-medium text-accent hover:underline">{t('agentCenter.connection.manageProviders')}</button></div>} /> : null}
    {profile.gatewayBinding ? <div className="px-3 pb-3"><AgentAliasSettings binding={profile.gatewayBinding} aliases={groups?.aliasGroups ?? []}
      supportsSmall={Boolean(row.definition.gateway?.env.smallModel)} change={(gatewayBinding) => onChange({ gatewayBinding })} /></div> : null}
    {terminal && native ? <p className="px-3 py-3.5 text-[12px] text-ds-muted" data-agent-terminal-model-hint>{t('agentIntegrations.terminalModelManaged')}</p>
      : <SettingRow title={t('agentEnablement.model')} description={t('agentEnablement.modelHint')}
        control={<AgentSettingsModelPicker key={`${id}:${profile.credentialMode}:${profile.providerId ?? ''}`}
          harnessId={id} native={native} value={value.model ?? ''} modelIds={modelOptions}
          modelInfo={named ? undefined : systemModels ? models?.modelInfo : selectedGroup?.modelInfo}
          loading={named ? !accounts.snapshot && !accounts.error : systemModels ? models?.loading : groups?.loading}
          error={named ? accounts.error : systemModels ? models?.error : groups?.error}
          onChange={(model) => onChange({ model: model || undefined })}
          onLoad={native ? systemModels && modelsEnabled ? (force) => { void loadHarnessModels(id, force) } : undefined
            : (force) => { void loadHarnessProviderGroups(id, force) }} />} />}
  </>
}
