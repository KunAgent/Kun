import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { KubaiRefresh as RefreshCw } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'

export const THREAD_HYDRATION_SLOW_MS = 15_000

export function ThreadHydrationGate({
  loading,
  catchingUp = false,
  trustedContentVisible = false,
  presentationKey = null,
  children
}: {
  loading: boolean
  catchingUp?: boolean
  trustedContentVisible?: boolean
  presentationKey?: string | null
  children: ReactNode
}): ReactElement {
  const [revealedKey, setRevealedKey] = useState<string | null>(() =>
    loading ? null : presentationKey
  )
  const committedKeyRef = useRef(presentationKey)
  const waitingForPaint = !trustedContentVisible && (
    loading || Boolean(presentationKey && revealedKey !== presentationKey)
  )

  useLayoutEffect(() => {
    const keyChanged = committedKeyRef.current !== presentationKey
    committedKeyRef.current = presentationKey
    if (!presentationKey) return
    if (loading || keyChanged) setRevealedKey(null)
    if (loading) return
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setRevealedKey(presentationKey)
      return
    }
    let firstFrame: number | null = null
    let secondFrame: number | null = null
    firstFrame = window.requestAnimationFrame(() => {
      firstFrame = null
      secondFrame = window.requestAnimationFrame(() => {
        secondFrame = null
        setRevealedKey(presentationKey)
      })
    })
    return () => {
      if (firstFrame !== null) window.cancelAnimationFrame(firstFrame)
      if (secondFrame !== null) window.cancelAnimationFrame(secondFrame)
    }
  }, [loading, presentationKey])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        className={`flex min-h-0 flex-1 flex-col ${waitingForPaint ? 'pointer-events-none' : ''}`}
        aria-hidden={waitingForPaint || undefined}
        inert={waitingForPaint || undefined}
      >
        {children}
      </div>
      {waitingForPaint ? <ThreadHydrationLoading /> : null}
      {!waitingForPaint && catchingUp ? <ThreadHydrationLoading compact /> : null}
    </div>
  )
}

export function ThreadHydrationLoading({ compact = false }: { compact?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const activeThreadId = useChatStore((state) => state.activeThreadId)
  const recoverActiveTurn = useChatStore((state) => state.recoverActiveTurn)
  const [takingLong, setTakingLong] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)

  useEffect(() => {
    setTakingLong(false)
    const timer = setTimeout(() => setTakingLong(true), THREAD_HYDRATION_SLOW_MS)
    return () => clearTimeout(timer)
  }, [activeThreadId, retryNonce])

  const retry = (): void => {
    setRetryNonce((value) => value + 1)
    void recoverActiveTurn?.({ reason: 'manual_retry' })
  }

  return (
    <div
      data-testid="thread-hydration-loading"
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={
        compact
          ? 'pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center px-4'
          : 'pointer-events-auto absolute inset-0 z-20 flex select-none items-center justify-center bg-ds-canvas px-6'
      }
    >
      <div className="ds-thread-loading-bar" aria-hidden="true" />
      {takingLong ? (
        <div
          className={
            compact
              ? 'ds-thread-loading-slow pointer-events-auto mt-3 flex items-center gap-2 rounded-2xl border border-ds-border bg-ds-card/95 px-3 py-1.5 text-[12px] shadow-sm backdrop-blur'
              : 'ds-thread-loading-slow flex max-h-full flex-col items-center gap-1.5 overflow-y-auto py-3 text-center text-[13px]'
          }
        >
          <p className="font-medium text-ds-ink">{t('threadHydrationTakingLongTitle')}</p>
          <p className={compact ? 'sr-only' : 'max-w-xs text-[12.5px] leading-5 text-ds-muted'}>
            {t('threadHydrationTakingLongDescription')}
          </p>
          {activeThreadId ? (
            <button
              type="button"
              data-testid="thread-hydration-retry"
              onClick={retry}
              className={`inline-flex shrink-0 items-center gap-1.5 border border-ds-border font-medium text-ds-ink transition-colors hover:bg-ds-hover ${
                compact ? 'rounded-full px-2 py-0.5 text-[11px]' : 'mt-1.5 rounded-md px-3 py-1.5 text-[12.5px]'
              }`}
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
              {t('threadHydrationRetry')}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <span className="sr-only">{t('threadHydrationLoadingTitle')}</span>
          <span className="sr-only">{t('threadHydrationLoadingDescription')}</span>
        </>
      )}
    </div>
  )
}
