import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AdeHarnessCredentialMode } from '@shared/ade-harnesses'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { managedAccountForRoute } from '../../../../kun/src/contracts/harness-accounts'
import { useClaudeAccounts } from './use-claude-accounts'
import { adeHarnessModelGroups, credentialGroupFromKey, offersSystemLoginModels } from '../lib/ade-composer-harness'
import { loadHarnesses, loadHarnessModels, loadHarnessProviderGroups, useHarnessStore } from '../store/harness-store'

/** Settings persist the account ID itself. The composer also encodes the credential mode in its group keys. */
export function useAccountModelGroups(profile: { harnessId?: string; credentialMode?: AdeHarnessCredentialMode } | undefined, providers: ModelProviderModelGroup[]) {
  const { t } = useTranslation('common')
  const owner = managedAccountForRoute(profile?.harnessId, profile?.credentialMode)
  const row = useHarnessStore((s) => owner ? s.rows.find((entry) => entry.definition.id === owner) : undefined)
  const native = useHarnessStore((s) => owner === 'claude-code' ? s.models[owner] : undefined)
  const cursor = useHarnessStore((s) => owner === 'cursor' ? s.providerGroups.cursor : undefined)
  const claudeAccounts = useClaudeAccounts(owner === 'claude-code')
  const systemLogin = owner === 'claude-code' && row && offersSystemLoginModels(row)
  useEffect(() => {
    if (owner && !row) void loadHarnesses()
    if (owner === 'cursor') void loadHarnessProviderGroups(owner)
    if (systemLogin) void loadHarnessModels('claude-code')
  }, [owner, row, systemLogin])
  return useMemo(() => {
    if (!owner) return providers
    const mode = owner === 'cursor' ? 'provider' : 'native-login'
    return adeHarnessModelGroups({ row, claudeAccounts, models: native?.models ?? row?.definition.staticModels ?? [],
      modelInfo: native?.modelInfo, providerGroups: cursor?.groups, hasConfiguredProvider: false,
      labels: { nativeLogin: t('agentEnablement.systemAccount'), provider: t('adeCredential.provider'), kunGateway: t('adeCredential.kunGateway') }
    }).flatMap((group) => {
      const pick = credentialGroupFromKey(group.providerId)
      return pick?.mode === mode ? [{ ...group, providerId: pick.providerId ?? '' }] : []
    })
  }, [owner, providers, row, claudeAccounts, native, cursor, t])
}
