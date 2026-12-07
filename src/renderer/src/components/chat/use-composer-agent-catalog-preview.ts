import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { useClaudeAccounts } from '../../hooks/use-claude-accounts'
import { adeHarnessModelGroups, credentialGroupFromKey, offersSystemLoginModels } from '../../lib/ade-composer-harness'
import { loadHarnessModels, loadHarnessProviderGroups, useHarnessStore } from '../../store/harness-store'

/** Read a catalog without changing the composer's draft route. */
export function useComposerAgentCatalogPreview(
  row: AdeHarnessRow | undefined,
  providerGroups: readonly ModelProviderModelGroup[] | undefined
) {
  const { t } = useTranslation('common')
  const id = row?.definition.id
  const native = useHarnessStore((state) => id ? state.models[id] : undefined)
  const providers = useHarnessStore((state) => id ? state.providerGroups[id] : undefined)
  const hasNamedAccounts = id === 'claude-code' && Boolean(row && readyHarnessProfiles(row).some((profile) =>
    profile.credentialMode === 'native-login' && profile.providerId && profile.providerId !== 'default'))
  const claudeAccounts = useClaudeAccounts(hasNamedAccounts)
  const claudeError = useHarnessStore((state) => hasNamedAccounts ? state.claudeAccountsError : undefined)
  const systemLogin = Boolean(row && offersSystemLoginModels(row))
  const hasProviderMode = row?.definition.credentialModes.some((mode) => mode !== 'native-login')

  useEffect(() => {
    if (!id) return
    if (systemLogin) void loadHarnessModels(id)
    if (hasProviderMode) void loadHarnessProviderGroups(id)
  }, [id, systemLogin, hasProviderMode])

  const groups = row ? adeHarnessModelGroups({
      row, claudeAccounts, models: native?.models ?? [], modelInfo: native?.modelInfo,
      providerGroups: providers?.groups, aliasGroups: providers?.aliasGroups,
      hasConfiguredProvider: Boolean(providerGroups?.length),
      labels: {
        nativeLogin: t('adeCredential.nativeLogin'), provider: t('adeCredential.provider'), kunGateway: t('adeCredential.kunGateway'),
        agentAccount: (agent) => t('adeCredential.agentAccount', { agent }),
        providerName: (providerId) => providerGroups?.find((group) => group.providerId === providerId)
      }
    }) : []
  const readyDefaultGroup = native && !native.loading && !native.error && !native.models.length
    ? groups.find((group) => {
      const route = credentialGroupFromKey(group.providerId)
      return route?.mode === 'native-login' && !route.providerId
    }) : undefined
  return {
    groups,
    defaultGroupId: readyDefaultGroup?.providerId,
    loading: Boolean((systemLogin && (!native || native.loading)) ||
      (hasProviderMode && (!providers || providers.loading)) || (hasNamedAccounts && !claudeAccounts && !claudeError)),
    error: native?.error || providers?.error || claudeError,
    systemLogin,
    refresh: id && hasProviderMode ? () => { void loadHarnessProviderGroups(id, true) } : undefined
  }
}
