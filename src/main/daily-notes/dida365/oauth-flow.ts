import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { DidaPendingOAuthView, DidaRegion } from '../../../shared/daily-notes-dida365'
import {
  DIDA_OAUTH_SCOPES,
  DIDA_OAUTH_TIMEOUT_MS,
  DIDA_REQUEST_TIMEOUT_MS,
  getDidaRegionEndpoints,
  parseLoopbackRedirectUri
} from './config'
import type { StoredDidaCredential } from './credential-store'

type TokenResponsePayload = {
  access_token?: string
  refresh_token?: string
  token_type?: string
  expires_in?: number
  scope?: string
  error?: string
  error_description?: string
}

type ActiveOAuthSession = {
  flowId: string
  region: DidaRegion
  clientId: string
  clientSecret: string
  redirectUri: string
  pathname: string
  state: string
  authUrl: string
  expiresAt: number
  server: Server
  timer: ReturnType<typeof setTimeout>
  exchanging: boolean
  settled: boolean
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function callbackPage(success: boolean, region: DidaRegion, detail: string): string {
  const brand = region === 'dida365' ? '滴答清单' : 'TickTick'
  const title = success ? `${brand}已授权` : `${brand}授权未完成`
  const color = success ? '#128a4a' : '#d6493f'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Kun · ${escapeHtml(brand)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fcfcfd;font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#20242d}
.box{max-width:420px;background:#fff;border:1px solid #e7e9ee;border-radius:16px;padding:28px 32px;text-align:center;box-shadow:0 18px 48px rgba(32,55,90,.08)}
.dot{width:36px;height:36px;border-radius:50%;margin:0 auto 12px;display:grid;place-items:center;color:#fff;font-weight:700;background:${color}}
p{margin:6px 0 0;color:#687083;font-size:13px}</style></head>
<body><div class="box"><div class="dot">${success ? '✓' : '!'}</div><b>${escapeHtml(title)}</b><p>${escapeHtml(detail)}</p></div></body></html>`
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(html)
}

export function extractAuthorizationCode(codeOrUrl: string, expectedState?: string): string {
  const trimmed = codeOrUrl.trim()
  if (!trimmed) throw new Error('missing_auth_code')
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed)
    const error = parsed.searchParams.get('error')
    if (error) throw new Error(`oauth_denied:${error}`)
    if (expectedState) {
      const supplied = parsed.searchParams.get('state') ?? ''
      if (
        supplied &&
        (Buffer.byteLength(supplied) !== Buffer.byteLength(expectedState) ||
          !timingSafeEqual(Buffer.from(supplied), Buffer.from(expectedState)))
      ) {
        throw new Error('oauth_state_mismatch')
      }
    }
    const code = parsed.searchParams.get('code')?.trim()
    if (!code) throw new Error('missing_auth_code')
    return code
  }
  return trimmed
}

export async function exchangeDidaOAuthCode(params: {
  region: DidaRegion
  clientId: string
  clientSecret: string
  code: string
  redirectUri: string
  fetchImpl?: typeof fetch
  now?: () => number
}): Promise<StoredDidaCredential> {
  const endpoints = getDidaRegionEndpoints(params.region)
  const fetcher = params.fetchImpl ?? fetch
  const now = params.now ?? Date.now
  const basic = Buffer.from(`${params.clientId}:${params.clientSecret}`, 'utf8').toString('base64')
  const body = new URLSearchParams({
    code: params.code,
    grant_type: 'authorization_code',
    scope: DIDA_OAUTH_SCOPES,
    redirect_uri: params.redirectUri
  })
  const response = await fetcher(endpoints.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: body.toString(),
    signal: AbortSignal.timeout(DIDA_REQUEST_TIMEOUT_MS)
  })
  const payload = (await response.json().catch(() => ({}))) as TokenResponsePayload
  if (!response.ok || !payload.access_token) {
    const detail = payload.error_description || payload.error || `HTTP ${response.status}`
    throw new Error(`oauth_token_exchange_failed:${detail}`)
  }
  const expiresAt =
    typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
      ? now() + payload.expires_in * 1000
      : undefined
  return {
    region: params.region,
    authMode: 'oauth',
    accessToken: payload.access_token,
    ...(payload.refresh_token ? { refreshToken: payload.refresh_token } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    redirectUri: params.redirectUri,
    scope: payload.scope ?? DIDA_OAUTH_SCOPES,
    updatedAt: now()
  }
}

export async function refreshDidaOAuthToken(params: {
  credential: StoredDidaCredential
  fetchImpl?: typeof fetch
  now?: () => number
}): Promise<StoredDidaCredential> {
  const { credential } = params
  if (
    credential.authMode !== 'oauth' ||
    !credential.refreshToken ||
    !credential.clientId ||
    !credential.clientSecret
  ) {
    throw new Error('oauth_refresh_unavailable')
  }
  const endpoints = getDidaRegionEndpoints(credential.region)
  const fetcher = params.fetchImpl ?? fetch
  const now = params.now ?? Date.now
  const basic = Buffer.from(`${credential.clientId}:${credential.clientSecret}`, 'utf8').toString('base64')
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: credential.refreshToken,
    scope: credential.scope ?? DIDA_OAUTH_SCOPES
  })
  const response = await fetcher(endpoints.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: body.toString(),
    signal: AbortSignal.timeout(DIDA_REQUEST_TIMEOUT_MS)
  })
  const payload = (await response.json().catch(() => ({}))) as TokenResponsePayload
  if (!response.ok || !payload.access_token) {
    const detail = payload.error_description || payload.error || `HTTP ${response.status}`
    throw new Error(`oauth_refresh_failed:${detail}`)
  }
  const expiresAt =
    typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
      ? now() + payload.expires_in * 1000
      : undefined
  return {
    ...credential,
    accessToken: payload.access_token,
    // Always persist rotated single-use refresh tokens when returned.
    refreshToken: payload.refresh_token ?? credential.refreshToken,
    ...(expiresAt ? { expiresAt } : {}),
    scope: payload.scope ?? credential.scope,
    updatedAt: now()
  }
}

export class DidaOAuthCoordinator {
  private current: ActiveOAuthSession | null = null

  constructor(
    private readonly handlers: {
      openExternal: (url: string) => Promise<void>
      onAuthorized: (credential: StoredDidaCredential, flowId: string) => Promise<void>
      onFailed: (flowId: string, kind: 'cancelled' | 'timeout' | 'error', message: string) => void
      fetchImpl?: typeof fetch
      createServerImpl?: typeof createServer
      now?: () => number
      timeoutMs?: number
    }
  ) {}

  get pending(): DidaPendingOAuthView | null {
    if (!this.current || this.current.settled) return null
    return {
      flowId: this.current.flowId,
      region: this.current.region,
      authUrl: this.current.authUrl,
      redirectUri: this.current.redirectUri,
      expiresAt: this.current.expiresAt
    }
  }

  async start(input: {
    region: DidaRegion
    clientId: string
    clientSecret: string
    redirectUri?: string
  }): Promise<DidaPendingOAuthView> {
    await this.cancel('replaced')
    const now = this.handlers.now ?? Date.now
    const parsedRedirect = parseLoopbackRedirectUri(input.redirectUri)
    const flowId = randomUUID()
    const state = randomBytes(24).toString('base64url')
    const timeoutMs = this.handlers.timeoutMs ?? DIDA_OAUTH_TIMEOUT_MS

    const serverFactory = this.handlers.createServerImpl ?? createServer
    const server = serverFactory({ maxHeaderSize: 8192 }, (req, res) => {
      void this.handleCallback(req, res)
    })
    server.requestTimeout = 10_000
    server.headersTimeout = 10_000

    await new Promise<void>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.close()
        if (error.code === 'EADDRINUSE') reject(new Error(`oauth_port_busy:${parsedRedirect.port}`))
        else reject(error)
      }
      server.once('error', onError)
      server.listen({ host: parsedRedirect.host, port: parsedRedirect.port, exclusive: true }, () => {
        server.off('error', onError)
        resolve()
      })
    })

    const endpoints = getDidaRegionEndpoints(input.region)
    const query = new URLSearchParams({
      client_id: input.clientId,
      scope: DIDA_OAUTH_SCOPES,
      response_type: 'code',
      redirect_uri: parsedRedirect.redirectUri,
      state
    })
    const authUrl = `${endpoints.authorizeUrl}?${query.toString()}`
    const expiresAt = now() + timeoutMs

    const timer = setTimeout(() => {
      if (!this.current || this.current.flowId !== flowId || this.current.settled) return
      this.cleanupSession(this.current)
      this.handlers.onFailed(flowId, 'timeout', 'OAuth 授权超时，请重新发起授权。')
    }, timeoutMs)
    timer.unref()

    this.current = {
      flowId,
      region: input.region,
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      redirectUri: parsedRedirect.redirectUri,
      pathname: parsedRedirect.pathname,
      state,
      authUrl,
      expiresAt,
      server,
      timer,
      exchanging: false,
      settled: false
    }

    await this.handlers.openExternal(authUrl).catch(() => {
      // Users can still copy the authorization URL and paste the callback manually.
    })

    return this.pending!
  }

  async completeManual(flowId: string, codeOrUrl: string): Promise<StoredDidaCredential> {
    const session = this.current
    if (!session || session.settled || session.exchanging || session.flowId !== flowId) {
      throw new Error('oauth_flow_not_active')
    }
    const code = extractAuthorizationCode(codeOrUrl, session.state)
    session.exchanging = true
    try {
      const credential = await exchangeDidaOAuthCode({
        region: session.region,
        clientId: session.clientId,
        clientSecret: session.clientSecret,
        code,
        redirectUri: session.redirectUri,
        fetchImpl: this.handlers.fetchImpl,
        now: this.handlers.now
      })
      this.cleanupSession(session)
      await this.handlers.onAuthorized(credential, session.flowId)
      return credential
    } catch (error) {
      session.exchanging = false
      throw error
    }
  }

  async cancel(reason: 'user' | 'replaced' | 'scope_changed' = 'user'): Promise<void> {
    const session = this.current
    if (!session || session.settled) return
    this.cleanupSession(session)
    if (reason === 'user') {
      this.handlers.onFailed(session.flowId, 'cancelled', '已取消授权。')
    }
  }

  private async handleCallback(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const session = this.current
    if (!session || session.settled) {
      sendHtml(res, 410, callbackPage(false, 'dida365', '授权会话已结束，请返回 Kun 重试。'))
      return
    }
    if (req.method !== 'GET' || !req.url || req.url.length > 4096) {
      sendHtml(res, 400, callbackPage(false, session.region, '无效的回调请求。'))
      return
    }
    let parsed: URL
    try {
      parsed = new URL(req.url, session.redirectUri)
    } catch {
      sendHtml(res, 400, callbackPage(false, session.region, '无法解析回调地址。'))
      return
    }
    if (parsed.pathname !== session.pathname) {
      sendHtml(res, 404, callbackPage(false, session.region, '回调路径不匹配。'))
      return
    }
    const suppliedState = parsed.searchParams.get('state') ?? ''
    if (
      Buffer.byteLength(suppliedState) !== Buffer.byteLength(session.state) ||
      !timingSafeEqual(Buffer.from(suppliedState), Buffer.from(session.state))
    ) {
      sendHtml(res, 400, callbackPage(false, session.region, '安全状态校验失败，请重新发起授权。'))
      return
    }
    const error = parsed.searchParams.get('error')
    if (error) {
      this.cleanupSession(session)
      sendHtml(res, 200, callbackPage(false, session.region, '你已取消授权，可以关闭此页面。'))
      this.handlers.onFailed(session.flowId, 'cancelled', `授权被拒绝：${error}`)
      return
    }
    const code = parsed.searchParams.get('code')?.trim()
    if (!code) {
      sendHtml(res, 400, callbackPage(false, session.region, '回调中缺少授权码 code。'))
      return
    }
    if (session.exchanging) {
      sendHtml(res, 409, callbackPage(false, session.region, '正在处理授权回调，请稍候。'))
      return
    }
    session.exchanging = true
    try {
      const credential = await exchangeDidaOAuthCode({
        region: session.region,
        clientId: session.clientId,
        clientSecret: session.clientSecret,
        code,
        redirectUri: session.redirectUri,
        fetchImpl: this.handlers.fetchImpl,
        now: this.handlers.now
      })
      // Detach pending state before onAuthorized notifies UI so status leaves 'authorizing' immediately,
      // while deferring HTTP server shutdown until after the browser receives the HTML response.
      this.detachSession(session)
      await this.handlers.onAuthorized(credential, session.flowId)
      sendHtml(res, 200, callbackPage(true, session.region, '授权成功！你可以关闭此页面并返回 Kun。'))
      this.closeServer(session)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Token 交换失败'
      this.detachSession(session)
      sendHtml(res, 500, callbackPage(false, session.region, `换取访问令牌失败：${message}`))
      this.closeServer(session)
      this.handlers.onFailed(session.flowId, 'error', message)
    }
  }

  private detachSession(session: ActiveOAuthSession): void {
    if (session.settled) return
    session.settled = true
    clearTimeout(session.timer)
    if (this.current === session) this.current = null
  }

  private closeServer(session: ActiveOAuthSession): void {
    try {
      session.server.close()
      session.server.closeIdleConnections()
    } catch {
      // Ignore close errors.
    }
  }

  private cleanupSession(session: ActiveOAuthSession): void {
    this.detachSession(session)
    this.closeServer(session)
  }
}
