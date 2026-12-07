import type { ManagedHarnessAccountId } from '../../../../kun/src/contracts/harness-accounts'

export function accountForCredentialError(code: string | null): ManagedHarnessAccountId | undefined {
  if (code === 'cursor_sdk_missing_credential' || code === 'cursor_sdk_authentication_failed') return 'cursor'
  if (code === 'agent_sdk_credential_unavailable') return 'claude-code'
  return undefined
}

/** Match known native Agent failures without replacing unrelated provider errors. */
export function harnessRuntimeErrorKey(code: string | null, text: string): string | undefined {
  if (code === 'cursor_sdk_authentication_failed') return 'agentRuntimeError.cursorAuthentication'
  if (accountForCredentialError(code)) return 'agentRuntimeError.account'
  if (/(?:requires a newer version|upgrade to the latest app or cli)/i.test(text)) return 'agentRuntimeError.update'
  // The session offers other Agents but not the mode Kun maps this permission to
  // (OpenCode with plugins that replace build/plan): the fix is in the composer.
  if (code === 'policy_denied' && /pick one of its Agents/i.test(text)) return 'agentRuntimeError.nativeAgent'
  if (code === 'policy_denied' && /(?:permission mode|agent permission)/i.test(text)) return 'agentRuntimeError.permission'
  if (/(?:agent launch has no current readiness proof|agent profile changed|configuration or credentials changed|readiness check was superseded)/i.test(text)) {
    return 'agentRuntimeError.changed'
  }
  if (code === 'harness_not_ready' || code === 'harness_disabled' || /agent profile is disabled/i.test(text)) return 'agentRuntimeError.setup'
  if ((code === 'agent_error' || code === 'harness_auth_required') && /(?:requires interactive login|failed to authenticate|not logged in|authentication required)/i.test(text)) {
    return 'agentRuntimeError.authentication'
  }
  if (/(?:did not advertise|unavailable|unsupported|unknown).*(?:requested model|model selector)|(?:requested model|model selector).*(?:unavailable|unsupported|unknown)/i.test(text)) {
    return 'agentRuntimeError.model'
  }
  return undefined
}
