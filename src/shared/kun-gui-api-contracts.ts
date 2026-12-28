import type { MarketHubRelease } from './market/market-types'
import type { ModelProviderModelGroup } from './model-provider-model-group'
import type {
  ModelEndpointFormat,
  ModelProviderEndpointsV1,
  ModelProviderModelProfileV1
} from './app-settings'
import type {
  UiPluginListItem,
  UiPluginManifestV1,
  UiPluginRuntimeBackgrounds,
  UiPluginRuntimeFigures,
  UiPluginRuntimeSceneAssets
} from './ui-plugin'

export type ExtensionArtifactActionPayload = {
  artifactId: string
  ownerExtensionId: string
  ownerExtensionVersion: string
  workspaceId: string
  workspaceRoot: string
  action: 'open' | 'reveal'
}

export type ExtensionArtifactActionResult = {
  ok: boolean
  message?: string
}

export type KunRuntimeStatusPayload = {
  state: 'starting' | 'running' | 'restarting' | 'crashed' | 'failed' | 'stopped'
  source: string
  message?: string
  stderrTail?: string
  attempt?: number
  maxAttempts?: number
  rolledBack?: boolean
  at: string
}

export type KunRuntimeSettingsSyncStatusPayload = {
  state: 'idle' | 'syncing' | 'synced' | 'unavailable' | 'failed'
  generation: number
  message?: string
  sections?: Record<string, RuntimeConfigRejectedSection>
  at: string
}
export type RuntimeConfigRejectedSection = { code: string; message: string }
export type RuntimeRequestResult = { ok: boolean; status: number; body: string }
export type GatewayCredentialStatus = { configured: boolean; createdAt?: string; rotatedAt?: string }
export type GatewayCredentialResult = { ok: boolean; status: number; credential: GatewayCredentialStatus; copied?: boolean }
export type WorkspacePickResult = { canceled: boolean; path: string | null }
export type WorkspaceCreationTimeEntry = { path: string; createdAtMs: number | null }

export type LocalFilesPickResult = { canceled: boolean; paths: string[] }

export type ConversationWorkspaceCreateResult = { ok: boolean; path: string; error?: string }

export type PathOpenResult = { ok: boolean; message?: string }

export const DESKTOP_COMMANDS = [
  'undo',
  'redo',
  'cut',
  'copy',
  'paste',
  'selectAll',
  'reload',
  'zoomIn',
  'zoomOut',
  'resetZoom',
  'toggleDevTools',
  'minimize',
  'toggleMaximize',
  'toggleMini',
  'close',
  'quit'
] as const

export type DesktopCommand = typeof DESKTOP_COMMANDS[number]

export type SkillSaveResult =
  | { ok: true; path: string }
  | { ok: false; code?: 'permission-denied'; message: string }

export type SkillGithubImportResult =
  | { ok: true; count: number; names: string[]; paths: string[] }
  | { ok: false; code?: 'permission-denied'; message: string }

export type SkillListItem = {
  id: string
  name: string
  description?: string
  root: string
  entryPath: string
  scope: 'project' | 'global'
  builtin?: boolean
  legacy: boolean
  /** Set when the skill was installed from a remote market. */
  market?: { sourceId: string; version?: string; release?: MarketHubRelease }
}
export type SkillListResult = { ok: true; skills: SkillListItem[]; validationErrors: Array<{ root: string; message: string }> }
  | { ok: false; message: string }

export type SkillRootListItem = {
  id: string
  disableKey: string
  path: string
  scope: 'project' | 'global'
  source: 'common' | 'extra'
  labelKey?: string
  exists: boolean
  enabled: boolean
  writable?: boolean
  skillCount: number
}

export type SkillRootListResult =
  | { ok: true; roots: SkillRootListItem[] }
  | { ok: false; message: string }

export type UiPluginListIpcResult = { plugins: UiPluginListItem[] }

export type UiPluginInstallIpcResult =
  | { canceled: true }
  | { canceled: false; ok: true; plugin: UiPluginListItem }
  | { canceled: false; ok: false; errors: string[] }

export type UiPluginLoadIpcResult =
  | {
      ok: true
      manifest: UiPluginManifestV1
      figures: UiPluginRuntimeFigures
      backgrounds: UiPluginRuntimeBackgrounds
      sceneAssets: UiPluginRuntimeSceneAssets
    }
  | { ok: false; error: string }

export type UiPluginThemeActivateIpcResult =
  | {
      ok: true
      manifest: UiPluginManifestV1
      figures: UiPluginRuntimeFigures
      sceneAssets: UiPluginRuntimeSceneAssets
    }
  | { ok: false; error: string }

export type UiPluginThemeDeactivateIpcResult =
  | { ok: true }
  | { ok: false; error: string }

export type DeepseekConfigFileResult = { path: string; content: string; exists: boolean }

export type DeepseekConfigSaveResult = { ok: true; path: string }

export type KunProjectConfigServerSummary = {
  id: string
  transport: 'stdio' | 'streamable-http' | 'sse'
  target: string
  enabled: boolean
}

export type KunProjectConfigFileResult = {
  workspaceRoot: string
  path: string
  content: string
  exists: boolean
  status: 'missing' | 'invalid' | 'valid'
  trust: 'untrusted' | 'trusted' | 'stale'
  message?: string
  digest?: string
  serverSummaries: KunProjectConfigServerSummary[]
  skillRootCount: number
  disabledSkillCount: number
}

export const MAX_APP_BADGE_COUNT = 999

export type AppBadgeCountResult = {
  applied: boolean
}

export type {
  TurnCompleteNotificationSource,
  TurnCompleteNotificationPayload,
  SystemNotificationResult
} from './kun-gui-notification-contracts'

export type ClawChannelActivityPayload = {
  channelId: string
  threadId: string
}

export type ClawChannelMirrorResult =
  | { ok: true }
  | { ok: false; message: string }

export type UpstreamModelsResult =
  | {
      ok: true
      modelIds: string[]
      /** @deprecated Use defaultModel so the provider binding is not ambiguous. */
      defaultModelId?: string
      defaultModel?: ModelProviderModelSelection
      modelGroups?: ModelProviderModelGroup[]
    }
  | { ok: false; message: string }

export type ModelProviderModelSelection = {
  providerId: string
  modelId: string
}

export type { ModelProviderModelGroup } from './model-provider-model-group'

export type ModelProviderProbeRequest = {
  providerId: string
  baseUrl: string
  apiKey: string
  endpointFormat: ModelEndpointFormat
  /** Per-protocol base URL overrides; the probe resolves `endpoints[format] ?? baseUrl`. */
  endpoints?: ModelProviderEndpointsV1
  useProxy: boolean
  /** User-configured custom headers merged over protocol defaults. */
  customHeaders?: Record<string, string>
}

export type ModelProviderProbeResult =
  | { ok: true; latencyMs: number; modelIds: string[]; modelProfiles?: Record<string, ModelProviderModelProfileV1> }
  | { ok: false; message: string; suggestedProxyUrl?: string }

export * from './kun-gui-api-contracts-provider'

export type ProviderModelCatalogSource = 'provider-api' | 'models-dev'

export type ModelsDevCatalogModality = 'text' | 'audio' | 'image' | 'video' | 'pdf'

export type CursorSubscriptionModelParameterValue = {
  value: string
  displayName?: string
}

export type CursorSubscriptionModelParameter = {
  id: string
  displayName?: string
  values: CursorSubscriptionModelParameterValue[]
}

export type CursorSubscriptionModelVariant = {
  displayName: string
  description?: string
  isDefault?: boolean
  params: Array<{ id: string; value: string }>
}

export type CursorSubscriptionModel = {
  id: string
  displayName: string
  description?: string
  aliases?: string[]
  parameters?: CursorSubscriptionModelParameter[]
  variants?: CursorSubscriptionModelVariant[]
  profile?: Partial<ModelProviderModelProfileV1>
}

export type { ModelsDevCatalogModelHint, ModelsDevCatalogMetadataIssue, ModelsDevCatalogPricing, ModelsDevCatalogModel, ModelsDevCatalogRequest, ModelsDevCatalogMatchMode, ModelsDevCatalogSource, ModelsDevCatalogResult } from '../../kun/src/contracts/public-model-catalog'

export type ComposerPredictionRequest = {
  requestId: string
  messages: Array<{ role: 'user' | 'assistant'; text: string }>
}

export type PromptOptimizationRequest = {
  text: string
  /** Renderer-chosen id; `cancelPromptOptimization` aborts the matching request. */
  requestId?: string
  /** The composer's selected Kun model. A model pinned in Settings wins over it. */
  providerId?: string
  model?: string
}

export type PromptOptimizationFailureCode =
  | 'empty'
  | 'disabled'
  | 'unsupported_model'
  | 'cancelled'
  | 'timeout'
  | 'failed'

export type PromptOptimizationResult =
  | { ok: true; text: string; model: string; providerId: string }
  | { ok: false; code: PromptOptimizationFailureCode; message: string }

export type ClawImInstallQrResult =
  | { ok: true; url: string; deviceCode: string; userCode: string; interval: number; expireIn: number }
  | { ok: false; message: string }

export type ClawImInstallPollResult =
  | { done: true; kind: 'feishu'; appId: string; appSecret: string; domain: string; ownerId?: string }
  | { done: true; kind: 'weixin'; accountId: string; sessionKey: string }
  | { done: false; error?: string }

export type CodexAuthStartResult =
  | { ok: true; url: string; deviceCode: string; userCode: string; interval: number }
  | { ok: false; message: string }

export type ProviderAuthProxySelection = { providerId: string; useProxy: boolean }

export type CodexOAuthCredentials = {
  kind: 'codex-oauth'
  accessToken: string
  refreshToken: string
  expiresAt: number
  accountId: string
  email?: string
}

export type CodexAuthPollResult =
  | { done: true; credentials: CodexOAuthCredentials }
  | { done: false; error?: string }

export type CodexBrowserAuthErrorCode = 'port_in_use'

export type CodexBrowserAuthResult =
  | { ok: true; credentials: CodexOAuthCredentials }
  | { ok: false; message: string; code?: CodexBrowserAuthErrorCode }

export type GrokOAuthCredentials = {
  kind: 'grok-oauth'
  accessToken: string
  refreshToken: string
  expiresAt: number
  email?: string
  userId?: string
  issuer?: string
  clientId?: string
}

export type GrokBrowserAuthErrorCode =
  | 'port_in_use'
  | 'discovery_failed'
  | 'callback_failed'
  | 'browser_open_failed'
  | 'token_exchange_failed'
  | 'timeout'
  | 'cancelled'

export type GrokBrowserAuthResult =
  | { ok: true; credentials: GrokOAuthCredentials }
  | {
      ok: false
      message: string
      code?: GrokBrowserAuthErrorCode
    }

export type GrokBrowserAuthCancelResult = { ok: true }

export type ClawImTelegramConnectErrorCode =
  | 'invalid_format'
  | 'invalid_proxy'
  | 'rejected'
  | 'network'
  | 'unknown'

export type ClawImTelegramConnectResult =
  | { ok: true; botId: number; botUsername: string; botFirstName: string }
  | { ok: false; code: ClawImTelegramConnectErrorCode; message: string }

export type ConfirmDialogOptions = {
  presentation?: 'delete' | 'revoke' | 'overwrite' | 'discard' | 'backup-failed' | 'file'
  comparison?: { before: string; after: string }
  message: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
}

export type AlertDialogOptions = {
  workspaceMissing?: boolean
  message: string
  detail?: string
  buttonLabel?: string
}

/** Which legacy install a set of importable conversations came from. */
export type LegacySessionSourceKind = 'kun' | 'coreagent' | 'custom'

export type LegacySessionDetectedSource = {
  id: string
  kind: LegacySessionSourceKind
  /** Absolute path to the legacy threads directory. */
  path: string
  /** Conversation folders found in this source. */
  threadCount: number
  /** Folders not already present in the destination (would be newly imported). */
  newCount: number
}

export type LegacySessionDetectResult = {
  /** Destination threads directory (current Kun data dir + /threads). */
  destDir: string
  sources: LegacySessionDetectedSource[]
}

export type LegacySessionImportSourceSummary = {
  path: string
  total: number
  imported: number
  skipped: number
}

export type LegacySessionImportSummary = {
  destDir: string
  /** Conversation folders seen across all sources. */
  total: number
  /** Folders copied into the destination this run. */
  imported: number
  /** Folders skipped because they already existed (or failed to copy). */
  skipped: number
  sources: LegacySessionImportSourceSummary[]
}

export type LegacySessionImportResult =
  | ({ ok: true } & LegacySessionImportSummary)
  | { ok: false; message: string }

export type { SseEventPayload, SseOpenPayload, SseEndPayload, SseErrorPayload, KunGuiSseSurface } from './kun-gui-sse-contracts'

export type TrayActionPayload =
  | { type: 'new-chat' }
  | { type: 'open-thread'; threadId: string }

export type ComputerUsePermissionKind = 'accessibility' | 'screenRecording'

export type ComputerUsePermissionState = 'granted' | 'denied' | 'unknown'

export type ComputerUsePermissions = {
  platform: string
  supported: boolean
  needsPermission: boolean
  accessibility: ComputerUsePermissionState
  screenRecording: ComputerUsePermissionState
  /** Best-effort relaunch hint when native and Electron Accessibility trust checks disagree. */
  accessibilityNeedsRestart: boolean
}

export type ClaudeSubscriptionStatus = {
  loggedIn: boolean
  /** The official CLI is authoritative; file is an older-CLI compatibility fallback. */
  source: 'cli' | 'credentials-file' | 'none'
  /** Bounded diagnostic code only. Never contains account identity or credential values. */
  message?: string
}

export type ClaudeSubscriptionLoginResult =
  | { ok: true; mode: 'ambient' }
  | { ok: false; message: string }

export type ClaudeSubscriptionProbeResult =
  | { ok: true; latencyMs: number }
  | { ok: false; message: string }

export type SdkDownloadState = {
  status: 'downloading' | 'restarting' | 'done' | 'error'
  receivedBytes: number
  totalBytes: number
  message?: string
}

export type {
  AntigravityReasoningEffort,
  AntigravityCatalogModel as AntigravitySubscriptionModel,
  AntigravityModelCatalog as AntigravitySubscriptionModelCatalog
} from '@kun/provider-catalog'

export const UNREADABLE_CREDENTIAL_KEY_ERROR_CODE = 'credential_key_unreadable'

export type CredentialRecoveryResetResult = { reset: false } | { reset: true; backupPath: string; movedItems: string[] }

export type ModelProviderCredentialRevealResult = {
  providerId: string
  credential: string
}
