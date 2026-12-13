import type { ComposerSource, SourceQuotaTarget } from './composer-source-types'

export function sourceQuotaTarget(source: ComposerSource, model: string): SourceQuotaTarget {
  if (!source.failoverQuotaModelIds?.length) return source.quota
  const key = model.trim().toLowerCase()
  return source.failoverQuotaModelIds.some((id) => id.trim().toLowerCase() === key)
    ? { kind: 'pool' }
    : source.quota
}
