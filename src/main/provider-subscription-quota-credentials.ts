import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { validateClaudeSubscriptionToken } from '../shared/claude-subscription-auth'
import type { ModelProviderProfileV1 } from '../shared/app-settings'
import type { ProviderQuotaMetric } from '../shared/provider-quota'
import {
  GeminiCliOAuthSource
} from '../../kun/src/adapters/model/gemini-cli-oauth.js'
import { geminiCliRequestHeaders, grokCliProxyHeaders } from '../../kun/src/adapters/model/provider-cli-identity.js'
import { readOpenCodeGoLocalQuota } from '../../kun/src/services/opencode-go-local-quota.js'
import { resolveOpenCodeGoCookie as resolveOpenCodeGoCookieImpl } from '../../kun/src/services/provider-subscription-quota.js'
import { fetchOpenCodeGoWebQuota as fetchOpenCodeGoWebQuotaImpl } from '../../kun/src/services/opencode-go-web-quota.js'
import { resolveDevinQuotaCredential } from '../../kun/src/services/devin-subscription-quota.js'
import { parseCodexCredentials, refreshCodexToken, type CodexOAuthCredentials } from './codex-auth'
import {
  isGrokCredentialExpired,
  parseGrokCredentials,
  refreshGrokToken,
  type GrokOAuthCredentials
} from './grok-auth'

import {
  JsonRecord,
  googleSetupSummary,
  isoDateValue,
  numberValue,
  optionalRecord,
  parseGoogleCodeAssistQuota,
  parseGrokCreditsQuota,
  parseGrokSubscriptionQuota,
  requireRecord,
  stringValue
} from './provider-subscription-quota-parsers'
import {
  assertGrokGrpcStatus,
  boundedResponseBytes,
  grpcWebTrailerFields,
  requestSubscriptionJson,
  requestSubscriptionResponse
} from './provider-subscription-quota-transport'
import {
  CodexQuotaCredential,
  CursorQuotaSession,
  GrokQuotaCredential,
  ProviderQuotaAuthorizationError,
  SubscriptionProbeContext,
  SubscriptionQuotaRuntime
} from './provider-subscription-quota-types'

export const execFileAsync = promisify(execFile)

export const SUBSCRIPTION_QUOTA_TIMEOUT_MS = 12_000

export const CODEX_QUOTA_EARLY_REFRESH_MS = 5 * 60 * 1000

export const codexQuotaCredentialCache = new Map<string, CodexOAuthCredentials>()

export const grokQuotaCredentialCache = new Map<string, GrokOAuthCredentials>()

export const defaultSubscriptionQuotaRuntime: SubscriptionQuotaRuntime = {
  resolveClaudeToken,
  resolveCodexCredential,
  resolveGrokCredential,
  resolveCursorSession,
  resolveDevinCredential: (provider) =>
    resolveDevinQuotaCredential({ apiKey: provider.apiKey ?? '', baseUrl: provider.baseUrl }),
  resolveOpenCodeGoQuota: readOpenCodeGoLocalQuota,
  resolveOpenCodeGoCookie: resolveOpenCodeGoCookieImpl,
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

function grokCliBillingHeaders(credential: GrokQuotaCredential): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${credential.accessToken}`,
    ...grokCliProxyHeaders(),
    ...(credential.userId ? { 'x-userid': credential.userId } : {})
  }
}

async function probeGrokCliBillingQuota(
  credential: GrokQuotaCredential,
  context: SubscriptionProbeContext
): Promise<ProviderQuotaMetric[]> {
  return parseGrokCreditsQuota(await requestSubscriptionJson(
    GROK_CLI_BILLING_URL,
    { headers: grokCliBillingHeaders(credential) },
    context
  ))
}

async function probeGrokWebBillingQuota(
  credential: GrokQuotaCredential,
  context: SubscriptionProbeContext
): Promise<ProviderQuotaMetric[]> {
  const response = await requestSubscriptionResponse(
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
  assertGrokGrpcStatus(
    response.headers.get('grpc-status'),
    response.headers.get('grpc-message')
  )
  const bytes = await boundedResponseBytes(response)
  const trailers = grpcWebTrailerFields(bytes)
  assertGrokGrpcStatus(trailers['grpc-status'], trailers['grpc-message'])
  return parseGrokSubscriptionQuota(bytes)
}

export async function probeGrokSubscriptionQuota(
  credential: GrokQuotaCredential,
  context: SubscriptionProbeContext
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
  context: SubscriptionProbeContext
): Promise<{ metrics: ProviderQuotaMetric[]; summary?: string }> {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    ...geminiCliRequestHeaders()
  }
  const setup = await requestSubscriptionJson(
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
  )
  const setupRecord = requireRecord(setup, 'Google Code Assist returned an invalid setup response.')
  const projectValue = setupRecord.cloudaicompanionProject
  const project = typeof projectValue === 'string'
    ? projectValue.trim()
    : stringValue(optionalRecord(projectValue)?.id) ||
      stringValue(optionalRecord(projectValue)?.projectId)
  if (!project) {
    const reason = Array.isArray(setupRecord.ineligibleTiers)
      ? setupRecord.ineligibleTiers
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
    metrics = parseGoogleCodeAssistQuota(await requestSubscriptionJson(
      'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
      init,
      context
    ))
  } catch (error) {
    if (error instanceof ProviderQuotaAuthorizationError) throw error
    metrics = parseGoogleCodeAssistQuota(await requestSubscriptionJson(
      'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      init,
      context
    ))
  }
  return { metrics, ...googleSetupSummary(setupRecord) }
}

export async function resolveClaudeToken(provider: ModelProviderProfileV1): Promise<string | undefined> {
  const configured = validateClaudeSubscriptionToken(provider.apiKey)
  if (configured.ok) return configured.token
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

export async function resolveCodexCredential(
  provider: ModelProviderProfileV1,
  rejectedAccessToken?: string,
  context?: SubscriptionProbeContext
): Promise<CodexQuotaCredential | undefined> {
  const ambient = provider.apiKey.trim()
    ? undefined
    : await readJsonFile(join(
        configuredHomeDirectory('CODEX_HOME', '.codex'),
        'auth.json'
      ))
  const root = optionalRecord(ambient)
  const tokens = optionalRecord(root?.tokens)
  const configured = parseCodexCredentials(provider.apiKey.trim())
  const accessToken = stringValue(tokens?.access_token) || stringValue(tokens?.accessToken)
  const refreshToken = stringValue(tokens?.refresh_token) || stringValue(tokens?.refreshToken)
  const accountId = stringValue(tokens?.account_id) || stringValue(tokens?.accountId)
  const source = configured ?? (
    accessToken && refreshToken && accountId
      ? {
          kind: 'codex-oauth' as const,
          accessToken,
          refreshToken,
          expiresAt: jwtExpiryMs(accessToken),
          accountId
        }
      : undefined
  )
  if (!source) {
    if (!accessToken) return undefined
    return { accessToken, ...(accountId ? { accountId } : {}) }
  }

  const cached = codexQuotaCredentialCache.get(source.refreshToken)
  const credential = cached ?? source
  const rejectedCurrentToken = Boolean(
    rejectedAccessToken && credential.accessToken === rejectedAccessToken
  )
  const expiresSoon = !Number.isFinite(credential.expiresAt) ||
    credential.expiresAt <= 0 ||
    Date.now() >= credential.expiresAt - CODEX_QUOTA_EARLY_REFRESH_MS
  if (!rejectedCurrentToken && !expiresSoon) return codexQuotaCredential(credential)

  const refreshed = await refreshCodexToken(credential, context
    ? { fetcher: context.fetcher, proxyUrl: context.proxyUrl }
    : {})
  if (!refreshed) {
    if (!rejectedCurrentToken && Date.now() < credential.expiresAt) {
      return codexQuotaCredential(credential)
    }
    return undefined
  }
  codexQuotaCredentialCache.set(source.refreshToken, refreshed)
  codexQuotaCredentialCache.set(refreshed.refreshToken, refreshed)
  return codexQuotaCredential(refreshed)
}

export function codexQuotaCredential(credentials: CodexOAuthCredentials): CodexQuotaCredential {
  return {
    accessToken: credentials.accessToken,
    accountId: credentials.accountId
  }
}

export function jwtExpiryMs(token: string): number {
  const body = token.split('.')[1]
  if (!body) return 0
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>
    return typeof claims.exp === 'number' && Number.isFinite(claims.exp)
      ? claims.exp * 1_000
      : 0
  } catch {
    return 0
  }
}

export async function resolveGrokCredential(
  provider: ModelProviderProfileV1,
  rejectedAccessToken?: string,
  context?: SubscriptionProbeContext
): Promise<GrokQuotaCredential | undefined> {
  const configured = parseGrokCredentials(provider.apiKey.trim())
  if (configured) {
    return refreshableGrokQuotaCredential(configured, rejectedAccessToken, context)
  }
  const configuredToken = provider.apiKey.trim()
  if (configuredToken && !configuredToken.startsWith('{') && configuredToken !== rejectedAccessToken) {
    const userId = stringValue(jwtClaims(configuredToken)?.sub) || stringValue(jwtClaims(configuredToken)?.user_id)
    return { accessToken: configuredToken, ...(userId ? { userId } : {}) }
  }

  const ambient = optionalRecord(await readJsonFile(join(
    configuredHomeDirectory('GROK_HOME', '.grok'),
    'auth.json'
  )))
  if (!ambient) return undefined
  const candidates = Object.entries(ambient)
    .filter(([scope, value]) =>
      (
        scope.startsWith('https://auth.x.ai::') ||
        scope === 'https://accounts.x.ai/sign-in' ||
        scope.includes('/sign-in')
      ) &&
      optionalRecord(value)
    )
    .sort(([left], [right]) => {
      const leftPreferred = left.startsWith('https://auth.x.ai::') ? 0 : 1
      const rightPreferred = right.startsWith('https://auth.x.ai::') ? 0 : 1
      return leftPreferred - rightPreferred
    })
  for (const [, rawEntry] of candidates) {
    const entry = optionalRecord(rawEntry)
    const accessToken = stringValue(entry?.key)
    if (!accessToken || accessToken === rejectedAccessToken) continue
    const email = stringValue(entry?.email)
    const refreshToken = stringValue(entry?.refresh_token)
    const expiresAtValue = isoDateValue(entry?.expires_at)
    const expiresAt = expiresAtValue ? new Date(expiresAtValue).getTime() : jwtExpiryMs(accessToken)
    if (refreshToken) {
      const credential = await refreshableGrokQuotaCredential({
        kind: 'grok-oauth',
        accessToken,
        refreshToken,
        expiresAt,
        ...(email ? { email } : {}),
        ...(stringValue(entry?.user_id) ? { userId: stringValue(entry?.user_id) } : {}),
        ...(stringValue(entry?.oidc_issuer) ? { issuer: stringValue(entry?.oidc_issuer) } : {}),
        ...(stringValue(entry?.oidc_client_id) ? { clientId: stringValue(entry?.oidc_client_id) } : {})
      }, rejectedAccessToken, context)
      if (credential) return credential
      continue
    }
    if (expiresAt > 0 && expiresAt <= Date.now()) continue
    const userId = stringValue(entry?.user_id)
    return {
      accessToken,
      ...(email ? { email } : {}),
      ...(userId ? { userId } : {})
    }
  }
  return undefined
}

export async function refreshableGrokQuotaCredential(
  source: GrokOAuthCredentials,
  rejectedAccessToken?: string,
  context?: SubscriptionProbeContext
): Promise<GrokQuotaCredential | undefined> {
  const cached = grokQuotaCredentialCache.get(source.refreshToken)
  const credential = cached ?? source
  const rejectedCurrentToken = Boolean(
    rejectedAccessToken && credential.accessToken === rejectedAccessToken
  )
  if (!rejectedCurrentToken && !isGrokCredentialExpired(credential)) {
    return grokQuotaCredential(credential)
  }
  const refreshed = await refreshGrokToken(credential, context
    ? { fetcher: context.fetcher, proxyUrl: context.proxyUrl }
    : {})
  if (!refreshed) {
    if (!rejectedCurrentToken && credential.expiresAt > Date.now()) {
      return grokQuotaCredential(credential)
    }
    return undefined
  }
  grokQuotaCredentialCache.set(source.refreshToken, refreshed)
  grokQuotaCredentialCache.set(refreshed.refreshToken, refreshed)
  return grokQuotaCredential(refreshed)
}

export function grokQuotaCredential(credentials: GrokOAuthCredentials): GrokQuotaCredential {
  const userId = credentials.userId ||
    stringValue(jwtClaims(credentials.accessToken)?.sub) ||
    stringValue(jwtClaims(credentials.accessToken)?.user_id)
  return {
    accessToken: credentials.accessToken,
    ...(credentials.email ? { email: credentials.email } : {}),
    ...(userId ? { userId } : {})
  }
}

export async function resolveCursorSession(): Promise<CursorQuotaSession | undefined> {
  const dbPath = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb')
    : process.platform === 'win32'
      ? join(process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'state.vscdb')
      : process.platform === 'linux'
        ? join(homedir(), '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb')
        : ''
  if (!dbPath) return undefined
  const accessToken = await readSqliteValue(dbPath, 'cursorAuth/accessToken')
  if (!accessToken) return undefined
  const claims = jwtClaims(accessToken)
  const subject = stringValue(claims?.sub)
  const userId = subject.split('|').filter(Boolean).at(-1) ?? ''
  const expiry = numberValue(claims?.exp)
  if (!/^[\w.-]+$/.test(userId) || (expiry !== undefined && expiry * 1_000 <= Date.now() + 60_000)) {
    return undefined
  }
  return {
    cookieHeader: `WorkosCursorSessionToken=${userId}%3A%3A${accessToken}`
  }
}

export function claudeAccessToken(value: unknown): string | undefined {
  const root = optionalRecord(value)
  const oauth = optionalRecord(root?.claudeAiOauth)
  const token = stringValue(oauth?.accessToken)
  return token && validateClaudeSubscriptionToken(token).ok ? token : undefined
}

export async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

export function configuredHomeDirectory(
  environmentName: 'CODEX_HOME' | 'GROK_HOME',
  fallbackDirectory: string
): string {
  const override = process.env[environmentName]?.trim()
  if (!override) return join(homedir(), fallbackDirectory)
  if (override === '~') return homedir()
  if (override.startsWith('~/') || override.startsWith('~\\')) {
    return join(homedir(), override.slice(2))
  }
  return override
}

export async function readSqliteValue(dbPath: string, key: string): Promise<string | undefined> {
  const binary = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3'
  try {
    const escapedKey = key.replaceAll("'", "''")
    const { stdout } = await execFileAsync(binary, [
      dbPath,
      `SELECT value FROM ItemTable WHERE key='${escapedKey}' LIMIT 1;`
    ], {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 512 * 1024
    })
    return stdout.trim() || undefined
  } catch {
    return undefined
  }
}

export function jwtClaims(token: string): JsonRecord | undefined {
  const payload = token.split('.')[1]
  if (!payload) return undefined
  try {
    return optionalRecord(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
  } catch {
    return undefined
  }
}

export function protobufLengthFields(buffer: Buffer): Array<{ number: number; value: Buffer }> {
  const fields: Array<{ number: number; value: Buffer }> = []
  let offset = 0
  while (offset < buffer.length) {
    const tag = protobufVarint(buffer, offset)
    if (!tag) return []
    offset = tag.offset
    const number = Math.floor(tag.value / 8)
    const wireType = tag.value % 8
    if (number <= 0 || wireType !== 2) return []
    const length = protobufVarint(buffer, offset)
    if (!length) return []
    offset = length.offset
    const end = offset + length.value
    if (length.value < 0 || end > buffer.length) return []
    fields.push({ number, value: buffer.subarray(offset, end) })
    offset = end
  }
  return fields
}

export function protobufVarint(
  buffer: Buffer,
  initialOffset: number
): { value: number; offset: number } | undefined {
  let value = 0
  let shift = 0
  let offset = initialOffset
  while (offset < buffer.length && shift <= 49) {
    const byte = buffer[offset]
    offset += 1
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return { value, offset }
    shift += 7
  }
  return undefined
}

export function isBase64(value: string): boolean {
  return value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)
}
