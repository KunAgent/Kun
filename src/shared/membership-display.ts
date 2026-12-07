import type { AccountEntitlements } from '@kun/remote-protocol'

export type MembershipDisplay = AccountEntitlements & { servedAt?: number }

/** Remaining lifetime at the server, anchored to this request's monotonic start. */
export function displayExpiry(value: MembershipDisplay, started: number): number {
  if (value.status !== 'active' || !value.expiresAt) return Infinity
  const checked = Date.parse(value.checkedAt)
  const served = value.servedAt
  const server = typeof served === 'number' && Number.isSafeInteger(served) ? Math.max(checked, served) : checked
  return started + (Date.parse(value.expiresAt) - server)
}
