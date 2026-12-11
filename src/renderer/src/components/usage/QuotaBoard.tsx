import { Gauge } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProviderQuotaListResult } from '@shared/provider-quota'
import { QuotaPaceLegend } from './QuotaMeter'
import { QuotaCompactList, QuotaOverviewCard } from './QuotaOverview'
import {
  QuotaAllowanceCard,
  QuotaLayoutToggle,
  QuotaModeToggle,
  QuotaProblemList,
  QuotaSectionHead,
  QuotaUnsupportedNote,
  type QuotaCardVariant
} from './QuotaSections'
import { classifyQuotaEntries, collectLowQuotaAlerts, quotaPace } from './quota-view-model'
import { useExpandedQuotaCards, useQuotaDisplayMode, useQuotaLayoutMode } from './use-quota-display'

export type QuotaBoardProps = {
  result: ProviderQuotaListResult
  variant: QuotaCardVariant
  retrying: boolean
  onRetry: () => void
  onOpenDashboard?: (url: string) => void
  /** Where a provider that needs signing in or a key is sent. */
  onFix?: () => void
  fixLabel?: string
  /** Shown when nothing is configured: where providers are added. */
  onAddProvider?: () => void
}

const HIGHLIGHT_MS = 1_400

/** Two cards' outlines while the vendors answer, so the page does not jump. */
export function QuotaBoardSkeleton({ label }: { label: string }): ReactElement {
  return (
    <div className="kq-board" role="status" aria-busy="true" aria-label={label}>
      {[0, 1].map((index) => (
        <div key={index} className="kq-card kq-skeleton" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  )
}

/** Ticks once a minute so countdowns and pace lines stay current. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/**
 * Every provider's allowance on one page: a top overview for tight windows and
 * instant balances, subscriptions sorted tightest-first in card or compact view,
 * providers needing user action, and a quiet footnote for unsupported entries.
 */
export function QuotaBoard({
  result,
  variant,
  retrying,
  onRetry,
  onOpenDashboard,
  onFix,
  fixLabel,
  onAddProvider
}: QuotaBoardProps): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale = i18n.resolvedLanguage
  const [mode, setMode] = useQuotaDisplayMode()
  const [layout, setLayout] = useQuotaLayoutMode()
  const [expanded, toggleExpanded] = useExpandedQuotaCards()
  const [compactExpanded, setCompactExpanded] = useState<Map<string, boolean>>(() => new Map())
  const [healthyCollapsed, setHealthyCollapsed] = useState(false)
  const [highlightedProvider, setHighlightedProvider] = useState<string | null>(null)
  const boardRef = useRef<HTMLDivElement | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const now = useMinuteClock()
  const sections = useMemo(() => classifyQuotaEntries(result.entries), [result.entries])
  const alerts = useMemo(() => collectLowQuotaAlerts(sections.allowances), [sections.allowances])
  const toggleMode = useCallback((): void => setMode(mode === 'used' ? 'left' : 'used'), [mode, setMode])
  const showPaceLegend = useMemo(
    () => layout === 'cards' && variant === 'bars' && sections.allowances.some((entry) =>
      entry.metrics.some((metric) => quotaPace(metric, now) !== undefined)
    ),
    [layout, now, sections.allowances, variant]
  )

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current)
  }, [])

  const handleToggleCompactRow = useCallback((providerId: string, currentlyOpen: boolean): void => {
    setCompactExpanded((current) => {
      const next = new Map(current)
      next.set(providerId, !currentlyOpen)
      return next
    })
  }, [])

  const handleSelectProvider = useCallback((providerId: string): void => {
    if (layout === 'compact') {
      setHealthyCollapsed(false)
      setCompactExpanded((current) => {
        const next = new Map(current)
        next.set(providerId, true)
        return next
      })
    }
    setHighlightedProvider(providerId)
    if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedProvider((current) => (current === providerId ? null : current))
    }, HIGHLIGHT_MS)
    const root = boardRef.current
    if (!root || typeof root.querySelectorAll !== 'function') return
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-quota-provider]'))
      .find((node) => node.dataset.quotaProvider === providerId && !node.classList.contains('kq-balance'))
    target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [layout])

  const shown = sections.allowances.length + sections.balances.length + sections.problems.length

  if (shown === 0) {
    return (
      <div ref={boardRef} className="kq-board" data-variant={variant}>
        <div className="kq-empty">
          <span className="kq-empty-icon"><Gauge aria-hidden="true" strokeWidth={1.7} /></span>
          <strong>{t(sections.unsupported.length ? 'usagePanelQuotaNoneReadable' : 'usagePanelQuotaEmpty')}</strong>
          <p>{t('usagePanelQuotaEmptyHint')}</p>
          {onAddProvider ? (
            <button type="button" className="kq-chip-button is-primary" onClick={onAddProvider}>
              {t('usagePanelAddProvider')}
            </button>
          ) : null}
        </div>
        {sections.unsupported.length ? <QuotaUnsupportedNote entries={sections.unsupported} locale={locale} /> : null}
      </div>
    )
  }

  return (
    <div ref={boardRef} className="kq-board" data-variant={variant} data-layout={layout}>
      <QuotaOverviewCard
        alerts={alerts}
        balances={sections.balances}
        mode={mode}
        now={now}
        locale={locale}
        onSelectProvider={handleSelectProvider}
        onOpenDashboard={onOpenDashboard}
      />
      {sections.allowances.length ? (
        <section className="kq-section" aria-label={t('usagePanelSubscriptions')}>
          <QuotaSectionHead label={t('usagePanelSubscriptions')} count={sections.allowances.length}>
            <div className="kq-section-controls">
              {variant === 'bars' ? <QuotaLayoutToggle layout={layout} onChange={setLayout} /> : null}
              <QuotaModeToggle mode={mode} onChange={setMode} />
            </div>
          </QuotaSectionHead>
          {showPaceLegend ? <QuotaPaceLegend mode={mode} /> : null}
          {variant === 'bars' && layout === 'compact' ? (
            <QuotaCompactList
              entries={sections.allowances}
              mode={mode}
              now={now}
              locale={locale}
              expandedOverrides={compactExpanded}
              onToggleRow={handleToggleCompactRow}
              healthyCollapsed={healthyCollapsed}
              onToggleHealthy={() => setHealthyCollapsed((value) => !value)}
              highlightedProvider={highlightedProvider}
              onToggleMode={toggleMode}
              onOpenDashboard={onOpenDashboard}
            />
          ) : (
            sections.allowances.map((entry) => (
              <QuotaAllowanceCard
                key={entry.providerId}
                entry={entry}
                variant={variant}
                mode={mode}
                onToggleMode={toggleMode}
                onChangeMode={setMode}
                now={now}
                locale={locale}
                expanded={expanded.has(entry.providerId)}
                highlighted={highlightedProvider === entry.providerId}
                onToggleExpanded={() => toggleExpanded(entry.providerId)}
                onOpenDashboard={onOpenDashboard}
              />
            ))
          )}
        </section>
      ) : null}
      {sections.problems.length ? (
        <section className="kq-section" aria-label={t('usagePanelNeedsAttention')}>
          <QuotaSectionHead label={t('usagePanelNeedsAttention')} count={sections.problems.length} />
          <QuotaProblemList
            entries={sections.problems}
            mode={mode}
            now={now}
            locale={locale}
            retrying={retrying}
            onRetry={onRetry}
            onOpenDashboard={onOpenDashboard}
            onFix={onFix}
            fixLabel={fixLabel}
          />
        </section>
      ) : null}
      {sections.unsupported.length ? <QuotaUnsupportedNote entries={sections.unsupported} locale={locale} /> : null}
    </div>
  )
}
