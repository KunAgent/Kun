import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, ArrowUpRight, Check, ChevronDown, ClipboardList, ListChecks, SlidersHorizontal, Sparkles, Wrench, X } from 'lucide-react'
import { compareVersions, firstSentence, isCatchAllItem, pickHighlights, type ReleaseNoteItem } from '@shared/release-notes-summary'
import kunCheerUrl from '../../../../asset/img/kun_cheer.png'
import kunMagicUrl from '../../../../asset/img/kun_magic.png'
import { openArtifactsPage } from '../../artifacts/artifact-library-store'
import type { WhatsNewContent } from './whats-new-content'
import { WhatsNewArtifactsSpotlight } from './WhatsNewArtifactsSpotlight'
import { WhatsNewDriveHighlights, type WhatsNewDriveDestination } from './WhatsNewDriveHighlights'
import { WhatsNewEverydayHighlights, type WhatsNewEverydayDestination } from './WhatsNewEverydayHighlights'
import { WhatsNewOlderVersions } from './WhatsNewOlderVersions'
import { WhatsNewPlanningPreview } from './WhatsNewPlanningPreview'
import { WhatsNewReleaseHighlights } from './WhatsNewReleaseHighlights'
import { WhatsNewResearchHighlights, type WhatsNewResearchDestination } from './WhatsNewResearchHighlights'
import { WhatsNewStudioHighlights, type WhatsNewStudioDestination } from './WhatsNewStudioHighlights'
import { WhatsNewWorkbenchHighlights } from './WhatsNewWorkbenchHighlights'
import './whats-new-workbench.css'
import './whats-new-research.css'
import './whats-new-everyday.css'
import './whats-new-planning.css'
import './whats-new-studio.css'
import { SPOTLIGHT_HIGHLIGHT_LIMIT, whatsNewSpotlight } from './whats-new-spotlights'

export type WhatsNewDestination =
  | WhatsNewResearchDestination
  | WhatsNewEverydayDestination
  | WhatsNewStudioDestination
  | WhatsNewDriveDestination

type Props = {
  content: WhatsNewContent
  onClose: () => void
  onNavigate?: (destination: WhatsNewDestination) => void
}

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
const PLANNING_HIGHLIGHT_ICONS = [ListChecks, ClipboardList, SlidersHorizontal] as const
const RELEASE_LAYOUT_TITLES = {
  workbench: 'whatsNewWorkbenchTitle',
  research: 'whatsNewResearchTitle',
  everyday: 'whatsNewEverydayTitle',
  planning: 'whatsNewPlanningTitle',
  studio: 'whatsNewStudioTitle'
} as const

function openChangelog(url: string): void {
  void window.kunGui?.openExternal?.(url)
}

function FixRow({ item, workbench = false }: { item: ReleaseNoteItem; workbench?: boolean }): ReactElement {
  const body = item.body ? firstSentence(item.body, workbench ? 100 : 64) : ''
  if (workbench) {
    return (
      <li>
        <Check size={17} strokeWidth={1.7} aria-hidden="true" />
        <div>{item.title ? <strong>{item.title}</strong> : null}<p>{body}</p></div>
      </li>
    )
  }
  return (
    <li>
      {item.title ? <strong>{item.title}</strong> : null}
      {item.title && body ? <span aria-hidden="true"> · </span> : null}
      {body}
    </li>
  )
}

export default function WhatsNewDialog(props: Props): ReactElement {
  const { content, onClose, onNavigate } = props
  const summary = content.current
  const version = content.version.trim().replace(/^v/i, '')
  // New releases use the shared deck without a per-version entry. Keep past editions intact.
  if (summary && compareVersions(version, '0.4.11') > 0 && (summary.features.length || summary.fixes.length)) {
    return (
      <WhatsNewReleaseHighlights
        key={version} content={content} summary={summary} onClose={onClose}
        onChangelog={() => openChangelog(content.changelogUrl)}
      />
    )
  }
  if (version === '0.4.11' && summary && summary.features.length >= 3) {
    return (
      <WhatsNewDriveHighlights
        content={content}
        summary={summary}
        onClose={onClose}
        onChangelog={() => openChangelog(content.changelogUrl)}
        onSelect={(destination) => {
          onClose()
          onNavigate?.(destination)
        }}
      />
    )
  }
  return <ReleaseSummaryDialog {...props} />
}

function ReleaseSummaryDialog({ content, onClose: dismiss, onNavigate }: Props): ReactElement {
  const { t } = useTranslation('common')
  const titleId = useId()
  const highlightsId = useId()
  const featuresId = useId()
  const fixesId = useId()
  const dialogRef = useRef<HTMLElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const summary = content.current
  const spotlight = summary ? whatsNewSpotlight(content.version) : null
  const picked = useMemo(() => (summary
    ? pickHighlights(summary, spotlight ? { exclude: spotlight.covers, limit: SPOTLIGHT_HIGHLIGHT_LIMIT } : {})
    : null), [spotlight, summary])
  const fixesOnly = Boolean(summary && !spotlight && !picked?.highlights.length && summary.fixes.length)
  const releaseVersion = content.version.trim().replace(/^v/i, '')
  const workbench = releaseVersion === '0.4.4' && (summary?.features.length ?? 0) >= 3
  const research = releaseVersion === '0.4.6' && (summary?.features.length ?? 0) >= 3
  const everyday = releaseVersion === '0.4.7' && (summary?.features.length ?? 0) >= 3
  const studio = releaseVersion === '0.4.10' && (summary?.features.length ?? 0) >= 3
  const editorial = workbench || research || everyday || studio
  const planning = releaseVersion === '0.4.9' && (picked?.highlights.length ?? 0) >= 3
  const layout = workbench
    ? 'workbench'
    : research
      ? 'research'
      : everyday
        ? 'everyday'
        : planning
          ? 'planning'
          : studio
            ? 'studio'
            : undefined
  const titleKey = layout ? RELEASE_LAYOUT_TITLES[layout] : fixesOnly ? 'whatsNewPatchTitle' : 'whatsNewTitle'
  const [featuresOpen, setFeaturesOpen] = useState(false)
  const [fixesOpen, setFixesOpen] = useState(fixesOnly)
  const showFeatureDetails = spotlight?.id === 'artifacts' || releaseVersion === '0.4.5' || research || everyday || planning || studio
  const otherFeatures = summary && showFeatureDetails
    ? summary.features.filter((item) => !spotlight?.covers.test(item.title) && !isCatchAllItem(item)).slice(picked?.highlights.length ?? 0)
    : []
  const fixesRef = useRef<HTMLDivElement>(null)
  const skipped = content.older.length
  const onClose = dismiss
  const openArtifacts = useCallback((): void => {
    dismiss()
    openArtifactsPage()
  }, [dismiss])
  const selectEditorialFeature = useCallback((destination: WhatsNewDestination): void => {
    dismiss()
    onNavigate?.(destination)
  }, [dismiss, onNavigate])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    primaryRef.current?.focus()
    return () => previousFocus?.focus?.()
  }, [])

  useEffect(() => {
    if (fixesOpen && !fixesOnly) {
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      fixesRef.current?.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' })
    }
  }, [fixesOnly, fixesOpen])

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !dialogRef.current) return
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter((element) => !element.closest('[hidden]'))
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const closeButton = (
    <button type="button" className="kun-wn-x" aria-label={t('whatsNewClose')} onClick={onClose}>
      <X className="h-4 w-4" strokeWidth={2} aria-hidden />
    </button>
  )

  if (!summary) {
    return (
      <div className="kun-wn ds-no-drag">
        <div className="kun-wn-scrim" aria-hidden="true" onClick={onClose} />
        <section
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="kun-wn-dialog kun-wn-dialog--empty"
          data-whats-new-dialog="missing"
          onKeyDown={onKeyDown}
        >
          {closeButton}
          <div className="kun-wn-empty-content">
            <div className="kun-wn-empty-heading">
              <div>
                <div className="kun-wn-empty-version">Kun {content.version}</div>
                <div className="kun-wn-empty-ready"><Check size={14} aria-hidden="true" />{t('whatsNewMissingReady')}</div>
              </div>
              <img className="kun-wn-empty-art" src={kunMagicUrl} alt="" draggable={false} />
            </div>
            <h2 id={titleId} className="kun-wn-empty-title">{t('whatsNewMissingTitle')}</h2>
            <p className="kun-wn-empty-body">{t('whatsNewMissingBody')}</p>
          </div>
          <div className="kun-wn-empty-actions">
            <button type="button" className="kun-wn-secondary" onClick={onClose}>{t('whatsNewMissingContinue')}</button>
            <button
              ref={primaryRef}
              type="button"
              className="kun-wn-primary"
              onClick={() => {
                openChangelog(content.changelogUrl)
                onClose()
              }}
            >
              {t('whatsNewViewChangelog')}
            </button>
          </div>
        </section>
      </div>
    )
  }

  const highlights = picked?.highlights ?? []
  const alsoUpdated = workbench
    ? ['whatsNewWorkbenchAlsoTours', 'whatsNewWorkbenchAlsoConnections', 'whatsNewWorkbenchAlsoAssistants', 'whatsNewWorkbenchAlsoStorage'].map((key) => t(key))
    : picked?.alsoUpdated ?? []

  return (
    <div className="kun-wn ds-no-drag">
      <div className="kun-wn-scrim" aria-hidden="true" onClick={onClose} />
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="kun-wn-dialog"
        data-whats-new-dialog={fixesOnly ? 'patch' : skipped ? 'skipped' : 'release'}
        data-variant={fixesOnly ? 'patch' : undefined}
        data-release-layout={layout}
        data-spotlight={spotlight?.id}
        onKeyDown={onKeyDown}
      >
        <header className="kun-wn-hero">
          {planning ? <WhatsNewPlanningPreview /> : (
            <>
              <span className="kun-wn-glow" aria-hidden="true" />
              <img className="kun-wn-art" src={kunCheerUrl} alt="" draggable={false} />
            </>
          )}
          <div className="kun-wn-heading">
            {workbench ? (
              <div className="kun-wn-workbench-meta">
                <strong>Kun {content.version}</strong>
                <span>{t('whatsNewReady')}</span>
                {content.previousVersion ? (
                  <span className="kun-wn-path"><span>{content.previousVersion}</span><ArrowRight size={12} aria-hidden="true" /><span>{content.version}</span></span>
                ) : null}
              </div>
            ) : research || everyday || planning || studio ? (
              <div className="kun-wn-workbench-meta">
                <strong>Kun {content.version}</strong>
                <span className="kun-wn-research-pill">
                  <Check size={12} strokeWidth={2.5} aria-hidden="true" />
                  {skipped ? t('whatsNewSkipped', { n: skipped + 1 }) : t('whatsNewReady')}
                </span>
                {content.previousVersion ? (
                  <span className="kun-wn-path"><span>{content.previousVersion}</span><ArrowRight size={12} aria-hidden="true" /><span>{content.version}</span></span>
                ) : null}
              </div>
            ) : fixesOnly ? null : (
              <span className="kun-wn-badge">
                <Check className="h-3 w-3" strokeWidth={2.6} aria-hidden />
                {skipped ? t('whatsNewSkipped', { n: skipped + 1 }) : t('whatsNewBadge')}
              </span>
            )}
            <h2 id={titleId} className="kun-wn-title">
              {t(titleKey, { version: content.version })}
            </h2>
            {workbench ? <p className="kun-wn-workbench-description">{t('whatsNewWorkbenchBody')}</p> : research ? (
              <p className="kun-wn-workbench-description">{t('whatsNewResearchBody')}</p>
            ) : everyday ? (
              <p className="kun-wn-workbench-description">{t('whatsNewEverydayBody')}</p>
            ) : studio ? (
              <p className="kun-wn-workbench-description">{t('whatsNewStudioBody')}</p>
            ) : planning ? (
              summary.intro ? <p className="kun-wn-planning-intro">{summary.intro}</p> : null
            ) : content.previousVersion ? (
              <div className="kun-wn-path">
                <span>{content.previousVersion}</span>
                <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
                <strong>{content.version}</strong>
                {fixesOnly ? <span className="kun-wn-path-note">{t('whatsNewPatchSubtitle')}</span> : null}
              </div>
            ) : fixesOnly ? <div className="kun-wn-path">{t('whatsNewPatchSubtitle')}</div> : null}
          </div>
          {closeButton}
        </header>

        <div className="kun-wn-body">
          {summary.intro && !fixesOnly && !editorial && !planning ? <p className="kun-wn-intro">{summary.intro}</p> : null}

          {workbench ? <WhatsNewWorkbenchHighlights /> : null}
          {research ? <WhatsNewResearchHighlights onSelect={selectEditorialFeature} /> : null}
          {everyday ? <WhatsNewEverydayHighlights onSelect={selectEditorialFeature} /> : null}
          {studio ? <WhatsNewStudioHighlights onSelect={selectEditorialFeature} /> : null}

          {spotlight?.id === 'artifacts' ? <WhatsNewArtifactsSpotlight onOpen={openArtifacts} /> : null}

          {highlights.length && !editorial ? (
            <>
              <h3 id={highlightsId} className="kun-wn-label">{t('whatsNewHighlights')}</h3>
              <ul className="kun-wn-highlights" aria-labelledby={highlightsId}>
                {highlights.map((item, index) => {
                  const Icon = (planning ? PLANNING_HIGHLIGHT_ICONS[index] : undefined) ?? Sparkles
                  return (
                    <li key={`${item.title}-${index}`} className="kun-wn-highlight" data-tone={index % 3}>
                      <span className="kun-wn-tile" aria-hidden="true">
                        <Icon size={18} strokeWidth={1.8} />
                      </span>
                      <div className="kun-wn-highlight-text">
                        {item.title ? <div className="kun-wn-highlight-title">{item.title}</div> : null}
                        {item.body ? <div className="kun-wn-highlight-body">{item.body}</div> : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </>
          ) : null}

          {otherFeatures.length ? (
            <div className="kun-wn-more-features">
              <button
                type="button"
                className="kun-wn-disclosure"
                data-whats-new-more-features
                aria-expanded={featuresOpen}
                aria-controls={featuresId}
                onClick={() => setFeaturesOpen((value) => !value)}
              >
                <Sparkles className="h-4 w-4" strokeWidth={2} aria-hidden />
                <span className="kun-wn-disclosure-label">{t('whatsNewAlsoUpdated')}</span>
                {(research || everyday || studio) && !featuresOpen ? (
                  <span className="kun-wn-more-preview" aria-hidden="true">
                    {otherFeatures.slice(0, 3).map((item) => (
                      <span key={item.title} className="kun-wn-more-pill">{item.title}</span>
                    ))}
                  </span>
                ) : null}
                <span className="kun-wn-count">{otherFeatures.length}</span>
                <ChevronDown className="kun-wn-chevron h-4 w-4" strokeWidth={2} aria-hidden />
              </button>
              <ul id={featuresId} className="kun-wn-feature-list" hidden={!featuresOpen}>
                {otherFeatures.map((item, index) => (
                  <li key={`${item.title}-${index}`}>
                    <strong>{item.title}</strong>
                    <span>{firstSentence(item.body, 140)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : alsoUpdated.length ? (
            <div className="kun-wn-chips">
              <span className="kun-wn-chips-label">{t('whatsNewAlsoUpdated')}</span>
              {alsoUpdated.map((title) => <span key={title} className="kun-wn-chip">{title}</span>)}
            </div>
          ) : null}

          {summary.fixes.length ? (
            <div ref={fixesRef} className="kun-wn-fixes">
              {fixesOnly ? null : (
                <button
                  type="button"
                  className="kun-wn-disclosure"
                  data-whats-new-fixes
                  aria-expanded={fixesOpen}
                  aria-controls={fixesId}
                  onClick={() => setFixesOpen((value) => !value)}
                >
                  <Wrench className="kun-wn-fix-icon h-4 w-4" strokeWidth={2} aria-hidden />
                  <span className="kun-wn-disclosure-label">{t('whatsNewFixes')}</span>
                  <span className="kun-wn-count">{summary.fixes.length}</span>
                  {workbench ? (
                    <span className="kun-wn-workbench-fix-hint">{t('whatsNewWorkbenchStableBody')}</span>
                  ) : research ? (
                    <span className="kun-wn-workbench-fix-hint">{t('whatsNewResearchStableBody')}</span>
                  ) : everyday ? (
                    <span className="kun-wn-workbench-fix-hint">{t('whatsNewEverydayStableBody')}</span>
                  ) : studio ? (
                    <span className="kun-wn-workbench-fix-hint">{t('whatsNewStudioStableBody')}</span>
                  ) : null}
                  <ChevronDown className="kun-wn-chevron h-4 w-4" strokeWidth={2} aria-hidden />
                </button>
              )}
              {fixesOpen ? (
                <ul id={fixesId} className="kun-wn-fix-list">
                  {summary.fixes.map((item, index) => <FixRow key={`${item.title}-${index}`} item={item} workbench={editorial || planning} />)}
                </ul>
              ) : planning ? <ul id={fixesId} hidden /> : null}
            </div>
          ) : null}

          {skipped ? <WhatsNewOlderVersions versions={content.older} /> : null}
        </div>

        <footer className="kun-wn-footer">
          <button type="button" className="kun-wn-link" onClick={() => openChangelog(content.changelogUrl)}>
            {t('whatsNewChangelog')}
            <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
          </button>
          <div className="kun-wn-footer-actions">
            {editorial || planning ? <span className="kun-wn-revisit">{t(planning ? 'whatsNewHint' : 'whatsNewRevisit')}</span> : null}
            <button ref={primaryRef} type="button" className="kun-wn-primary" data-whats-new-primary onClick={onClose}>
              {t(fixesOnly ? 'whatsNewDone' : 'whatsNewStart')}
              {editorial || planning ? <ArrowRight size={15} strokeWidth={1.7} aria-hidden="true" /> : null}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}
