import type { ModelProviderProfileV1 } from '../shared/app-settings'
import { type OpenCodeGoLocalQuotaResult } from '../../kun/src/services/opencode-go-local-quota.js'
import { type OpenCodeGoWebQuotaResult } from '../../kun/src/services/opencode-go-web-quota.js'

import type { DevinQuotaCredential } from '../../kun/src/services/devin-subscription-quota.js'
import {
  resolveClaudeToken,
  resolveCodexCredential,
  resolveCursorSession,
  resolveGrokCredential
} from './provider-subscription-quota-credentials'

export type SubscriptionQuotaProbeKind =
  | 'claude-subscription'
  | 'codex-subscription'
  | 'grok-subscription'
  | 'cursor-subscription'
  | 'devin-subscription'
  | 'gemini-cli-subscription'
  | 'opencode-go-local'

export type SubscriptionQuotaFetch = (
  input: string | URL,
  init: RequestInit | undefined,
  proxyUrl: string
) => Promise<Response>

export type SubscriptionProbeContext = {
  fetcher: SubscriptionQuotaFetch
  proxyUrl: string
}

export type CodexQuotaCredential = {
  accessToken: string
  accountId?: string
}

export type GrokQuotaCredential = {
  accessToken: string
  email?: string
}

export type CursorQuotaSession = {
  cookieHeader: string
}

export type SubscriptionQuotaRuntime = {
  resolveClaudeToken(provider: ModelProviderProfileV1): Promise<string | undefined>
  resolveCodexCredential(
    provider: ModelProviderProfileV1,
    rejectedAccessToken?: string,
    context?: SubscriptionProbeContext
  ): Promise<CodexQuotaCredential | undefined>
  resolveGrokCredential(
    provider: ModelProviderProfileV1,
    rejectedAccessToken?: string,
    context?: SubscriptionProbeContext
  ): Promise<GrokQuotaCredential | undefined>
  resolveCursorSession(): Promise<CursorQuotaSession | undefined>
  resolveDevinCredential(
    provider: ModelProviderProfileV1
  ): Promise<DevinQuotaCredential | undefined>
  resolveGeminiCliToken(context: SubscriptionProbeContext): Promise<string | undefined>
  resolveOpenCodeGoQuota(): Promise<OpenCodeGoLocalQuotaResult | undefined>
  resolveOpenCodeGoCookie(): Promise<string | undefined>
  fetchOpenCodeGoWebQuota(
    cookieHeader: string,
    context: SubscriptionProbeContext
  ): Promise<OpenCodeGoWebQuotaResult>
}

export class ProviderQuotaMissingCredentialError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderQuotaMissingCredentialError'
  }
}

export class ProviderQuotaAuthorizationError extends Error {
  constructor(readonly status: number) {
    super('The provider did not authorize quota access for the existing login.')
    this.name = 'ProviderQuotaAuthorizationError'
  }
}
