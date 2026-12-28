import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { ComposerSubscriptionQuotaRequest } from '@shared/composer-subscription-quota'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { accountIdForComposerSelection } from '../../store/chat-store-helpers'

export const COMPOSER_SUBSCRIPTION_HARNESS_IDS = new Set([
  'codex',
  'claude-code',
  'devin',
  'antigravity',
  'cursor',
  'grok'
])

/** Returns the exact provider id only when a harness has a single ready provider account. */
export function singleReadyProviderAccountId(row: AdeHarnessRow | undefined): string | undefined {
  if (!row) return undefined
  const ids = [...new Set(
    readyHarnessProfiles(row)
      .filter((profile) => profile.credentialMode === 'provider')
      .map((profile) => profile.providerId?.trim() ?? '')
      .filter((id) => Boolean(id) && id !== 'default')
  )]
  return ids.length === 1 ? ids[0] : undefined
}

/** Match send admission; a native-login route never inherits a model-matched HTTP account. */
export function composerSubscriptionSelection(input: {
  enabled: boolean
  harnessId?: string
  credentialMode?: string
  providerId?: string
  model: string
  workspaceRoot?: string
  modelGroups?: readonly ModelProviderModelGroup[]
  gatewayBinding?: ComposerSubscriptionQuotaRequest['gatewayBinding']
}): ComposerSubscriptionQuotaRequest | undefined {
  if (!input.enabled || !COMPOSER_SUBSCRIPTION_HARNESS_IDS.has(input.harnessId ?? '') || input.gatewayBinding) return undefined
  if (input.credentialMode !== 'native-login' && input.credentialMode !== 'provider') return undefined
  const providerId = input.providerId?.trim() ?? ''
  if (input.credentialMode === 'provider' && !providerId) return undefined
  const accountId = input.credentialMode === 'native-login' ? ''
    : accountIdForComposerSelection(input.modelGroups, providerId, input.model)
  return {
    harnessId: input.harnessId!, credentialMode: input.credentialMode,
    providerId: providerId || 'default', ...(accountId ? { accountId } : {}),
    ...(input.workspaceRoot?.trim() ? { workspaceRoot: input.workspaceRoot.trim() } : {})
  }
}
