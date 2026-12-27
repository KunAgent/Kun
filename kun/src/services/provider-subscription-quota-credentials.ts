import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ProviderQuotaMetric } from '../contracts/provider-quota.js'
import { GeminiCliOAuthSource } from '../adapters/model/gemini-cli-oauth.js'
import { geminiCliRequestHeaders, grokCliProxyHeaders } from '../adapters/model/provider-cli-identity.js'
import {
  isStoredCodexCredentialExpired,
  parseStoredCodexOAuthCredentials,
  refreshStoredCodexOAuthCredentials,
  type StoredCodexOAuthCredentials
} from './codex-oauth-credential-refresher.js'
import {
  isStoredGrokCredentialExpired,
  parseStoredGrokOAuthCredentials,
  refreshStoredGrokOAuthCredentials,
  type StoredGrokOAuthCredentials
} from './grok-oauth-credential-refresher.js'
import { readOpenCodeGoLocalQuota } from './opencode-go-local-quota.js'
import { fetchOpenCodeGoWebQuota as fetchOpenCodeGoWebQuotaImpl } from './opencode-go-web-quota.js'
import { type CodexCredential, codexQuotaCredentialCache, type CursorSession, execFileAsync, type GrokCredential, grokQuotaCredentialCache, parseGoogleCodeAssistQuota, parseGrokCreditsQuota, parseGrokSubscriptionQuota, type ProbeContext, ProviderQuotaAuthorizationError, type ProviderQuotaProbeProfile, type SubscriptionQuotaRuntime } from './provider-subscription-quota-service.js'
import { assertGrokGrpcStatus, boundedResponseBytes, grpcWebTrailerFields, requestJson, requestResponse } from './provider-subscription-quota-transport.js'
import { appStateDbPath, claudeAccessToken, googleSetupSummary, validClaudeToken } from './provider-subscription-quota-metrics.js'
import { headerValue, jwtClaims, readJsonFile, readSqliteValue, resolveHomePath, resolveOpenCodeGoCookie } from './provider-subscription-quota-opencode-cookie.js'
import { isoDateValue, numberValue, optionalRecord, requireRecord, stringValue } from './provider-subscription-quota-support.js'
import { resolveDevinQuotaCredential } from './devin-subscription-quota.js'

export const defaultRuntime: SubscriptionQuotaRuntime = {
  resolveClaudeToken,
  resolveCodexCredential: resolveDefaultCodexQuotaCredential,
  resolveGrokCredential: resolveDefaultGrokQuotaCredential,
  resolveCursorSession,
  resolveDevinCredential: (provider) => resolveDevinQuotaCredential(provider),
  resolveOpenCodeGoQuota: readOpenCodeGoLocalQuota,
  resolveOpenCodeGoCookie,
  async fetchOpenCodeGoWebQuota(cookieHeader, context) {
    const fetcher = ((input: string | URL | Request, init?: RequestInit) =>
      context.fetcher(
        typeof input === 'string' || input instanceof URL ? input : input.url,
        init,
        context.proxyUrl
      )) as typeof fetch
    return fetchOpenCodeGoWebQuotaImpl({ cookieHeader, fetcher })
  },
  async resolveGeminiCliToken(context) {
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) =>
      context.fetcher(
        typeof input === 'string' || input instanceof URL ? input : input.url,
        init,
        context.proxyUrl
      )) as typeof fetch
    try {
      return await new GeminiCliOAuthSource({ fetchImpl }).accessToken()
    } catch {
      return undefined
    }
  }
}

const GROK_CLI_BILLING_URL = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits'
const GROK_WEB_BILLING_URL = 'https://grok.com/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig'
/** Non-empty GetGrokCreditsConfig frame: exclude_legacy_monthly_usage = false. */
const GROK_WEB_BILLING_REQUEST = new Uint8Array([0, 0, 0, 0, 2, 8, 0])

function grokCliBillingHeaders(credential: GrokCredential): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${credential.accessToken}`,
    ...grokCliProxyHeaders(),
    ...(credential.userId ? { 'x-userid': credential.userId } : {})
  }
}

async function probeGrokCliBillingQuota(
  credential: GrokCredential,
  context: ProbeContext
): Promise<ProviderQuotaMetric[]> {
  return parseGrokCreditsQuota(await requestJson(
    GROK_CLI_BILLING_URL,
    { headers: grokCliBillingHeaders(credential) },
    context
  ))
}

async function probeGrokWebBillingQuota(
  credential: GrokCredential,
  context: ProbeContext
): Promise<ProviderQuotaMetric[]> {
  const response = await requestResponse(
    GROK_WEB_BILLING_URL,
    {
      method: 'POST',
      headers: {
        Accept: '*/*',
        Authorization: `Bearer ${credential.accessToken}`,
        'Content-Type': 'application/grpc-web+proto',
        Origin: 'https://grok.com',
        Referer: 'https://grok.com/?_s=usage',
        'User-Agent': 'Kun',
        'x-grpc-web': '1',
        'x-user-agent': 'connect-es/2.1.1'
      },
      body: GROK_WEB_BILLING_REQUEST
    },
    context
  )
  assertGrokGrpcStatus(response.headers.get('grpc-status'), response.headers.get('grpc-message'))
  const bytes = await boundedResponseBytes(response)
  const trailers = grpcWebTrailerFields(bytes)
  assertGrokGrpcStatus(trailers['grpc-status'], trailers['grpc-message'])
  return parseGrokSubscriptionQuota(bytes)
}

export async function probeGrokSubscriptionQuota(
  credential: GrokCredential,
  context: ProbeContext
): Promise<ProviderQuotaMetric[]> {
  try {
    return await probeGrokCliBillingQuota(credential, context)
  } catch (error) {
    if (error instanceof ProviderQuotaAuthorizationError) throw error
    try {
      return await probeGrokWebBillingQuota(credential, context)
    } catch (fallbackError) {
      if (fallbackError instanceof ProviderQuotaAuthorizationError) throw fallbackError
      throw error
    }
  }
}

export async function probeGoogleCodeAssistQuota(
  accessToken: string,
  context: ProbeContext
): Promise<{ metrics: ProviderQuotaMetric[]; summary?: string }> {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    ...geminiCliRequestHeaders()
  }
  const setup = requireRecord(await requestJson(
    'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        metadata: {
          ideType: 'IDE_UNSPECIFIED',
          platform: 'PLATFORM_UNSPECIFIED',
          pluginType: 'GEMINI'
        }
      })
    },
    context
  ), 'Google Code Assist returned an invalid setup response.')
  const projectValue = setup.cloudaicompanionProject
  const project = typeof projectValue === 'string'
    ? projectValue.trim()
    : stringValue(optionalRecord(projectValue)?.id) ||
      stringValue(optionalRecord(projectValue)?.projectId)
  if (!project) {
    const reason = Array.isArray(setup.ineligibleTiers)
      ? setup.ineligibleTiers
        .map((value) => stringValue(optionalRecord(value)?.reasonMessage))
        .filter(Boolean)
        .join('; ')
      : ''
    throw new Error(
      reason ||
      'Google Code Assist account setup is incomplete. Finish provider onboarding and retry.'
    )
  }
  const init = { method: 'POST', headers, body: JSON.stringify({ project }) }
  let metrics: ProviderQuotaMetric[]
  try {
    metrics = parseGoogleCodeAssistQuota(await requestJson(
      'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
      init,
      context
    ))
  } catch (error) {
    if (error instanceof ProviderQuotaAuthorizationError) throw error
    metrics = parseGoogleCodeAssistQuota(await requestJson(
      'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      init,
      context
    ))
  }
  return { metrics, ...googleSetupSummary(setup) }
}

export async function resolveClaudeToken(
  provider: ProviderQuotaProbeProfile
): Promise<string | undefined> {
  if (validClaudeToken(provider.apiKey)) return provider.apiKey.trim()
  const file = await readJsonFile(join(homedir(), '.claude', '.credentials.json'))
  const fromFile = claudeAccessToken(file)
  if (fromFile) return fromFile
  if (process.platform !== 'darwin') return undefined
  try {
    const { stdout } = await execFileAsync('/usr/bin/security', [
      'find-generic-password',
      '-s',
      'Claude Code-credentials',
      '-w'
    ], {
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: 512 * 1024
    })
    return claudeAccessToken(JSON.parse(stdout.trim()) as unknown)
  } catch {
    return undefined
  }
}

export async function resolveDefaultCodexQuotaCredential(
  provider: ProviderQuotaProbeProfile,
  rejectedAccessToken?: string,
  context?: ProbeContext
): Promise<CodexCredential | undefined> {
  let stored = parseStoredCodexOAuthCredentials(provider.apiKey)
  if (stored) {
    const cached = codexQuotaCredentialCache.get(stored.refreshToken)
    if (cached) stored = cached
    const rejectedCurrentToken = Boolean(
      rejectedAccessToken && stored.accessToken === rejectedAccessToken
    )
    if (rejectedCurrentToken || isStoredCodexCredentialExpired(stored)) {
      const refreshed = await refreshCodexQuotaCredential(stored, context)
      if (!refreshed) {
        if (!rejectedCurrentToken && Date.now() < stored.expiresAt) {
          return codexCredential(stored)
        }
        return undefined
      }
      return codexCredential(refreshed)
    }
    return codexCredential(stored)
  }
  if (provider.apiKey.trim()) {
    return {
      accessToken: provider.apiKey.trim(),
      ...(headerValue(provider.headers, 'chatgpt-account-id')
        ? { accountId: headerValue(provider.headers, 'chatgpt-account-id') }
        : {})
    }
  }
  const ambient = optionalRecord(await readJsonFile(join(homedir(), '.codex', 'auth.json')))
  const tokens = optionalRecord(ambient?.tokens)
  const accessToken = stringValue(tokens?.access_token) || stringValue(tokens?.accessToken)
  if (!accessToken) return undefined
  const accountId = stringValue(tokens?.account_id) || stringValue(tokens?.accountId)
  const refreshToken = stringValue(tokens?.refresh_token) || stringValue(tokens?.refreshToken)
  if (accountId && refreshToken) {
    stored = {
      kind: 'codex-oauth',
      accessToken,
      refreshToken,
      expiresAt: (numberValue(jwtClaims(accessToken)?.exp) ?? 0) * 1_000,
      accountId
    }
    const cached = codexQuotaCredentialCache.get(stored.refreshToken)
    if (cached) stored = cached
    const rejectedCurrentToken = Boolean(
      rejectedAccessToken && stored.accessToken === rejectedAccessToken
    )
    if (rejectedCurrentToken || isStoredCodexCredentialExpired(stored)) {
      const refreshed = await refreshCodexQuotaCredential(stored, context)
      if (!refreshed) {
        if (!rejectedCurrentToken && Date.now() < stored.expiresAt) {
          return codexCredential(stored)
        }
        return undefined
      }
      return codexCredential(refreshed)
    }
    return codexCredential(stored)
  }
  return { accessToken, ...(accountId ? { accountId } : {}) }
}

export async function refreshCodexQuotaCredential(
  credentials: StoredCodexOAuthCredentials,
  context?: ProbeContext
): Promise<StoredCodexOAuthCredentials | undefined> {
  try {
    const fetchImpl = context
      ? ((input: string | URL | Request, init?: RequestInit) => context.fetcher(
          typeof input === 'string' || input instanceof URL ? input : input.url,
          init,
          context.proxyUrl
        )) as typeof fetch
      : fetch
    const refreshed = await refreshStoredCodexOAuthCredentials(credentials, fetchImpl)
    codexQuotaCredentialCache.set(credentials.refreshToken, refreshed)
    codexQuotaCredentialCache.set(refreshed.refreshToken, refreshed)
    return refreshed
  } catch {
    return undefined
  }
}

export function codexCredential(credentials: StoredCodexOAuthCredentials): CodexCredential {
  return {
    accessToken: credentials.accessToken,
    accountId: credentials.accountId
  }
}

export async function resolveCursorSession(): Promise<CursorSession | undefined> {
  const dbPath = appStateDbPath('Cursor')
  if (!dbPath) return undefined
  const accessToken = await readSqliteValue(dbPath, 'cursorAuth/accessToken')
  if (!accessToken) return undefined
  const claims = jwtClaims(accessToken)
  const userId = stringValue(claims?.sub).split('|').filter(Boolean).at(-1) ?? ''
  const expiry = numberValue(claims?.exp)
  if (!/^[\w.-]+$/u.test(userId) || (expiry !== undefined && expiry * 1_000 <= Date.now() + 60_000)) {
    return undefined
  }
  return { cookieHeader: `WorkosCursorSessionToken=${userId}%3A%3A${accessToken}` }
}

export async function resolveDefaultGrokQuotaCredential(
  provider: ProviderQuotaProbeProfile,
  rejectedAccessToken?: string,
  context?: ProbeContext
): Promise<GrokCredential | undefined> {
  const configured = parseStoredGrokOAuthCredentials(provider.apiKey.trim())
  if (configured) {
    return refreshableGrokQuotaCredential(configured, rejectedAccessToken, context)
  }
  const configuredToken = provider.apiKey.trim()
  if (configuredToken && !configuredToken.startsWith('{') && configuredToken !== rejectedAccessToken) {
    const userId = stringValue(jwtClaims(configuredToken)?.sub) || stringValue(jwtClaims(configuredToken)?.user_id)
    return { accessToken: configuredToken, ...(userId ? { userId } : {}) }
  }

  const home = process.env.GROK_HOME?.trim()
    ? resolveHomePath(process.env.GROK_HOME.trim())
    : join(homedir(), '.grok')
  const ambient = optionalRecord(await readJsonFile(join(home, 'auth.json')))
  const candidates = Object.entries(ambient ?? {})
    .filter(([scope, value]) =>
      (
        scope.startsWith('https://auth.x.ai::') ||
        scope === 'https://accounts.x.ai/sign-in' ||
        scope.includes('/sign-in')
      ) &&
      optionalRecord(value)
    )
    .sort(([left], [right]) =>
      Number(!left.startsWith('https://auth.x.ai::')) -
      Number(!right.startsWith('https://auth.x.ai::'))
    )
  for (const [, rawEntry] of candidates) {
    const entry = optionalRecord(rawEntry)
    const accessToken = stringValue(entry?.key)
    if (!accessToken || accessToken === rejectedAccessToken) continue
    const expiresAt = isoDateValue(entry?.expires_at)
    const email = stringValue(entry?.email)
    const refreshToken = stringValue(entry?.refresh_token)
    if (refreshToken) {
      const credential = await refreshableGrokQuotaCredential({
        kind: 'grok-oauth',
        accessToken,
        refreshToken,
        expiresAt: expiresAt ? new Date(expiresAt).getTime() : 0,
        ...(email ? { email } : {}),
        ...(stringValue(entry?.user_id) ? { userId: stringValue(entry?.user_id) } : {}),
        ...(stringValue(entry?.oidc_issuer) ? { issuer: stringValue(entry?.oidc_issuer) } : {}),
        ...(stringValue(entry?.oidc_client_id) ? { clientId: stringValue(entry?.oidc_client_id) } : {})
      }, rejectedAccessToken, context)
      if (credential) return credential
      continue
    }
    if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) continue
    const userId = stringValue(entry?.user_id)
    return { accessToken, ...(email ? { email } : {}), ...(userId ? { userId } : {}) }
  }
  return undefined
}

export async function refreshableGrokQuotaCredential(
  source: StoredGrokOAuthCredentials,
  rejectedAccessToken?: string,
  context?: ProbeContext
): Promise<GrokCredential | undefined> {
  const cached = grokQuotaCredentialCache.get(source.refreshToken)
  const credential = cached ?? source
  const rejectedCurrentToken = Boolean(
    rejectedAccessToken && credential.accessToken === rejectedAccessToken
  )
  if (!rejectedCurrentToken && !isStoredGrokCredentialExpired(credential)) {
    return grokCredential(credential)
  }
  try {
    const fetchImpl = context
      ? ((input: string | URL | Request, init?: RequestInit) => context.fetcher(
          typeof input === 'string' || input instanceof URL ? input : input.url,
          init,
          context.proxyUrl
        )) as typeof fetch
      : fetch
    const refreshed = await refreshStoredGrokOAuthCredentials(credential, fetchImpl)
    grokQuotaCredentialCache.set(source.refreshToken, refreshed)
    grokQuotaCredentialCache.set(refreshed.refreshToken, refreshed)
    return grokCredential(refreshed)
  } catch {
    if (!rejectedCurrentToken && credential.expiresAt > Date.now()) {
      return grokCredential(credential)
    }
    return undefined
  }
}

export function grokCredential(credentials: StoredGrokOAuthCredentials): GrokCredential {
  const userId = credentials.userId ||
    stringValue(jwtClaims(credentials.accessToken)?.sub) ||
    stringValue(jwtClaims(credentials.accessToken)?.user_id)
  return {
    accessToken: credentials.accessToken,
    ...(credentials.email ? { email: credentials.email } : {}),
    ...(userId ? { userId } : {})
  }
}
