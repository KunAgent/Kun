import { z } from 'zod'

export const DIDA_REGIONS = ['dida365', 'ticktick'] as const
export type DidaRegion = (typeof DIDA_REGIONS)[number]

export const DIDA_AUTH_MODES = ['api-token', 'oauth'] as const
export type DidaAuthMode = (typeof DIDA_AUTH_MODES)[number]

export const DIDA_REMOTE_DELETE_POLICIES = ['unlink', 'remove-local'] as const
export type DidaRemoteDeletePolicy = (typeof DIDA_REMOTE_DELETE_POLICIES)[number]

export const DIDA_DEFAULT_REDIRECT_URI = 'http://127.0.0.1:43191/oauth/dida365/callback'

export const didaRegionSchema = z.enum(DIDA_REGIONS)
export const didaAuthModeSchema = z.enum(DIDA_AUTH_MODES)
export const didaRemoteDeletePolicySchema = z.enum(DIDA_REMOTE_DELETE_POLICIES)

export const didaSyncConfigSchema = z.strictObject({
  enabled: z.boolean(),
  region: didaRegionSchema,
  authMode: didaAuthModeSchema,
  syncInbox: z.boolean(),
  syncAllProjects: z.boolean(),
  selectedProjectIds: z.array(z.string().trim().min(1).max(128)).max(500),
  syncSubtasks: z.boolean(),
  syncTags: z.boolean(),
  syncQuadrantPriority: z.boolean(),
  syncCompletedHistory: z.boolean(),
  completedHistoryDays: z.number().int().min(0).max(365),
  pushLocalCompletedOnInit: z.boolean(),
  remoteDeletePolicy: didaRemoteDeletePolicySchema,
  autoSyncIntervalSeconds: z.number().int().min(30).max(3600),
  oauthRedirectUri: z.string().trim().min(1).max(300).optional()
})

export type DidaSyncConfig = z.infer<typeof didaSyncConfigSchema>

export const didaSyncConfigPatchSchema = didaSyncConfigSchema.partial()
export type DidaSyncConfigPatch = z.infer<typeof didaSyncConfigPatchSchema>

export function defaultDidaSyncConfig(region: DidaRegion = 'dida365'): DidaSyncConfig {
  return {
    enabled: true,
    region,
    authMode: 'api-token',
    syncInbox: true,
    syncAllProjects: true,
    selectedProjectIds: [],
    syncSubtasks: true,
    syncTags: true,
    syncQuadrantPriority: true,
    syncCompletedHistory: true,
    completedHistoryDays: 30,
    pushLocalCompletedOnInit: false,
    remoteDeletePolicy: 'unlink',
    autoSyncIntervalSeconds: 120,
    oauthRedirectUri: DIDA_DEFAULT_REDIRECT_URI
  }
}

export type DidaRemoteProjectSummary = {
  id: string
  name: string
  color?: string
  closed?: boolean
  kind?: string
}

export type DidaSyncConflictView = {
  conflictId: string
  localTaskId: string
  remoteTaskId: string
  title: string
  fields: string[]
  localSummary: string
  remoteSummary: string
  detectedAt: number
}

export type DidaSyncRunSummary = {
  pulled: number
  pushed: number
  completedPulled: number
  conflicts: number
  omitted: number
}

export type DidaPendingOAuthView = {
  flowId: string
  region: DidaRegion
  authUrl: string
  redirectUri: string
  expiresAt: number
}

export type DidaSyncPhase =
  | 'disconnected'
  | 'authorizing'
  | 'idle'
  | 'syncing'
  | 'paused'
  | 'reauth_required'
  | 'error'

export type DidaSyncStatus = {
  identity: string
  connected: boolean
  region: DidaRegion
  authMode: DidaAuthMode | null
  accountLabel: string | null
  phase: DidaSyncPhase
  config: DidaSyncConfig
  projects: DidaRemoteProjectSummary[]
  lastSyncAt: number | null
  lastSyncSummary: DidaSyncRunSummary | null
  pendingOAuth: DidaPendingOAuthView | null
  completedHistorySupported: boolean | null
  conflicts: DidaSyncConflictView[]
  error: string | null
  errorCode: string | null
}

const scopeSchema = z.string().trim().min(1).max(200)

export const didaGetStatusRequestSchema = z.strictObject({
  scope: scopeSchema
})

export const didaConnectApiTokenRequestSchema = z.strictObject({
  scope: scopeSchema,
  region: didaRegionSchema,
  token: z.string().trim().min(8).max(4096),
  config: didaSyncConfigPatchSchema.optional()
})

export const didaStartOAuthRequestSchema = z.strictObject({
  scope: scopeSchema,
  region: didaRegionSchema,
  clientId: z.string().trim().min(1).max(256),
  clientSecret: z.string().trim().min(1).max(512),
  redirectUri: z.string().trim().min(1).max(300).optional(),
  config: didaSyncConfigPatchSchema.optional()
})

export const didaCompleteOAuthManualRequestSchema = z.strictObject({
  scope: scopeSchema,
  flowId: z.string().trim().min(1).max(128),
  codeOrUrl: z.string().trim().min(1).max(4096)
})

export const didaUpdateConfigRequestSchema = z.strictObject({
  scope: scopeSchema,
  patch: didaSyncConfigPatchSchema
})

export const didaResolveConflictRequestSchema = z.strictObject({
  scope: scopeSchema,
  conflictId: z.string().trim().min(1).max(128),
  keepLocal: z.boolean()
})

export type DidaConnectApiTokenRequest = z.infer<typeof didaConnectApiTokenRequestSchema>
export type DidaStartOAuthRequest = z.infer<typeof didaStartOAuthRequestSchema>
export type DidaCompleteOAuthManualRequest = z.infer<typeof didaCompleteOAuthManualRequestSchema>
export type DidaUpdateConfigRequest = z.infer<typeof didaUpdateConfigRequestSchema>
export type DidaResolveConflictRequest = z.infer<typeof didaResolveConflictRequestSchema>

export type DidaStatusChangedEvent = {
  scope: string
}

export interface DailyNotesDidaSyncBridge {
  getStatus(scope: string): Promise<DidaSyncStatus>
  connectApiToken(request: DidaConnectApiTokenRequest): Promise<DidaSyncStatus>
  startOAuth(request: DidaStartOAuthRequest): Promise<DidaSyncStatus>
  completeOAuthManual(request: DidaCompleteOAuthManualRequest): Promise<DidaSyncStatus>
  cancelOAuth(scope: string): Promise<DidaSyncStatus>
  updateConfig(request: DidaUpdateConfigRequest): Promise<DidaSyncStatus>
  refreshProjects(scope: string): Promise<DidaSyncStatus>
  syncNow(scope: string): Promise<DidaSyncStatus>
  resolveConflict(request: DidaResolveConflictRequest): Promise<DidaSyncStatus>
  disconnect(scope: string): Promise<DidaSyncStatus>
  onStatusChanged(listener: (event: DidaStatusChangedEvent) => void): () => void
}
