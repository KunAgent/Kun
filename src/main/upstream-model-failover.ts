import {
  failoverGroupFallbackTargets,
  failoverGroupMemberTargets,
  indexFailoverGroupsByMember
} from '../../kun/src/adapters/model/route-pool-failover-groups.js'
import { ModelFailoverGroupSchema } from '../../kun/src/contracts/model-route-pool.js'
import type { ModelProviderModelGroup } from '../shared/model-provider-model-group'

/** Keep only model IDs whose configured routing can invalidate an exact quota. */
export function projectFailoverQuotaHints(groups: ModelProviderModelGroup[], rawFailover: unknown): ModelProviderModelGroup[] {
  const parsed = ModelFailoverGroupSchema.array().safeParse(rawFailover)
  if (!parsed.success || !parsed.data.length) return groups
  const byMember = indexFailoverGroupsByMember(parsed.data)
  return groups.map((group) => {
    if (group.providerId === 'route-gateway:local') return group
    const providerId = key(group.providerId)
    const failover = byMember.get(providerId)
    if (!failover) return group
    const fallbacks = failoverGroupFallbackTargets(failover)
    // Match per-request target synthesis, not the current health/order or the
    // catalog's model-name overlap. A pool with only the selected pair still
    // has one quota owner. A fallback can change the provider or the model.
    const failoverQuotaModelIds = group.modelIds.filter((modelId) =>
      [...failoverGroupMemberTargets(failover, modelId, providerId), ...fallbacks].some((target) =>
        key(target.providerId) !== providerId || key(target.modelId) !== key(modelId)))
    return failoverQuotaModelIds.length ? { ...group, failoverQuotaModelIds } : group
  })
}

function key(value: string): string {
  return value.trim().toLowerCase()
}
