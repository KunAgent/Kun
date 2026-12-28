import { OPERATION_REQUIRED_SCOPES } from '@kun/remote-protocol'
import type { RemoteScopeName as ProtocolScopeName } from '@kun/remote-protocol'
import type { RemoteScope } from '../contracts.js'
export type RemoteScopeName = ProtocolScopeName
export type RemoteAuthority = RemoteScope & { scopes?: readonly RemoteScopeName[] }
export class RemoteScopeRequired extends Error {
  constructor(readonly requiredScope: RemoteScopeName) { super('REMOTE_SCOPE_REQUIRED') }
}
export function requireRemoteScope(scope: RemoteAuthority, required: RemoteScopeName) {
  if (required === 'personal') return
  if (!scope.scopes?.includes(required)) throw new RemoteScopeRequired(required)
}
export function hasRemoteScope(scope: RemoteAuthority, required: RemoteScopeName) { return required === 'personal' || Boolean(scope.scopes?.includes(required)) }

const requiredScopes = OPERATION_REQUIRED_SCOPES as Readonly<Record<string, readonly RemoteScopeName[]>>

// The protocol lists approvals as a legacy personal feature, not a scope of its own.
function canAccessAnswers(scope: RemoteAuthority, method: string) {
  return !scope.scopes || scope.scopes.includes('personal') || (method !== 'approval.list' && method !== 'input.resolve')
}

export function authorizeRemoteOperation(scope: RemoteAuthority, method: string, receiptRead = false) {
  if (!canAccessAnswers(scope, method)) throw new RemoteScopeRequired('personal')
  for (const required of requiredScopes[method] ?? []) {
    if (!receiptRead || !required.endsWith('.write') && !required.endsWith('.control')) requireRemoteScope(scope, required)
  }
}

export function operationAuthorized(scope: RemoteAuthority, method: string) {
  return canAccessAnswers(scope, method) && (requiredScopes[method] ?? []).every((required) => hasRemoteScope(scope, required))
}
