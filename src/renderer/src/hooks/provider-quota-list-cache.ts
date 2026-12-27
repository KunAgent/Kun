import type { ProviderQuotaEntry, ProviderQuotaListResult } from '@shared/provider-quota'
import { QuotaCache } from '../lib/quota-cache'

/** Every provider's allowance, as the right panel lists them: one answer for the whole workbench. */
export const providerQuotaListCache = new QuotaCache<ProviderQuotaListResult>({ accountScoped: true })
export const PROVIDER_QUOTA_LIST_KEY = 'all'

/** Served from the shared cache while fresh; `force` asks the vendors again. */
export function readProviderQuotaList({ force = false }: { force?: boolean } = {}): Promise<ProviderQuotaListResult> {
  const cache = providerQuotaListCache
  const key = PROVIDER_QUOTA_LIST_KEY
  return cache.load(key, async (publishPreview) => {
    // Only a slow cold open needs a preview. The runtime may already have
    // individual answers from the composer, tray or this ongoing list itself.
    let timer: ReturnType<typeof setTimeout> | undefined
    if (!force && !cache.peek(key)) {
      const revision = cache.invalidationRevision()
      const preview = async (retry: boolean): Promise<void> => {
        const current = (): boolean => revision === cache.invalidationRevision() &&
          Boolean(cache.readState(key)?.fetching && !cache.readState(key)?.manual)
        if (!current()) return
        try {
          const partial = await window.kunGui.listProviderQuotas({ cachedOnly: true })
          if (partial.entries.some((entry) => entry.status === 'available' && entry.metrics.length)) {
            publishPreview(partial)
          } else if (retry && current()) {
            timer = setTimeout(() => void preview(false), 1_500)
          }
        } catch { /* A preview is optional. Only the complete read can fail the panel. */ }
      }
      timer = setTimeout(() => void preview(true), 350)
    }
    try {
      const next = await window.kunGui.listProviderQuotas(force ? { forceRefresh: true } : undefined)
      if (!next) throw new Error('')
      return next
    } finally {
      clearTimeout(timer)
    }
  }, force)
}

export function providerQuotaKey(providerId: string): string {
  return JSON.stringify(['provider', providerId])
}

export function exactProviderQuotaEntry(
  result: ProviderQuotaListResult | undefined,
  providerId: string,
  accountId?: string
): ProviderQuotaEntry | null {
  return result?.entries.find((entry) => entry.providerId === providerId && entry.accountId === accountId) ?? null
}

/** A provider lookup is shared across consumers; account matching is done on read. */
export function readProviderQuota(providerId: string, force: boolean, joinPending = true): Promise<ProviderQuotaListResult> {
  const cache = providerQuotaListCache
  const key = providerQuotaKey(providerId)
  const revision = cache.invalidationRevision()
  const listAtStart = cache.peek(PROVIDER_QUOTA_LIST_KEY)
  const read = cache.load(key, async () => {
    const next = await window.kunGui.listProviderQuotas({ providerId, ...(force ? { forceRefresh: true } : {}) })
    if (!next) throw new Error('')
    return { ...next, entries: next.entries.filter((entry) => entry.providerId === providerId) }
  }, force, joinPending)
  // Update only a provider the right panel already listed; a targeted answer
  // must never be published as a complete provider list or refresh its TTL.
  return read.then((next) => {
    if (cache.invalidationRevision() === revision && cache.peek(key)?.value === next &&
      cache.peek(PROVIDER_QUOTA_LIST_KEY)?.writeOrder === listAtStart?.writeOrder) {
      cache.update(PROVIDER_QUOTA_LIST_KEY, (list) => {
        const index = list.entries.findIndex((entry) => entry.providerId === providerId)
        if (index < 0 || list.entries[index] === next.entries[0]) return list
        return { ...list, entries: list.entries.flatMap((entry, position) =>
          position === index ? next.entries.map((item) =>
            entry.localCost && item.accountId === entry.accountId ? { ...item, localCost: entry.localCost } : item
          ) : entry.providerId === providerId ? [] : [entry]) }
      })
    }
    return next
  })
}

export function clearProviderQuotaListCache(): void { providerQuotaListCache.clear() }
