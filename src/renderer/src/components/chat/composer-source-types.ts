import type { ComposerSubscriptionQuotaRequest } from '@shared/composer-subscription-quota'
import type { ProviderQuotaEntry } from '@shared/provider-quota'

/** Only exact routes may own an allowance. A pool is not one of its members. */
export type SourceQuotaTarget =
  | { kind: 'provider'; providerId: string; accountId?: string }
  | { kind: 'subscription'; request: ComposerSubscriptionQuotaRequest }
  | { kind: 'unknown' | 'local' | 'pool' }

export type ComposerSource = {
  id: string
  label: string
  billing: 'subscription' | 'api' | 'other'
  harnessId: string
  agentLabel: string
  groupId: string
  presetId?: string
  models: readonly string[]
  quota: SourceQuotaTarget
  failoverQuotaModelIds?: readonly string[]
  disabledReason?: string
}

export type SourceQuotaState = {
  entry: ProviderQuotaEntry | null
  loading: boolean
  refreshing: boolean
  stale: boolean
  failed: boolean
  refresh?: () => void
}

export type ComposerSourcePickerProps = {
  sources: readonly ComposerSource[]
  currentId: string
  model: string
  compact: boolean
  disabled: boolean
  onOpenChange: (open: boolean) => void
  onConfirmingChange: (confirming: boolean) => void
  onSelect: (source: ComposerSource, model: string) => boolean
  onManage?: () => void
  undo?: { label: string; restore: () => void; dismiss: () => void }
}
