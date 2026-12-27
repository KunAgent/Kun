import { AlertCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { PROVIDER_QUOTA_LIST_KEY, providerQuotaListCache, readProviderQuotaList } from '../../hooks/provider-quota-list-cache'
import { useQuotaCacheEntry } from '../../hooks/use-quota-cache-entry'
import { useChatStore } from '../../store/chat-store'
import { QuotaBoard, useMinuteClock } from '../usage/QuotaBoard'
import { QuotaSummaryList } from '../usage/QuotaSummaryList'
import { ProviderQuotaLoading } from './ProviderQuotaLoading'

export type ProviderQuotaPanelStatus = {
  loading: boolean
  refreshing?: boolean
  refreshedAt?: string
  hasError?: boolean
}

export type ProviderQuotaPanelProps = {
  refreshKey?: unknown
  detailed?: boolean
  /** Reads again on its own while shown, as the vendors' windows move. */
  active?: boolean
  onStatusChange?: (status: ProviderQuotaPanelStatus) => void
}

const AUTO_REFRESH_MS = 3 * 60_000

export function ProviderQuotaPanel({
  refreshKey,
  detailed = false,
  active = true,
  onStatusChange
}: ProviderQuotaPanelProps = {}): ReactElement {
  const { t } = useTranslation('common')
  // The answer lives in the cache every quota surface shares: it is shown at
  // once when held, and only read again when it is no longer fresh.
  const entry = useQuotaCacheEntry(providerQuotaListCache, PROVIDER_QUOTA_LIST_KEY)
  const revision = useSyncExternalStore(providerQuotaListCache.subscribe, providerQuotaListCache.invalidationRevision)
  const preview = useSyncExternalStore(providerQuotaListCache.subscribe,
    () => providerQuotaListCache.preview(PROVIDER_QUOTA_LIST_KEY))
  const result = entry?.value ?? preview?.value ?? null
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef<{ manual: boolean; revision: number } | null>(null)
  const firstRefreshKey = useRef(refreshKey)
  // Read through a ref so a language change does not count as a refresh.
  const tRef = useRef(t)
  tRef.current = t

  const refresh = useCallback(async (manual = false): Promise<void> => {
    // Manual refresh can replace a quiet read, but the superseded read must not clear its status.
    if (inFlight.current?.revision === revision && (!manual || inFlight.current.manual)) return
    const request = { manual, revision }
    inFlight.current = request
    setRefreshing(manual)
    setLoading(!manual && !providerQuotaListCache.peek(PROVIDER_QUOTA_LIST_KEY))
    setError('')
    try {
      if (typeof window.kunGui?.listProviderQuotas !== 'function') {
        throw new Error(tRef.current('providerQuotaUnavailable'))
      }
      await readProviderQuotaList({ force: manual })
    } catch (cause) {
      if (inFlight.current === request) {
        setError(cause instanceof Error && cause.message ? cause.message : tRef.current('providerQuotaLoadFailed'))
      }
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [revision])

  // Visited workbench tabs stay mounted, so reopening must revalidate the cache.
  useEffect(() => {
    if (!active) return
    const manual = firstRefreshKey.current !== refreshKey
    firstRefreshKey.current = refreshKey
    void refresh(manual)
  }, [active, refresh, refreshKey])

  // Expiry can remove the snapshot between polls. Other quota surfaces can also mark it stale.
  const needsRead = !entry || entry.stale
  useEffect(() => {
    if (active && needsRead) void refresh()
  }, [active, needsRead, refresh])

  useEffect(() => {
    if (!active || typeof document === 'undefined') return
    const ownerDocument = document
    const refreshIfVisible = (): void => {
      if (ownerDocument.visibilityState === 'visible') void refresh()
    }
    const timer = window.setInterval(refreshIfVisible, AUTO_REFRESH_MS)
    ownerDocument.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(timer)
      ownerDocument.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [active, refresh])

  const pending = loading || refreshing || (!result && !error)
  const refreshingHeld = refreshing && result !== null
  const staleError = Boolean(error && result !== null)
  const refreshedAt = entry?.value.refreshedAt
  useEffect(() => {
    onStatusChange?.({
      loading: pending,
      ...(refreshingHeld ? { refreshing: true } : {}),
      ...(refreshedAt ? { refreshedAt } : {}),
      ...(staleError ? { hasError: true } : {})
    })
  }, [onStatusChange, pending, refreshedAt, refreshingHeld, staleError])

  const openDashboard = (url: string): void => {
    if (typeof window.kunGui?.openExternal === 'function') void window.kunGui.openExternal(url)
  }
  const openProviders = (): void => useChatStore.getState().openSettings('providers')
  const now = useMinuteClock()
  const actions = {
    retrying: refreshing,
    onRetry: () => void refresh(true),
    onOpenDashboard: openDashboard,
    onFix: openProviders,
    fixLabel: t('usagePanelOpenProviders'),
    onAddProvider: openProviders
  }

  return (
    <section
      aria-label={t('usagePanelTabQuota')}
      className="provider-quota-panel ds-no-drag"
      data-provider-quota-panel
    >
      <div
        data-provider-quota-scroller
        className="usage-panel-scroller"
        onWheel={(event) => event.stopPropagation()}
      >
        {result ? (
          <>
            {error ? (
              <div role="alert" className="usage-panel-alert is-inline" title={error}>
                <AlertCircle aria-hidden="true" strokeWidth={1.8} />
                <span className="kq-grow">{t('usagePanelStaleData')}</span>
                <button
                  type="button"
                  className="kq-text-button usage-panel-alert-retry"
                  onClick={() => void refresh(true)}
                  disabled={refreshing}
                >
                  {t('usagePanelRetry')}
                </button>
              </div>
            ) : null}
            {detailed ? (
              <QuotaBoard result={result} variant="bars" {...actions} />
            ) : (
              <QuotaSummaryList result={result} now={now} {...actions} />
            )}
            {!entry && preview ? <ProviderQuotaLoading partial /> : null}
          </>
        ) : pending ? (
          <ProviderQuotaLoading waitingForData={loading || refreshing} />
        ) : (
          <div className="kq-card provider-quota-load-error">
            <span className="provider-quota-load-error-icon">
              <AlertCircle aria-hidden="true" size={16} strokeWidth={1.8} />
            </span>
            <div>
              <div role="alert" title={error}>
                <strong>{t('usagePanelQuotaLoadFailed')}</strong>
                <p>{t('usagePanelQuotaRetryHint')}</p>
              </div>
              <button type="button" className="kq-chip-button provider-quota-retry"
                onClick={() => void refresh(true)}>
                {t('usagePanelRetry')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
