import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type Ref, type WheelEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CirclePlay, FileText, X } from 'lucide-react'
import type { ReleaseNoteItem, ReleaseNoteStep, ReleaseNotesSummary } from '@shared/release-notes-summary'
import { useDialogFocus } from '../use-dialog-focus'
import type { WhatsNewContent } from './whats-new-content'
import { WhatsNewReleaseDetails } from './WhatsNewReleaseDetails'
import './whats-new-drive.css'
import './whats-new-drive-previews.css'

export type DeckProps = {
  content: WhatsNewContent
  summary: ReleaseNotesSummary
  onClose: () => void
  onChangelog: () => void
}

export type DeckCard = {
  id: string
  /** Keep the original row, not its shortened caption: even duplicate titles map back correctly. */
  item: ReleaseNoteItem
  title: string
  caption: ReactElement | null
  scene: (step: number) => ReactElement
  steps?: readonly ReleaseNoteStep[]
  action?: ReactElement | false
}

type VisualProps = {
  card: DeckCard
  step: number
  playRef: Ref<HTMLButtonElement>
  onPlay: () => void
  onTurn: (delta: number) => void
}

function CardVisual({ card, step, playRef, onPlay, onTurn }: VisualProps): ReactElement {
  const { t } = useTranslation('common')
  const start = useRef<{ x: number; y: number } | null>(null)
  const swiped = useRef(false)
  const demo = Boolean(card.steps?.length)
  const label = t(demo ? 'whatsNewDeckDemo' : 'whatsNewDeckDetails')
  const Icon = demo ? CirclePlay : FileText
  return (
    <div className={`kun-wn-visual wnv-${card.id}`}>
      <div aria-hidden="true">{card.scene(step)}</div>
      {!step && (
        <button
          type="button" className="kun-wn-play" ref={playRef} aria-label={label}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return
            swiped.current = false
            start.current = { x: event.clientX, y: event.clientY }
            event.currentTarget.setPointerCapture?.(event.pointerId)
          }}
          onPointerCancel={() => { start.current = null }}
          onPointerUp={event => {
            if (!start.current || !event.isPrimary) return
            const dx = start.current.x - event.clientX
            const dy = start.current.y - event.clientY
            start.current = null
            const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy
            swiped.current = Math.abs(delta) > 44
            if (swiped.current) onTurn(Math.sign(delta))
          }}
          onClick={event => { if (event.detail === 0 || !swiped.current) onPlay() }}
        >
          <span title={label}>
            <Icon size={15} aria-hidden="true" /><span>{label}</span>
          </span>
        </button>
      )}
    </div>
  )
}

type StepsProps = {
  card: DeckCard
  step: number
  titleId: string
  onStep: (step: number) => void
}

function PreviewSteps({ card, step, titleId, onStep }: StepsProps): ReactElement {
  const { t } = useTranslation('common')
  const steps = card.steps!
  const { title, body } = steps[step - 1]
  return (
    <div className="kun-wn-steps" aria-live="polite">
      <div className="kun-wn-meta">
        <h2 id={titleId}>{title || card.title}</h2>
        <button className="kun-wn-return" type="button" onClick={() => onStep(0)}>
          <ChevronLeft size={15} aria-hidden="true" />{t('whatsNewDeckReturn')}
        </button>
      </div>
      {body && <p>{body}</p>}
      <footer>
        <span>{t('whatsNewDeckDemo')} · {step} / {steps.length}</span>
        {step > 1 && <button type="button" className="kun-wn-jump" onClick={() => onStep(step - 1)}>{t('guidedTourPrev')}</button>}
        <button type="button" className="kun-wn-finish" onClick={() => onStep(step + 1)}>
          {t(step === steps.length ? 'whatsNewDeckEnd' : 'guidedTourNext')}
        </button>
      </footer>
    </div>
  )
}

/** Each gesture advances at most one card, even with trackpad momentum. */
function usePageWheel(turn: (delta: number) => void) {
  const wheel = useRef({ time: 0, distance: 0, turned: false })
  return (event: WheelEvent<HTMLElement>): void => {
    const surface = event.currentTarget
    if (event.ctrlKey || event.metaKey || surface.scrollHeight > surface.clientHeight + 1 ||
        surface.querySelector('[role="listbox"]')) return
    const state = wheel.current
    if (event.timeStamp - state.time > 220) {
      state.distance = 0
      state.turned = false
    }
    state.time = event.timeStamp
    if (state.turned) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    state.distance += delta * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? surface.clientHeight : 1)
    if (Math.abs(state.distance) >= 60) {
      state.turned = true
      turn(Math.sign(state.distance))
    }
  }
}

type Props = DeckProps & { cards: readonly DeckCard[]; layout?: 'deck' | 'drive' }

export function WhatsNewDeck({ content, summary, cards, layout = 'deck', onClose, onChangelog }: Props): ReactElement {
  const { t } = useTranslation('common')
  const titleId = useId()
  const [page, setPage] = useState(0)
  const [details, setDetails] = useState<'all' | 'item' | null>(null)
  const [step, setStep] = useState(0)
  const [direction, setDirection] = useState(1)
  const playButton = useRef<HTMLButtonElement>(null)
  const allButton = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const focus = useDialogFocus(() => {
    if (details) showCard(page)
    else if (step) setStep(0)
    else onClose()
  })
  const previousView = useRef({ page, details, step })
  const card = cards[page]
  const last = page === cards.length - 1
  const skipped = content.older.length
  const stepCount = card.steps?.length ?? 0

  function showDetails(view: 'all' | 'item'): void {
    setDirection(1)
    setDetails(view)
  }

  function showStep(next: number): void {
    setStep(next > stepCount ? 0 : next)
  }

  function showCard(index: number): void {
    if (index < 0 || index >= cards.length) return
    setDirection(index < page || details ? -1 : 1)
    setPage(index)
    setDetails(null)
  }
  const turn = (delta: number): void => {
    if (!step) showCard(page + delta)
    else if (step + delta > 0) showStep(step + delta)
  }
  const onWheel = usePageWheel(turn)

  useLayoutEffect(() => {
    const previous = previousView.current
    previousView.current = { page, details, step }
    if (previous.page === page && previous.details === details && previous.step === step) return
    if (scroller.current) scroller.current.scrollTop = 0
    // A newly disabled pager or a replaced card must not leave focus on the workbench.
    const active = document.activeElement
    if (details) backButton.current?.focus({ preventScroll: true })
    else if (step) {
      if (!previous.step || !focus.ref.current?.contains(active)) {
        scroller.current?.querySelector<HTMLButtonElement>('.kun-wn-steps .kun-wn-finish')?.focus({ preventScroll: true })
      }
    } else if (previous.step || (previous.details === 'item' && previous.page === page)) {
      playButton.current?.focus({ preventScroll: true })
    } else if (previous.details || !focus.ref.current?.contains(active) || active?.matches(':disabled')) {
      allButton.current?.focus({ preventScroll: true })
    }
  }, [page, details, step, focus.ref])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    focus.onKeyDown(event)
    if (details || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
    const delta = ['ArrowDown', 'ArrowRight', 'PageDown'].includes(event.key) ? 1
      : ['ArrowUp', 'ArrowLeft', 'PageUp'].includes(event.key) ? -1 : 0
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) turn(delta)
  }

  return (
    <div
      {...focus}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="kun-wn kun-wn-deck ds-no-drag"
      data-whats-new-dialog={skipped ? 'skipped' : 'release'}
      data-release-layout={layout}
      onKeyDown={onKeyDown}
    >
      <div className="kun-wn-scrim" aria-hidden="true" onClick={onClose} />
      <button type="button" className="kun-wn-deck-close" aria-label={t('whatsNewClose')} data-dialog-initial data-whats-new-primary onClick={onClose}>
        <X size={17} aria-hidden="true" />
      </button>
      <div
        className="kun-wn-deck-scroll" ref={scroller} onWheel={details || step ? undefined : onWheel}
        onClick={event => { if (event.target === event.currentTarget) onClose() }}
      >
        <div className="kun-wn-stack" data-whats-new-drive={layout === 'drive' || undefined} data-step={step || undefined} data-page={details ? 'details' : page + 1}>
          {!step && !details && !last && <div className="kun-wn-back-card" aria-hidden="true" />}
          {!step && !details && page + 2 < cards.length && <div className="kun-wn-back-card kun-wn-back-far" aria-hidden="true" />}
          <section key={details ? 'details' : card.id} className="kun-wn-sheet" data-direction={direction}>
            {details ? (
              <WhatsNewReleaseDetails
                titleId={titleId} content={content} summary={summary} backRef={backButton}
                highlights={cards.map(entry => entry.item)} initialItem={details === 'item' ? card.item : undefined}
                onHighlight={showCard} onBack={() => showCard(page)}
                onClose={onClose} onChangelog={onChangelog}
              />
            ) : (
              <article data-whats-new-feature={card.id}>
                <CardVisual
                  card={card} step={step} onTurn={turn} playRef={playButton}
                  onPlay={() => stepCount ? showStep(1) : showDetails('item')}
                />
                {step ? (
                  <PreviewSteps card={card} step={step} titleId={titleId} onStep={showStep} />
                ) : (
                  <div className="kun-wn-caption">
                    <div className="kun-wn-meta">
                      <span>Kun {content.version}</span>
                      <span className="kun-wn-page-number">{page + 1} / {cards.length}</span>
                      {skipped > 0 && <span>{t('whatsNewSkipped', { n: skipped + 1 })}</span>}
                      <button type="button" ref={allButton} className="kun-wn-all" data-whats-new-all onClick={() => showDetails('all')}>
                        {t('whatsNewDeckAll')} <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    </div>
                    <h2 id={titleId} aria-live="polite" aria-atomic="true">{card.title}</h2>
                    <div className="kun-wn-sentence">
                      {card.caption}
                      <div className="kun-wn-deck-actions">
                        {card.action}
                        {last && <button type="button" className="kun-wn-finish" onClick={onClose}>{t('guidedTourFinish')}</button>}
                      </div>
                    </div>
                  </div>
                )}
              </article>
            )}
          </section>
          {!step && !details && cards.length > 1 && (
            <nav className="kun-wn-pager" aria-label={t('whatsNewHighlights')}>
              <button type="button" disabled={page === 0} aria-label={t('whatsNewDeckPrev')} title={t('whatsNewDeckPrev')} onClick={() => turn(-1)}>
                <ChevronUp size={17} aria-hidden="true" />
              </button>
              <button type="button" disabled={last} aria-label={t('whatsNewDeckNext')} title={t('whatsNewDeckNext')} onClick={() => turn(1)}>
                <ChevronDown size={17} aria-hidden="true" />
              </button>
            </nav>
          )}
        </div>
      </div>
    </div>
  )
}
