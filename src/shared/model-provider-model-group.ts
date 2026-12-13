import type { ModelProviderModelProfileV1, ModelProviderProfileV1 } from './app-settings'

export type ModelProviderModelGroup = {
  providerId: string
  /** Actual runtime kind for legacy harness inference; never inferred from branding. */
  kind?: ModelProviderProfileV1['kind']
  /** Stable built-in preset identity; survives multi-account ids such as codex-2. */
  presetSource?: string
  presetMode?: 'api' | 'token-plan'
  label: string
  modelIds: string[]
  /** Models whose provider failover can change the quota owner or scope. */
  failoverQuotaModelIds?: readonly string[]
  modelProfiles?: Record<string, ModelProviderModelProfileV1>
  nativeHarnessId?: string
  /** Agent whose own sign-in this group uses; the picker shows that Agent's mark. */
  agentIconId?: string
  modelInfo?: Record<string, import('../../kun/src/contracts/harness-models').HarnessModelInfo>
  /** Opaque account reference used only for an acknowledged extension binding. */
  accountId?: string
  extensionProvider?: {
    extensionId: string
    extensionVersion: string
    localProviderId: string
  }
}
