import { harnessGatewayBindingKey, type HarnessGatewayBinding } from './harness-gateway-binding.js'

/** Model changes do not transfer ownership. A reusable SDK session, however,
 * is scoped to the exact login, credential path and gateway grant. */
export type ExecutionIdentity = {
  harnessId: string
  credentialMode?: string
  providerId?: string
  accountId?: string
  gatewayBinding?: HarnessGatewayBinding
}

export function executionIdentityKey(identity: ExecutionIdentity): string {
  return JSON.stringify([identity.harnessId, identity.credentialMode || '', identity.providerId || 'default',
    identity.accountId || '', identity.gatewayBinding ? harnessGatewayBindingKey(identity.gatewayBinding) : null])
}

/** Kun's own plan rotation is the only in-thread switch between identities. */
export function requiresIsolatedSession(from: ExecutionIdentity | undefined, to: ExecutionIdentity): boolean {
  if (!from) return true
  if (from.harnessId === 'kun' && to.harnessId === 'kun') return false
  return executionIdentityKey(from) !== executionIdentityKey(to)
}
