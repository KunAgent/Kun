import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import {
  composerSubscriptionQuotaCache,
  readComposerSubscriptionQuota,
  subscriptionQuotaSelectionKey
} from '../../hooks/composer-subscription-quota-cache'
import {
  exactProviderQuotaEntry,
  providerQuotaKey,
  providerQuotaListCache,
  PROVIDER_QUOTA_LIST_KEY,
  readProviderQuota
} from '../../hooks/provider-quota-list-cache'
import { useQuotaCacheEntry } from '../../hooks/use-quota-cache-entry'
import { QUOTA_FRESH_MS } from '../../lib/quota-cache'
import type { SourceQuotaState, SourceQuotaTarget } from './composer-source-types'

export { formatSourceQuota } from './composer-source-quota-model'

const REFRESH_COOLDOWN_MS = 5_000
const RETRY_COOLDOWN_MS = 30_000
const NO_QUOTA: SourceQuotaState = { entry: null, loading: false, refreshing: false, stale: false, failed: false }
const visible = (): boolean => typeof document !== 'undefined' && document.visibilityState !== 'hidden'

type ProviderTarget = Extract<SourceQuotaTarget, { kind: 'provider' }>

function providerSnapshot(
  target: ProviderTarget,
  targeted: ReturnType<typeof providerQuotaListCache.peek>,
  list: ReturnType<typeof providerQuotaListCache.peek>
) {
  const fromList = Boolean(list && (targeted || list.value.entries.some((item) => item.providerId === target.providerId)) &&
    (!targeted || list.writeOrder > targeted.writeOrder))
  const snapshot = fromList ? list : targeted
  return { snapshot, fromList, entry: exactProviderQuotaEntry(snapshot?.value, target.providerId, target.accountId) }
}

function useProviderQuota(target?: ProviderTarget): SourceQuotaState {
  const cache = providerQuotaListCache
  const providerId = target?.providerId ?? ''
  const accountId = target?.accountId
  const key = providerId ? providerQuotaKey(providerId) : ''
  // Subscribe to both snapshots: the panel may already know this provider.
  const targeted = useQuotaCacheEntry(cache, key)
  const complete = useQuotaCacheEntry(cache, key ? PROVIDER_QUOTA_LIST_KEY : '')
  const preview = useSyncExternalStore(cache.subscribe,
    () => key ? cache.preview(PROVIDER_QUOTA_LIST_KEY) : undefined, () => undefined)
  // A missing provider in a partial list says nothing about its availability.
  const list = complete ?? (exactProviderQuotaEntry(preview?.value, providerId, accountId) ? preview : undefined)
  const activity = useSyncExternalStore(cache.subscribe, () => cache.readState(key), () => undefined)
  const listFetching = useSyncExternalStore(cache.subscribe,
    () => Boolean(key && cache.readState(PROVIDER_QUOTA_LIST_KEY)?.fetching), () => false)
  const revision = useSyncExternalStore(cache.subscribe, cache.invalidationRevision, cache.invalidationRevision)
  const { snapshot, fromList, entry } = target ? providerSnapshot(target, targeted, list) : { snapshot: undefined, fromList: false, entry: null }
  const run = useCallback((force: boolean) => {
    if (!providerId || !visible()) return
    const current = providerSnapshot({ kind: 'provider', providerId, accountId }, cache.peek(key), cache.peek(PROVIDER_QUOTA_LIST_KEY))
    const status = cache.readState(key)
    if (status?.fetching) return
    if (force) {
      if (status?.manualAt !== undefined && Date.now() - status.manualAt < REFRESH_COOLDOWN_MS) return
    } else {
      if (status?.failedAt !== undefined && Date.now() - status.failedAt < RETRY_COOLDOWN_MS) return
      if (current.snapshot && cache.isFresh(current.snapshot) && (!current.fromList || current.entry)) return
      if (cache.readState(PROVIDER_QUOTA_LIST_KEY)?.fetching) return
    }
    void readProviderQuota(providerId, force).catch(() => { /* the shared cache records the failure */ })
  }, [providerId, accountId, key])
  useVisibleQuotaRead(key, run, revision, snapshot?.stale ?? false, listFetching)
  const refresh = useCallback(() => run(true), [run])
  if (!key) return NO_QUOTA
  const failed = activity?.failedAt !== undefined && (!fromList || activity.order > (snapshot?.writeOrder ?? 0))
  return {
    entry,
    loading: !entry && (Boolean(activity?.fetching) || (!snapshot && !failed)),
    refreshing: Boolean(activity?.fetching && activity.manual),
    stale: Boolean(entry && (snapshot?.stale || failed || entry.stale || (entry.status === 'error' && entry.metrics.length && entry.updatedAt))),
    failed: failed || entry?.status === 'error',
    refresh
  }
}

function useSubscriptionQuota(target?: Extract<SourceQuotaTarget, { kind: 'subscription' }>): SourceQuotaState {
  const cache = composerSubscriptionQuotaCache
  const request = target?.request
  const key = request ? subscriptionQuotaSelectionKey(request) : ''
  const requestRef = useRef(request)
  requestRef.current = request
  const snapshot = useQuotaCacheEntry(cache, key)
  const activity = useSyncExternalStore(cache.subscribe, () => cache.readState(key), () => undefined)
  const revision = useSyncExternalStore(cache.subscribe, cache.invalidationRevision, cache.invalidationRevision)
  const run = useCallback((force: boolean) => {
    const current = requestRef.current
    if (!current || !key || subscriptionQuotaSelectionKey(current) !== key || !visible()) return
    const held = cache.peek(key)
    const status = cache.readState(key)
    if (status?.fetching) return
    if (force) {
      if (status?.manualAt !== undefined && Date.now() - status.manualAt < REFRESH_COOLDOWN_MS) return
    } else {
      if (status?.failedAt !== undefined && Date.now() - status.failedAt < RETRY_COOLDOWN_MS) return
      if (held && cache.isFresh(held)) return
    }
    void readComposerSubscriptionQuota(current, { force, joinPending: true }).catch(() => { /* recorded in the cache */ })
  }, [key])
  useVisibleQuotaRead(key, run, revision, snapshot?.stale ?? false)
  const refresh = useCallback(() => run(true), [run])
  if (!key) return NO_QUOTA
  const failed = activity?.failedAt !== undefined
  // A transport failure cannot verify the currently signed-in native account.
  const entry = failed && !request?.accountId ? null : snapshot?.value.entry ?? null
  return {
    entry,
    loading: !entry && (Boolean(activity?.fetching) || (!snapshot && !failed)),
    refreshing: Boolean(activity?.fetching && activity.manual),
    stale: Boolean(entry && (snapshot?.stale || failed || entry.stale || (entry.status === 'error' && entry.metrics.length && entry.updatedAt))),
    failed: failed || entry?.status === 'error',
    refresh
  }
}

function useVisibleQuotaRead(
  key: string,
  run: (force: boolean) => void,
  revision: number,
  stale: boolean,
  waitingForList = false
): void {
  useEffect(() => { if (key && !waitingForList) run(false) }, [key, run, revision, stale, waitingForList])
  useEffect(() => {
    if (!key) return
    const onVisible = (): void => { if (visible()) run(false) }
    const timer = window.setInterval(onVisible, QUOTA_FRESH_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [key, run])
}

export function useSourceQuota(target: SourceQuotaTarget | undefined): SourceQuotaState {
  const provider = useProviderQuota(target?.kind === 'provider' ? target : undefined)
  const subscription = useSubscriptionQuota(target?.kind === 'subscription' ? target : undefined)
  return target?.kind === 'provider' ? provider : target?.kind === 'subscription' ? subscription : NO_QUOTA
}
