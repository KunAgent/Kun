import {
  assertGrokGrpcStatus,
  boundedResponseBytes,
  boundedResponseText,
  grpcWebDataFrames,
  grpcWebTrailerFields,
  looksLikeProtobufPayload,
  mergeProtobufScan,
  readUnsignedVarint,
  sameNumberPath,
  scanProtobuf,
  startsWithNumberPath,
  type ProtobufScan
} from '../../kun/src/services/provider-subscription-quota-transport.js'
import { codexUserAgent } from './codex-auth'
import { SUBSCRIPTION_QUOTA_TIMEOUT_MS } from './provider-subscription-quota-credentials'
import {
  CodexQuotaCredential,
  ProviderQuotaAuthorizationError,
  SubscriptionProbeContext
} from './provider-subscription-quota-types'

export {
  assertGrokGrpcStatus,
  boundedResponseBytes,
  boundedResponseText,
  grpcWebDataFrames,
  grpcWebTrailerFields,
  looksLikeProtobufPayload,
  mergeProtobufScan,
  readUnsignedVarint,
  sameNumberPath,
  scanProtobuf,
  startsWithNumberPath,
  type ProtobufScan
}

export type SubscriptionRequestInput = {
  method?: string
  headers: Record<string, string>
  body?: BodyInit
}

const CODEX_BACKEND_API_BASE = 'https://chatgpt.com/backend-api'

function codexBackendHeaders(credential: CodexQuotaCredential): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${credential.accessToken}`,
    'User-Agent': codexUserAgent(),
    ...(credential.accountId ? { 'ChatGPT-Account-Id': credential.accountId } : {})
  }
}

export function requestCodexSubscriptionQuota(
  credential: CodexQuotaCredential,
  context: SubscriptionProbeContext
): Promise<unknown> {
  return requestSubscriptionJson(
    `${CODEX_BACKEND_API_BASE}/wham/usage`,
    { headers: codexBackendHeaders(credential) },
    context
  )
}

export function requestCodexRateLimitResetCredits(
  credential: CodexQuotaCredential,
  context: SubscriptionProbeContext
): Promise<unknown> {
  return requestSubscriptionJson(
    `${CODEX_BACKEND_API_BASE}/wham/rate-limit-reset-credits`,
    { headers: codexBackendHeaders(credential) },
    context
  )
}

export async function requestSubscriptionResponse(
  url: string,
  input: SubscriptionRequestInput,
  context: SubscriptionProbeContext
): Promise<Response> {
  let response: Response
  try {
    response = await context.fetcher(url, {
      method: input.method ?? 'GET',
      headers: input.headers,
      ...(input.body === undefined ? {} : { body: input.body }),
      signal: AbortSignal.timeout(SUBSCRIPTION_QUOTA_TIMEOUT_MS)
    }, context.proxyUrl)
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || /abort|timeout/i.test(error.message))) {
      throw new Error('The subscription quota request timed out.')
    }
    throw new Error('The subscription quota request could not reach the provider.')
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ProviderQuotaAuthorizationError(response.status)
    }
    throw new Error(`The provider quota endpoint returned HTTP ${response.status}.`)
  }
  return response
}

export async function requestSubscriptionJson(
  url: string,
  input: SubscriptionRequestInput,
  context: SubscriptionProbeContext
): Promise<unknown> {
  const response = await requestSubscriptionResponse(url, input, context)
  const text = await boundedResponseText(response)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('The provider returned malformed quota data.')
  }
}
