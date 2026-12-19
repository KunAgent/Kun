import { createHash } from 'node:crypto'
import type { SafeStorage } from 'electron'
import {
  defaultDidaSyncConfig,
  didaSyncConfigSchema,
  type DidaCompleteOAuthManualRequest,
  type DidaConnectApiTokenRequest,
  type DidaRegion,
  type DidaResolveConflictRequest,
  type DidaStartOAuthRequest,
  type DidaSyncConfig,
  type DidaSyncPhase,
  type DidaSyncStatus,
  type DidaUpdateConfigRequest
} from '../../../shared/daily-notes-dida365'
import { DidaApiError, DidaClient } from './client'
import { getDidaRegionEndpoints } from './config'
import { DidaCredentialStore, type StoredDidaCredential } from './credential-store'
import { DidaOAuthCoordinator, refreshDidaOAuthToken } from './oauth-flow'
import { DidaSyncEngine, type DidaNotebookAdapter } from './sync-engine'
import { DidaSyncStore } from './sync-store'

export type DidaSyncHostDeps = {
  getIdentity: () => string
  verifyScope: (scope: string) => void
  resolveNotebook: () => DidaNotebookAdapter
  openExternal: (url: string) => Promise<void>
  notifyStatusChanged: (scope: string) => void
  safeStorage?: SafeStorage
  fetchImpl?: typeof fetch
  now?: () => number
}

type ActiveScopeRuntime = {
  identity: string
  directory: string
  store: DidaSyncStore
  credentials: DidaCredentialStore
}

const TOKEN_REFRESH_BUFFER_MS = 5 * 60_000
const LOCAL_CHANGE_DEBOUNCE_MS = 4_000
const INTERNAL_WRITE_SUPPRESS_MS = 2_500

function maskAccountLabel(credential: StoredDidaCredential): string {
  const regionLabel = credential.region === 'dida365' ? '滴答清单' : 'TickTick'
  if (credential.authMode === 'oauth') {
    const idPrefix = credential.clientId ? `${credential.clientId.slice(0, 6)}…` : 'OAuth'
    return `${regionLabel} · OAuth (${idPrefix})`
  }
  const tokenTail = credential.accessToken.length > 6
    ? `…${credential.accessToken.slice(-4)}`
    : 'API'
  return `${regionLabel} · API 口令 (${tokenTail})`
}

function classifyError(error: unknown): { code: string; message: string; reauth: boolean; retryAfterMs?: number } {
  if (error instanceof DidaApiError) {
    if (error.code === 'unauthorized') {
      return {
        code: 'unauthorized',
        message: '凭证已失效或权限不足，请重新配置 API 口令或重新授权。',
        reauth: true
      }
    }
    if (error.code === 'rate_limited') {
      return {
        code: 'rate_limited',
        message: '请求频率超限，已自动延后重试。',
        reauth: false,
        retryAfterMs: error.retryAfterMs ?? 60_000
      }
    }
    return {
      code: error.code,
      message: error.message,
      reauth: false
    }
  }
  const msg = error instanceof Error ? error.message : String(error)
  if (msg.startsWith('oauth_port_busy:')) {
    return {
      code: 'oauth_port_busy',
      message: `本地回调端口 ${msg.split(':')[1]} 已被占用，请更换回调端口或改用手动粘贴回调地址。`,
      reauth: false
    }
  }
  if (msg === 'invalid_redirect_uri') {
    return {
      code: 'invalid_redirect_uri',
      message: '回调地址必须是 http://127.0.0.1:<端口>/... 或 http://localhost:<端口>/...。',
      reauth: false
    }
  }
  if (msg.startsWith('oauth_refresh_failed') || msg === 'oauth_refresh_unavailable') {
    return {
      code: 'reauth_required',
      message: 'OAuth 令牌已过期，请重新授权。',
      reauth: true
    }
  }
  return { code: 'sync_error', message: msg, reauth: false }
}

export class DidaSyncService {
  private runtime: ActiveScopeRuntime | null = null
  private oauth: DidaOAuthCoordinator
  private oauthConfigPatch: Partial<DidaSyncConfig> | null = null
  private flight: Promise<void> | null = null
  private abort: AbortController | null = null
  private localDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private suppressLocalTriggerUntil = 0
  private retryAt = 0
  private failures = 0
  private lastError: string | null = null
  private lastErrorCode: string | null = null
  private reauthRequired = false
  private readonly now: () => number

  constructor(private readonly deps: DidaSyncHostDeps) {
    this.now = deps.now ?? Date.now
    this.oauth = new DidaOAuthCoordinator({
      openExternal: deps.openExternal,
      fetchImpl: deps.fetchImpl,
      now: this.now,
      onAuthorized: async (credential) => {
        const active = this.ensureRuntime()
        const prevConfig = active.store.readConfig()
        const prevCred = await active.credentials.read().catch(() => null)
        // Switching regions (dida365 <-> ticktick) invalidates prior remote IDs; preserve local notes.
        if (prevCred && prevCred.region !== credential.region) {
          active.store.clearAllSyncState()
        }
        const nextConfig = didaSyncConfigSchema.parse({
          ...prevConfig,
          ...(this.oauthConfigPatch ?? {}),
          region: credential.region,
          authMode: 'oauth',
          enabled: true,
          ...(credential.redirectUri ? { oauthRedirectUri: credential.redirectUri } : {})
        })
        this.oauthConfigPatch = null
        await active.credentials.write(credential)
        active.store.writeConfig(nextConfig)
        this.reauthRequired = false
        this.lastError = null
        this.lastErrorCode = null
        this.retryAt = 0
        this.failures = 0
        this.deps.notifyStatusChanged(active.identity)
        void this.syncInternal(active.identity, true).catch(() => undefined)
      },
      onFailed: (_flowId, kind, message) => {
        this.oauthConfigPatch = null
        if (kind !== 'cancelled') {
          this.lastError = message
          this.lastErrorCode = `oauth_${kind}`
        }
        this.deps.notifyStatusChanged(this.deps.getIdentity())
      }
    })
  }

  private ensureRuntime(): ActiveScopeRuntime {
    const identity = this.deps.getIdentity()
    const notebook = this.deps.resolveNotebook()
    if (
      this.runtime &&
      this.runtime.identity === identity &&
      this.runtime.directory === notebook.directory
    ) {
      return this.runtime
    }
    this.resetRuntime()
    const store = new DidaSyncStore(notebook.directory)
    const credentials = new DidaCredentialStore(notebook.directory, this.deps.safeStorage)
    this.runtime = { identity, directory: notebook.directory, store, credentials }
    return this.runtime
  }

  onNotebookScopeChanged(): void {
    void this.oauth.cancel('scope_changed')
    this.resetRuntime()
    this.deps.notifyStatusChanged(this.deps.getIdentity())
  }

  dispose(): void {
    void this.oauth.cancel('scope_changed')
    this.resetRuntime()
  }

  private resetRuntime(): void {
    this.abort?.abort()
    this.abort = null
    if (this.localDebounceTimer) {
      clearTimeout(this.localDebounceTimer)
      this.localDebounceTimer = null
    }
    this.oauthConfigPatch = null
    this.retryAt = 0
    this.failures = 0
    this.lastError = null
    this.lastErrorCode = null
    this.reauthRequired = false
    if (this.runtime) {
      try { this.runtime.store.close() } catch { /* ignore */ }
      this.runtime = null
    }
  }

  /** Called by Daily Notes watcher/saves when local Markdown or organization changes. */
  notifyLocalActivity(): void {
    if (this.now() < this.suppressLocalTriggerUntil) return
    const identity = this.deps.getIdentity()
    if (this.localDebounceTimer) clearTimeout(this.localDebounceTimer)
    this.localDebounceTimer = setTimeout(() => {
      this.localDebounceTimer = null
      void this.maybeBackgroundSync(identity).catch(() => undefined)
    }, LOCAL_CHANGE_DEBOUNCE_MS)
    this.localDebounceTimer.unref?.()
  }

  async maybePeriodicSync(): Promise<void> {
    const identity = this.deps.getIdentity()
    await this.maybeBackgroundSync(identity, true)
  }

  private async maybeBackgroundSync(expectedIdentity: string, checkInterval = false): Promise<void> {
    if (this.flight || this.reauthRequired || this.now() < this.retryAt) return
    if (this.deps.getIdentity() !== expectedIdentity) return
    const active = this.ensureRuntime()
    const credential = await active.credentials.read().catch(() => null)
    if (!credential) return
    const config = active.store.readConfig()
    if (!config.enabled) return
    if (checkInterval) {
      const last = active.store.readLastSyncAt() ?? 0
      if (this.now() - last < config.autoSyncIntervalSeconds * 1000) return
    }
    await this.syncInternal(expectedIdentity, false)
  }

  private createClient(active: ActiveScopeRuntime, region: DidaRegion): DidaClient {
    return new DidaClient({
      region,
      fetchImpl: this.deps.fetchImpl,
      getAccessToken: async () => {
        const current = await active.credentials.read()
        if (!current) {
          throw new DidaApiError('unauthorized', 401, 'Missing Dida365 credentials')
        }
        if (
          current.authMode === 'oauth' &&
          current.expiresAt &&
          current.expiresAt - this.now() <= TOKEN_REFRESH_BUFFER_MS &&
          current.refreshToken
        ) {
          const refreshed = await refreshDidaOAuthToken({
            credential: current,
            fetchImpl: this.deps.fetchImpl,
            now: this.now
          })
          await active.credentials.write(refreshed)
          return refreshed.accessToken
        }
        return current.accessToken
      }
    })
  }

  async getStatus(scope: string): Promise<DidaSyncStatus> {
    this.deps.verifyScope(scope)
    const active = this.ensureRuntime()
    const credential = await active.credentials.read().catch(() => null)
    const config = active.store.readConfig()
    const pendingOAuth = this.oauth.pending
    const conflicts = active.store.listConflictViews()

    let phase: DidaSyncPhase = 'disconnected'
    if (pendingOAuth) {
      phase = 'authorizing'
    } else if (!credential) {
      phase = 'disconnected'
    } else if (this.flight) {
      phase = 'syncing'
    } else if (this.reauthRequired) {
      phase = 'reauth_required'
    } else if (!config.enabled) {
      phase = 'paused'
    } else if (this.lastError) {
      phase = 'error'
    } else {
      phase = 'idle'
    }

    return {
      identity: active.identity,
      connected: Boolean(credential),
      region: credential?.region ?? config.region,
      authMode: credential?.authMode ?? null,
      accountLabel: credential ? maskAccountLabel(credential) : null,
      phase,
      config,
      projects: active.store.readCachedProjects(),
      lastSyncAt: active.store.readLastSyncAt(),
      lastSyncSummary: active.store.readLastSyncSummary(),
      pendingOAuth,
      completedHistorySupported: active.store.readCompletedHistorySupported(),
      conflicts,
      error: this.lastError,
      errorCode: this.lastErrorCode
    }
  }

  async connectApiToken(request: DidaConnectApiTokenRequest): Promise<DidaSyncStatus> {
    this.deps.verifyScope(request.scope)
    const active = this.ensureRuntime()
    await this.oauth.cancel('replaced')

    // Validate token immediately against the target region before persisting.
    const probeClient = new DidaClient({
      region: request.region,
      fetchImpl: this.deps.fetchImpl,
      getAccessToken: async () => request.token
    })
    const projects = await probeClient.listProjects()
    this.deps.verifyScope(request.scope)

    const prevCred = await active.credentials.read().catch(() => null)
    const prevConfig = active.store.readConfig()
    if (prevCred && prevCred.region !== request.region) {
      active.store.clearAllSyncState()
    }
    const credential: StoredDidaCredential = {
      region: request.region,
      authMode: 'api-token',
      accessToken: request.token,
      updatedAt: this.now()
    }
    const nextConfig = didaSyncConfigSchema.parse({
      ...prevConfig,
      ...(request.config ?? {}),
      region: request.region,
      authMode: 'api-token',
      enabled: true
    })

    await active.credentials.write(credential)
    active.store.writeConfig(nextConfig)
    active.store.writeCachedProjects(
      projects.map(p => ({
        id: p.id,
        name: p.name,
        ...(p.color ? { color: p.color } : {}),
        ...(typeof p.closed === 'boolean' ? { closed: p.closed } : {}),
        ...(p.kind ? { kind: p.kind } : {})
      }))
    )
    this.reauthRequired = false
    this.lastError = null
    this.lastErrorCode = null
    this.retryAt = 0
    this.failures = 0
    this.deps.notifyStatusChanged(active.identity)

    await this.syncInternal(active.identity, true)
    return this.getStatus(request.scope)
  }

  async startOAuth(request: DidaStartOAuthRequest): Promise<DidaSyncStatus> {
    this.deps.verifyScope(request.scope)
    const active = this.ensureRuntime()
    this.lastError = null
    this.lastErrorCode = null
    this.oauthConfigPatch = request.config ?? null
    try {
      await this.oauth.start({
        region: request.region,
        clientId: request.clientId,
        clientSecret: request.clientSecret,
        redirectUri: request.redirectUri
      })
    } catch (error) {
      const classified = classifyError(error)
      this.lastError = classified.message
      this.lastErrorCode = classified.code
      throw error
    }
    this.deps.notifyStatusChanged(active.identity)
    return this.getStatus(request.scope)
  }

  async completeOAuthManual(request: DidaCompleteOAuthManualRequest): Promise<DidaSyncStatus> {
    this.deps.verifyScope(request.scope)
    await this.oauth.completeManual(request.flowId, request.codeOrUrl)
    return this.getStatus(request.scope)
  }

  async cancelOAuth(scope: string): Promise<DidaSyncStatus> {
    this.deps.verifyScope(scope)
    await this.oauth.cancel('user')
    return this.getStatus(scope)
  }

  async updateConfig(request: DidaUpdateConfigRequest): Promise<DidaSyncStatus> {
    this.deps.verifyScope(request.scope)
    const active = this.ensureRuntime()
    const current = active.store.readConfig()
    const next = didaSyncConfigSchema.parse({ ...current, ...request.patch })
    active.store.writeConfig(next)
    if (!next.enabled) {
      this.abort?.abort()
    } else {
      this.retryAt = 0
      this.lastError = null
      this.lastErrorCode = null
    }
    this.deps.notifyStatusChanged(active.identity)
    return this.getStatus(request.scope)
  }

  async refreshProjects(scope: string): Promise<DidaSyncStatus> {
    this.deps.verifyScope(scope)
    const active = this.ensureRuntime()
    const credential = await active.credentials.read()
    if (!credential) throw new Error('dida_not_connected')
    const client = this.createClient(active, credential.region)
    const projects = await client.listProjects()
    this.deps.verifyScope(scope)
    active.store.writeCachedProjects(
      projects.map(p => ({
        id: p.id,
        name: p.name,
        ...(p.color ? { color: p.color } : {}),
        ...(typeof p.closed === 'boolean' ? { closed: p.closed } : {}),
        ...(p.kind ? { kind: p.kind } : {})
      }))
    )
    this.deps.notifyStatusChanged(active.identity)
    return this.getStatus(scope)
  }

  async syncNow(scope: string): Promise<DidaSyncStatus> {
    this.deps.verifyScope(scope)
    const active = this.ensureRuntime()
    this.retryAt = 0
    this.lastError = null
    this.lastErrorCode = null
    await this.syncInternal(active.identity, true)
    return this.getStatus(scope)
  }

  async resolveConflict(request: DidaResolveConflictRequest): Promise<DidaSyncStatus> {
    this.deps.verifyScope(request.scope)
    const active = this.ensureRuntime()
    if (this.flight) await this.flight.catch(() => undefined)
    const credential = await active.credentials.read()
    if (!credential) throw new Error('dida_not_connected')
    const client = this.createClient(active, credential.region)
    const notebook = this.deps.resolveNotebook()
    const engine = new DidaSyncEngine(client, active.store, this.wrapNotebookForSuppression(notebook), this.now)
    await engine.resolveConflict(request.conflictId, request.keepLocal)
    this.deps.notifyStatusChanged(active.identity)
    return this.getStatus(request.scope)
  }

  async disconnect(scope: string): Promise<DidaSyncStatus> {
    this.deps.verifyScope(scope)
    const active = this.ensureRuntime()
    this.abort?.abort()
    await this.oauth.cancel('replaced')
    await this.flight?.catch(() => undefined)
    await active.credentials.clear()
    active.store.clearAllSyncState()
    const defaultCfg = defaultDidaSyncConfig(active.store.readConfig().region)
    active.store.writeConfig({ ...defaultCfg, enabled: false })
    this.reauthRequired = false
    this.lastError = null
    this.lastErrorCode = null
    this.retryAt = 0
    this.failures = 0
    this.deps.notifyStatusChanged(active.identity)
    return this.getStatus(scope)
  }

  private wrapNotebookForSuppression(notebook: DidaNotebookAdapter): DidaNotebookAdapter {
    return {
      ...notebook,
      applyPageMutation: async (days, mutate) => {
        this.suppressLocalTriggerUntil = this.now() + INTERNAL_WRITE_SUPPRESS_MS
        try {
          await notebook.applyPageMutation(days, mutate)
        } finally {
          this.suppressLocalTriggerUntil = this.now() + INTERNAL_WRITE_SUPPRESS_MS
        }
      },
      notifyPagesChanged: (days) => {
        this.suppressLocalTriggerUntil = this.now() + INTERNAL_WRITE_SUPPRESS_MS
        notebook.notifyPagesChanged(days)
      },
      notifyOrganizationChanged: () => {
        this.suppressLocalTriggerUntil = this.now() + INTERNAL_WRITE_SUPPRESS_MS
        notebook.notifyOrganizationChanged()
      }
    }
  }

  private syncInternal(expectedIdentity: string, force: boolean): Promise<void> {
    if (this.flight) return this.flight
    const active = this.ensureRuntime()
    if (active.identity !== expectedIdentity) return Promise.resolve()

    const control = new AbortController()
    this.abort = control
    const run = async (): Promise<void> => {
      const credential = await active.credentials.read()
      if (!credential) return
      const config = active.store.readConfig()
      if (!force && !config.enabled) return

      this.deps.notifyStatusChanged(expectedIdentity)
      const client = this.createClient(active, credential.region)
      const notebook = this.deps.resolveNotebook()
      const engine = new DidaSyncEngine(
        client,
        active.store,
        this.wrapNotebookForSuppression(notebook),
        this.now
      )
      await engine.sync(control.signal)
      this.lastError = null
      this.lastErrorCode = null
      this.reauthRequired = false
      this.failures = 0
      this.retryAt = 0
    }

    this.flight = run()
      .catch(error => {
        if (control.signal.aborted || this.deps.getIdentity() !== expectedIdentity) return
        const classified = classifyError(error)
        this.lastError = classified.message
        this.lastErrorCode = classified.code
        this.reauthRequired = classified.reauth
        this.failures = Math.min(6, this.failures + 1)
        const backoff = Math.min(300_000, 5_000 * 2 ** this.failures)
        this.retryAt = this.now() + Math.max(classified.retryAfterMs ?? 0, backoff)
      })
      .finally(() => {
        if (this.abort === control) this.abort = null
        this.flight = null
        this.deps.notifyStatusChanged(expectedIdentity)
      })

    return this.flight
  }
}

export function buildDidaEditRequest(days: readonly string[]): { id: string; fingerprint: string } {
  const id = createHash('sha256').update(`dida:${Date.now()}:${Math.random()}`).digest('hex')
  const fingerprint = createHash('sha256').update(JSON.stringify(['dida', ...days])).digest('hex')
  return { id, fingerprint }
}

export function didaDeveloperPortalUrl(region: DidaRegion): string {
  return getDidaRegionEndpoints(region).developerPortalUrl
}
