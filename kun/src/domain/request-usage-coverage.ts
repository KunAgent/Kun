import type { UsageSnapshot } from '../contracts/usage.js'

/** Inspect request-local evidence before the thread ledger drops attempts.
 * A priced, successful retry cannot establish coverage for an earlier send.
 * Only flags, never raw identifiers, may travel with cumulative telemetry. */
export function requestUsageGaps(usage: UsageSnapshot) {
  const accounting = usage.attemptAccounting
  const attempts = accounting?.attempts.filter(attempt => attempt.dispatched) ?? []
  const incompleteUsage = usage.gateway?.tokenUsage === 'unavailable' || !!(accounting &&
    (!accounting.responseUsageKnown || !accounting.usageKnown || attempts.some(attempt => !attempt.usageKnown)))
  const incompleteCache = attempts.some(({ usage }) => !usage || usage.cacheHitTokens === undefined ||
    usage.cacheMissTokens === undefined || usage.cacheHitTokens + usage.cacheMissTokens === 0)
  const incompleteCost = attempts.some(attempt => attempt.usage?.costUsd === undefined)
  return { incompleteUsage, incompleteCache, incompleteCost }
}
