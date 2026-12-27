import type { CSSProperties, ReactElement } from 'react'
import type { TFunction } from 'i18next'
import type { ComposerSubscriptionQuotaRequest } from '@shared/composer-subscription-quota'
import { useComposerSubscriptionQuota } from '../../hooks/use-composer-subscription-quota'
import { composerQuotaWindows } from './composer-subscription-quota-model'
import { composerSubscriptionSelection } from './composer-subscription-selection'

/** Agents whose subscription limits the quota service can read. */
export const SUBSCRIPTION_QUOTA_AGENTS: readonly string[] = ['codex', 'claude-code', 'devin', 'antigravity', 'cursor']

/** `ok` above half the allowance, `low` under half, `critical` under a fifth. */
export function railQuotaLevel(remainingPercent: number): 'ok' | 'low' | 'critical' {
  return remainingPercent < 20 ? 'critical' : remainingPercent < 50 ? 'low' : 'ok'
}

/**
 * Thin bar at the foot of a rail cell: the tightest remaining subscription window
 * of that Agent's account. It is read from the shared quota cache for that
 * exact account, so it stays absent until a real answer exists.
 */
export function ComposerAgentRailQuota({
  harnessId,
  credentialMode = 'native-login',
  providerId,
  activeSelection,
  workspaceRoot,
  t
}: {
  harnessId: string
  credentialMode?: 'native-login' | 'provider'
  providerId?: string
  activeSelection?: ComposerSubscriptionQuotaRequest
  workspaceRoot?: string
  t: TFunction<'common'>
}): ReactElement | null {
  const selection = activeSelection?.harnessId === harnessId && activeSelection.credentialMode === credentialMode &&
    (!providerId || activeSelection.providerId === providerId)
    ? activeSelection
    : composerSubscriptionSelection({ enabled: true, harnessId, credentialMode, providerId, workspaceRoot, model: '' })
  const { result } = useComposerSubscriptionQuota(selection, `agent-rail:${harnessId}:${providerId ?? ''}`)
  const windows = composerQuotaWindows(result?.entry)
  if (windows.length === 0) return null
  const remaining = Math.round(Math.min(...windows.map((window) => window.remainingPercent)))
  return (
    <span
      role="img"
      aria-label={`${t('subscriptionQuota.title')} ${remaining}%`}
      className="ds-composer-agent-rail-quota"
      data-agent-rail-quota={harnessId}
      data-quota-level={railQuotaLevel(remaining)}
      style={{ '--ds-rail-quota': `${remaining}%` } as CSSProperties}
    />
  )
}
