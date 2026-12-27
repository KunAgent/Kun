import { randomUUID } from 'node:crypto'
import { parseStoredCodexOAuthCredentials } from './codex-oauth-credential-refresher.js'
import { parseStoredGrokOAuthCredentials } from './grok-oauth-credential-refresher.js'
import type { StoredProfile } from './model-connection-registry-core.js'

// Only compare protected values in memory. Never use a vendor id, email or
// token digest as a public account id. A workspace may contain several users.
export function sameLogin(preset: string, previous: string, next: string): boolean {
  if (!previous || !next) return false
  if (previous === next) return true
  if (preset === 'codex') {
    const a = parseStoredCodexOAuthCredentials(previous), b = parseStoredCodexOAuthCredentials(next)
    if (!a || !b || a.accountId !== b.accountId) return false
    if (a.userId || b.userId) return !!a.userId && a.userId === b.userId
    return !a.email || !b.email || a.email.toLowerCase() === b.email.toLowerCase()
  }
  if (preset === 'grok-subscription') {
    const a = parseStoredGrokOAuthCredentials(previous), b = parseStoredGrokOAuthCredentials(next)
    return !!a?.userId && a.userId === b?.userId && a.issuer === b.issuer
  }
  return false
}

// Explicit replacement, unlike refresh, is not evidence of identity continuity.
export function replacementAccountId(profile: StoredProfile): string {
  return profile.authType === 'oauth' || profile.authType === 'subscription' || profile.presetMode === 'token-plan' ||
    profile.kind === 'agent-sdk' || profile.kind === 'cursor-sdk' ? `account:${randomUUID()}` : profile.accountId
}
