import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { getProviderCatalogPreset, type ProviderCatalogPreset } from '@kun/provider-catalog'
import {
  ModelConnectionOAuthStartRequestSchema,
  ModelConnectionOAuthStatusSchema,
  type ModelConnectionOAuthStartRequest,
  type ModelConnectionOAuthStatus
} from '../contracts/model-connections.js'
import type { ModelConnectionRegistry } from './model-connection-registry.js'
import type { ClaudeConnectionService } from './claude-connection-service.js'
import { createProxyFetch } from '../adapters/model/proxy-fetch.js'
import { resolveRegistryProfileProxyUrl } from './model-connection-registry-proxy.js'

const CHATGPT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const CHATGPT_ISSUER = 'https://auth.openai.com'
const CHATGPT_DEVICE_CALLBACK = `${CHATGPT_ISSUER}/deviceauth/callback`
const GROK_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
const GROK_ISSUER = 'https://auth.x.ai'
const GROK_CLIENT_VERSION = '0.2.106'
const SESSION_TTL_MS = 10 * 60 * 1000
const TERMINAL_SESSION_TTL_MS = 5 * 60 * 1000
const MAX_RETAINED_TERMINAL_SESSIONS = 32
const MAX_OAUTH_RESPONSE_BYTES = 1024 * 1024
const CALLBACK_HEADERS = {
  'content-type': 'text/plain; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'"
} as const
const GROK_SCOPES = [
  'openid', 'profile', 'email', 'offline_access', 'grok-cli:access', 'api:access',
  'conversations:read', 'conversations:write', 'workspaces:read', 'workspaces:write'
].join(' ')

type OAuthCredentials = {
  kind: 'codex-oauth' | 'grok-oauth'
  accessToken: string
  refreshToken: string
  expiresAt: number
  accountId?: string
  email?: string
  userId?: string
  issuer?: string
  clientId?: string
}

type OAuthSession = {
  id: string
  input: ModelConnectionOAuthStartRequest
  status: ModelConnectionOAuthStatus['status']
  url?: string
  userCode?: string
  interval?: number
  expiresAt: number
  finishedAt?: number
  message?: string
  deviceCode?: string
  credentials?: OAuthCredentials
  claudeToken?: string
  abort?: AbortController
  snapshot?: ModelConnectionOAuthStatus['snapshot']
  server?: Server
  grok?: { tokenEndpoint: string; redirectUri: string; verifier: string; state: string; consumed: boolean; exchanging: boolean }
  commitPromise?: Promise<void>
  fetch?: typeof fetch
}

/** Runtime-owned OAuth coordinator. Tokens never cross the HTTP boundary. */
export class ModelConnectionOAuthService {
  private readonly sessions = new Map<string, OAuthSession>()

  constructor(private readonly options: {
    registry: ModelConnectionRegistry
    claude?: ClaudeConnectionService
    fetch?: typeof fetch
    now?: () => number
  }) {}

  async start(raw: unknown): Promise<ModelConnectionOAuthStatus> {
    const input = ModelConnectionOAuthStartRequestSchema.parse(raw)
    await this.options.registry.assertRevision(input.expectedRevision)
    this.expireSessions()
    if (input.provider === 'chatgpt') return this.startChatGpt(input)
    if (input.provider === 'grok') return this.startGrok(input)
    return this.startClaude(input)
  }

  async status(sessionId: string): Promise<ModelConnectionOAuthStatus> {
    const session = this.requireSession(sessionId)
    if (session.status !== 'pending') return project(session)
    if (session.commitPromise) {
      await session.commitPromise
      return project(session)
    }
    if (this.now() >= session.expiresAt) {
      this.finish(session, 'failed', 'OAuth session expired.')
      return project(session)
    }
    if (session.input.provider === 'chatgpt' && !session.credentials) {
      await this.pollChatGpt(session)
    }
    if (session.credentials || session.claudeToken || session.commitPromise) await this.commit(session)
    return project(session)
  }

  async submit(sessionId: string, code: string): Promise<ModelConnectionOAuthStatus> {
    const session = this.requireSession(sessionId)
    if (session.status === 'pending' && this.now() >= session.expiresAt) {
      this.finish(session, 'failed', 'OAuth session expired.')
      throw new Error('OAuth session expired.')
    }
    if (
      session.input.provider !== 'grok' ||
      !session.grok ||
      session.status !== 'pending' ||
      session.grok.consumed ||
      session.grok.exchanging
    ) {
      throw new Error('Grok OAuth session is not accepting an authorization code')
    }
    const parsed = parsePastedCode(code)
    if (parsed.isCallbackUrl) {
      if (!parsed.state || !timingSafeTextEqual(parsed.state, session.grok.state)) {
        throw new Error('OAuth state mismatch')
      }
    } else if (parsed.state !== undefined && !timingSafeTextEqual(parsed.state, session.grok.state)) {
      throw new Error('OAuth state mismatch')
    }
    const grok = session.grok
    grok.exchanging = true
    let credentials: OAuthCredentials
    try {
      credentials = await this.exchangeGrok(grok, parsed.code, session.fetch)
    } catch (error) {
      grok.exchanging = false
      throw error
    }
    grok.exchanging = false
    grok.consumed = true
    if (session.status === 'pending') {
      session.credentials = credentials
      await this.commit(session)
    }
    return project(session)
  }

  cancel(sessionId: string): ModelConnectionOAuthStatus {
    const session = this.requireSession(sessionId)
    if (session.status === 'pending') this.finish(session, 'cancelled', 'OAuth login cancelled.')
    return project(session)
  }

  close(): void {
    for (const session of this.sessions.values()) {
      if (session.status === 'pending') {
        this.finish(session, 'cancelled', 'OAuth login cancelled.')
      } else {
        session.abort?.abort()
        session.server?.close()
      }
    }
    this.sessions.clear()
  }

  async claudeSdkStatus() {
    if (!this.options.claude) throw new Error('Claude SDK installer is unavailable')
    return this.options.claude.status()
  }

  async installClaudeSdk() {
    if (!this.options.claude) throw new Error('Claude SDK installer is unavailable')
    return this.options.claude.install()
  }

  private async startClaude(input: ModelConnectionOAuthStartRequest): Promise<ModelConnectionOAuthStatus> {
    if (!this.options.claude) throw new Error('Claude SDK installer is unavailable')
    const sdk = await this.options.claude.status()
    if (!sdk.installed) throw new Error('Claude Code is not installed')
    const session = this.createSession(input, {
      message: 'Claude Code opened the browser login flow.',
      abort: new AbortController()
    })
    void this.options.claude.setupToken(10 * 60 * 1000, session.abort?.signal).then(
      (token) => {
        if (session.status !== 'pending') return
        session.claudeToken = token
        session.message = undefined
      },
      (error) => this.finish(session, 'failed', safeError(error))
    )
    return project(session)
  }

  private async startChatGpt(input: ModelConnectionOAuthStartRequest): Promise<ModelConnectionOAuthStatus> {
    const fetcher = await this.fetchFor(input, 'codex')
    const data = await postJson(fetcher, `${CHATGPT_ISSUER}/api/accounts/deviceauth/usercode`, {
      client_id: CHATGPT_CLIENT_ID
    })
    const deviceCode = stringValue(data.device_auth_id)
    const userCode = stringValue(data.user_code)
    if (!deviceCode || !userCode) throw new Error('ChatGPT device authorization returned incomplete data')
    const session = this.createSession(input, {
      url: `${CHATGPT_ISSUER}/codex/device`,
      userCode,
      interval: Math.max(1, Number(data.interval) || 5),
      deviceCode,
      fetch: fetcher
    })
    return project(session)
  }

  private async pollChatGpt(session: OAuthSession): Promise<void> {
    const fetcher = session.fetch ?? this.fetch
    const response = await fetcher(`${CHATGPT_ISSUER}/api/accounts/deviceauth/token`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ device_auth_id: session.deviceCode, user_code: session.userCode }),
      signal: AbortSignal.timeout(15_000)
    })
    if (response.status === 403 || response.status === 404) {
      await response.body?.cancel().catch(() => undefined)
      return
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`ChatGPT device authorization failed with HTTP ${response.status}`)
    }
    const authorization = await jsonObject(response)
    const authorizationCode = stringValue(authorization.authorization_code)
    const verifier = stringValue(authorization.code_verifier)
    if (!authorizationCode || !verifier) throw new Error('ChatGPT authorization response is incomplete')
    const tokens = await postForm(fetcher, `${CHATGPT_ISSUER}/oauth/token`, {
      grant_type: 'authorization_code', code: authorizationCode,
      redirect_uri: CHATGPT_DEVICE_CALLBACK, client_id: CHATGPT_CLIENT_ID, code_verifier: verifier
    })
    const accessToken = stringValue(tokens.access_token)
    const refreshToken = stringValue(tokens.refresh_token)
    const accountId = tokenClaim(tokens.id_token, accessToken, 'account')
    if (!accessToken || !refreshToken || !accountId) throw new Error('ChatGPT token exchange is incomplete')
    if (session.status !== 'pending') return
    session.credentials = {
      kind: 'codex-oauth', accessToken, refreshToken,
      expiresAt: this.now() + (Number(tokens.expires_in) || 3600) * 1000,
      accountId,
      userId: tokenClaim(tokens.id_token, accessToken, 'subject'),
      email: tokenClaim(tokens.id_token, accessToken, 'email')
    }
  }

  private async startGrok(input: ModelConnectionOAuthStartRequest): Promise<ModelConnectionOAuthStatus> {
    const fetcher = await this.fetchFor(input, 'grok-subscription')
    const discovery = await getJson(fetcher, `${GROK_ISSUER}/.well-known/openid-configuration`)
    const authorizationEndpoint = assertGrokEndpoint(
      stringValue(discovery.authorization_endpoint),
      'authorization_endpoint'
    )
    const tokenEndpoint = assertGrokEndpoint(
      stringValue(discovery.token_endpoint),
      'token_endpoint'
    )
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = randomBytes(32).toString('base64url')
    const nonce = randomBytes(16).toString('base64url')
    const session = this.createSession(input, { fetch: fetcher })
    const server = createServer((request, response) => {
      if (request.method !== 'GET') {
        response.writeHead(405, CALLBACK_HEADERS).end('Method not allowed.')
        return
      }
      const grok = session.grok
      if (!grok) {
        response.writeHead(503, CALLBACK_HEADERS).end('OAuth callback not ready.')
        return
      }
      const expectedHost = new URL(grok.redirectUri).host.toLowerCase()
      const requestHost = request.headers.host?.trim().toLowerCase()
      if (!requestHost || requestHost !== expectedHost) {
        response.writeHead(400, CALLBACK_HEADERS).end('Invalid host.')
        return
      }
      let url: URL
      try {
        url = new URL(request.url ?? '/', `http://${expectedHost}`)
      } catch {
        response.writeHead(400, CALLBACK_HEADERS).end('Invalid OAuth callback.')
        return
      }
      if (url.pathname !== '/callback') {
        response.writeHead(404, CALLBACK_HEADERS).end('Not found')
        return
      }
      if (session.status !== 'pending' || this.now() >= session.expiresAt) {
        if (session.status === 'pending' && this.now() >= session.expiresAt) {
          this.finish(session, 'failed', 'OAuth session expired.')
        }
        response.writeHead(410, CALLBACK_HEADERS).end('OAuth session expired.')
        return
      }
      const code = url.searchParams.get('code')
      const returnedState = url.searchParams.get('state')
      if (!code || !returnedState || !timingSafeTextEqual(returnedState, grok.state)) {
        response.writeHead(400, CALLBACK_HEADERS).end('Invalid OAuth callback.')
        return
      }
      if (grok.consumed || grok.exchanging) {
        response.writeHead(409, CALLBACK_HEADERS).end('OAuth callback already used.')
        return
      }
      grok.exchanging = true
      grok.consumed = true
      void this.exchangeGrok(grok, code, session.fetch).then((credentials) => {
        grok.exchanging = false
        if (session.status !== 'pending') {
          response.writeHead(410, CALLBACK_HEADERS).end('OAuth session is no longer active.')
          return
        }
        session.credentials = credentials
        response.writeHead(200, CALLBACK_HEADERS)
          .end('Kun connected to Grok. You can close this page and return to the terminal.')
      }, (error) => {
        grok.exchanging = false
        if (session.status === 'pending') {
          this.finish(session, 'failed', safeError(error))
        }
        response.writeHead(400, CALLBACK_HEADERS).end('Grok login failed.')
      })
    })
    let port: number
    try {
      port = await listenLoopback(server)
    } catch (error) {
      this.sessions.delete(session.id)
      throw error
    }
    const redirectUri = `http://127.0.0.1:${port}/callback`
    session.server = server
    session.grok = { tokenEndpoint, redirectUri, verifier, state, consumed: false, exchanging: false }
    const params = new URLSearchParams({
      response_type: 'code', client_id: GROK_CLIENT_ID, redirect_uri: redirectUri,
      scope: GROK_SCOPES, code_challenge: challenge, code_challenge_method: 'S256',
      state, nonce, referrer: 'kun'
    })
    session.url = `${authorizationEndpoint}${authorizationEndpoint.includes('?') ? '&' : '?'}${params}`
    return project(session)
  }

  private async exchangeGrok(
    session: { tokenEndpoint: string; redirectUri: string; verifier: string },
    code: string,
    fetcher?: typeof fetch
  ): Promise<OAuthCredentials> {
    const tokens = await postForm(fetcher ?? this.fetch, session.tokenEndpoint, {
      grant_type: 'authorization_code', code, redirect_uri: session.redirectUri,
      client_id: GROK_CLIENT_ID, code_verifier: session.verifier
    }, { 'x-grok-client-version': GROK_CLIENT_VERSION })
    const accessToken = stringValue(tokens.access_token)
    const refreshToken = stringValue(tokens.refresh_token)
    if (!accessToken || !refreshToken) throw new Error('Grok token exchange is incomplete')
    return {
      kind: 'grok-oauth', accessToken, refreshToken,
      expiresAt: this.now() + (Number(tokens.expires_in) || 30 * 24 * 60 * 60) * 1000,
      email: tokenClaim(tokens.id_token, accessToken, 'email'),
      userId: tokenClaim(tokens.id_token, accessToken, 'subject'),
      issuer: GROK_ISSUER,
      clientId: GROK_CLIENT_ID
    }
  }

  private async commit(session: OAuthSession): Promise<void> {
    if (session.commitPromise) return session.commitPromise
    if ((!session.credentials && !session.claudeToken) || session.status !== 'pending') return
    const run = this.commitOnce(session).finally(() => {
      session.commitPromise = undefined
    })
    session.commitPromise = run
    return run
  }

  private async commitOnce(session: OAuthSession): Promise<void> {
    if ((!session.credentials && !session.claudeToken) || session.status !== 'pending') return
    try {
      if (session.input.provider === 'claude') {
        const preset = requireCatalogPreset('claude-subscription')
        session.snapshot = await this.options.registry.connectAuthenticated({
          expectedRevision: session.input.expectedRevision,
          id: preset.id,
          name: preset.name,
          presetSource: preset.id,
          kind: preset.kind,
          authType: preset.authType,
          ...(preset.baseUrl ? { baseUrl: preset.baseUrl } : {}),
          endpointFormat: preset.endpointFormat,
          useProxy: session.input.useProxy,
          credential: session.claudeToken,
          models: [...preset.models],
          selectedModel: catalogModel(preset, session.input.model),
          select: session.input.select
        })
        this.finish(session, 'connected')
        return
      }
      const chatGpt = session.input.provider === 'chatgpt'
      const preset = requireCatalogPreset(chatGpt ? 'codex' : 'grok-subscription')
      session.snapshot = await this.options.registry.connectAuthenticated({
        expectedRevision: session.input.expectedRevision,
        id: preset.id,
        name: preset.name,
        presetSource: preset.id,
        kind: preset.kind,
        authType: preset.authType,
        ...(preset.baseUrl ? { baseUrl: preset.baseUrl } : {}),
        endpointFormat: preset.endpointFormat,
        useProxy: session.input.useProxy,
        credential: JSON.stringify(session.credentials),
        models: [...preset.models],
        selectedModel: catalogModel(preset, session.input.model),
        select: session.input.select
      })
      this.finish(session, 'connected')
    } catch (error) {
      this.finish(session, 'failed', safeError(error))
    }
  }

  private createSession(
    input: ModelConnectionOAuthStartRequest,
    extra: Partial<OAuthSession> = {}
  ): OAuthSession {
    const session: OAuthSession = {
      id: randomUUID(), input, status: 'pending', expiresAt: this.now() + SESSION_TTL_MS, ...extra
    }
    this.sessions.set(session.id, session)
    return session
  }

  private finish(session: OAuthSession, status: OAuthSession['status'], message?: string): void {
    if (session.status !== 'pending') return
    session.status = status
    session.finishedAt = this.now()
    session.message = message
    session.credentials = undefined
    session.claudeToken = undefined
    session.abort?.abort()
    session.abort = undefined
    session.server?.close()
    session.server = undefined
  }

  private requireSession(id: string): OAuthSession {
    const session = this.sessions.get(id)
    if (!session) throw new Error('OAuth session not found')
    return session
  }

  private async fetchFor(input: ModelConnectionOAuthStartRequest, providerId: string): Promise<typeof fetch> {
    const snapshot = await this.options.registry.snapshot()
    const proxyUrl = resolveRegistryProfileProxyUrl(
      { proxy: snapshot.proxy },
      { id: providerId, kind: 'http', useProxy: input.useProxy }
    )
    return createProxyFetch(proxyUrl) ?? this.fetch
  }

  private expireSessions(): void {
    const now = this.now()
    const terminalIds: string[] = []
    for (const [id, session] of this.sessions.entries()) {
      if (session.status === 'pending') {
        if (now >= session.expiresAt) {
          this.finish(session, 'failed', 'OAuth session expired.')
          this.sessions.delete(id)
        }
        continue
      }
      const expired = now >= session.expiresAt ||
        (session.finishedAt !== undefined && now - session.finishedAt >= TERMINAL_SESSION_TTL_MS)
      if (expired) {
        this.sessions.delete(id)
      } else {
        terminalIds.push(id)
      }
    }
    const overflow = terminalIds.length - MAX_RETAINED_TERMINAL_SESSIONS
    for (let index = 0; index < overflow; index += 1) {
      this.sessions.delete(terminalIds[index]!)
    }
  }

  private get fetch(): typeof fetch { return this.options.fetch ?? fetch }
  private now(): number { return this.options.now?.() ?? Date.now() }
}

function requireCatalogPreset(id: string): ProviderCatalogPreset {
  const preset = getProviderCatalogPreset(id)
  if (!preset) throw new Error(`OAuth provider preset is unavailable: ${id}`)
  return preset
}

function catalogModel(preset: ProviderCatalogPreset, requested: string | undefined): string {
  if (requested && preset.models.includes(requested)) return requested
  const fallback = preset.models[0]
  if (!fallback) throw new Error(`OAuth provider has no models: ${preset.id}`)
  return fallback
}

function project(session: OAuthSession): ModelConnectionOAuthStatus {
  return ModelConnectionOAuthStatusSchema.parse({
    sessionId: session.id,
    provider: session.input.provider,
    status: session.status,
    url: session.url,
    userCode: session.userCode,
    interval: session.interval,
    expiresAt: new Date(session.expiresAt).toISOString(),
    message: session.message,
    snapshot: session.snapshot
  })
}

async function listenLoopback(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address === 'string') reject(new Error('Unable to bind OAuth callback'))
      else resolve(address.port)
    })
  })
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`OAuth request failed with HTTP ${response.status}`)
  }
  return jsonObject(response)
}

async function postJson(fetchImpl: typeof fetch, url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`OAuth request failed with HTTP ${response.status}`)
  }
  return jsonObject(response)
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  body: Record<string, string>,
  headers: Record<string, string> = {}
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`OAuth token exchange failed with HTTP ${response.status}`)
  }
  return jsonObject(response)
}

async function jsonObject(response: Response): Promise<Record<string, unknown>> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_OAUTH_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('OAuth response exceeds maximum allowed size')
  }
  if (!response.body) throw new Error('OAuth response was not an object')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > MAX_OAUTH_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new Error('OAuth response exceeds maximum allowed size')
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const value = JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OAuth response was not an object')
  return value as Record<string, unknown>
}

function assertGrokEndpoint(raw: string | undefined, label: string): string {
  if (!raw) throw new Error('Grok OIDC discovery is incomplete')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`Grok OIDC ${label} is invalid`)
  }
  if (url.protocol !== 'https:' || url.origin !== GROK_ISSUER || url.username || url.password || url.hash) {
    throw new Error(`Grok OIDC ${label} must use ${GROK_ISSUER}`)
  }
  return url.toString()
}

function timingSafeTextEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8')
  const rightBytes = Buffer.from(right, 'utf8')
  if (leftBytes.byteLength !== rightBytes.byteLength) return false
  return timingSafeEqual(leftBytes, rightBytes)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function tokenClaim(idToken: unknown, accessToken: string | undefined, kind: 'account' | 'email' | 'subject'): string | undefined {
  for (const token of [stringValue(idToken), accessToken]) {
    const claims = decodeJwt(token)
    if (!claims) continue
    if (kind !== 'account') {
      const value = stringValue(kind === 'email' ? claims.email : claims.sub)
      if (value) return value
      continue
    }
    const direct = stringValue(claims.chatgpt_account_id)
    if (direct) return direct
    const auth = claims['https://api.openai.com/auth']
    if (auth && typeof auth === 'object') {
      const nested = stringValue((auth as Record<string, unknown>).chatgpt_account_id)
      if (nested) return nested
    }
  }
  return undefined
}

function decodeJwt(token: string | undefined): Record<string, unknown> | undefined {
  const part = token?.split('.')[1]
  if (!part) return undefined
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown> }
  catch { return undefined }
}

function parsePastedCode(value: string): { code: string; state?: string; isCallbackUrl: boolean } {
  const trimmed = value.trim()
  if (trimmed.includes('://') || trimmed.includes('?')) {
    let url: URL
    try {
      url = trimmed.includes('://')
        ? new URL(trimmed)
        : new URL(trimmed.startsWith('?') || trimmed.startsWith('/') ? trimmed : `/${trimmed}`, 'http://127.0.0.1')
    } catch {
      throw new Error('Callback URL is invalid')
    }
    const code = url.searchParams.get('code')
    if (!code) throw new Error('Callback URL does not contain an authorization code')
    return { code, state: url.searchParams.get('state') ?? undefined, isCallbackUrl: true }
  }
  if (!trimmed) throw new Error('Authorization code is required')
  return { code: trimmed, isCallbackUrl: false }
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
