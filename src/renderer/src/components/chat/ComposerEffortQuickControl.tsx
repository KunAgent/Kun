import {
  useContext, useEffect, useId, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement
} from 'react'
import { createPortal } from 'react-dom'
import type { TFunction } from 'i18next'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { KubaiZap as Zap } from '../icons/kubai-main-icons'
import { ComposerPickerPortalContext } from './composer-picker-portal-context'
import type { ComposerFastModeState } from './composer-fast-mode'
import {
  composerEffortForScrub, composerEffortScrubActivated, composerReasoningRail
} from './composer-effort-scrub'
import type { ComposerReasoningOption } from './floating-composer-model-panel'
import {
  calculateFloatingReasoningPopoverPlacement, composerReasoningEffortForRailKey, currentBodyZoom,
  FLOATING_REASONING_POPOVER_ESTIMATED_HEIGHT, FLOATING_REASONING_POPOVER_WIDTH,
  reasoningLabelKey, type ComposerReasoningEffort
} from './floating-composer-model-picker-logic'

type Props = {
  t: TFunction<'common'>
  options: ComposerReasoningOption[]
  modelLabel: string
  modelPanelOpen: boolean
  autoReasoningHint: string
  current: ComposerReasoningEffort
  locked: boolean
  fastState: ComposerFastModeState
  fastEnabled: boolean
  onChange?: (effort: ComposerReasoningEffort) => void
  onFastToggle?: () => void
  onOpenModel?: () => void
  /** Fired when the quick popover opens so a sibling panel can close. */
  onOpen?: () => void
}

type Drag = { pointerId: number; startX: number; start: ComposerReasoningEffort; active: boolean; live: ComposerReasoningEffort }
type Floating = { left: number; top: number; width?: number }

/**
 * The right hot zone of the composer's model capsule. A tap opens the stepped
 * slider; pressing and dragging sideways on the trigger scrubs the level
 * and commits on release, so depth can change without opening the big panel.
 */
export function ComposerEffortQuickControl({
  t, options, modelLabel, modelPanelOpen, autoReasoningHint, current, locked, fastState, fastEnabled,
  onChange, onFastToggle, onOpenModel, onOpen
}: Props): ReactElement {
  const portalContainer = useContext(ComposerPickerPortalContext)
  const popoverId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const sliderRef = useRef<HTMLInputElement | null>(null)
  const drag = useRef<Drag | null>(null)
  const swallowClick = useRef(false)
  const [open, setOpen] = useState(false)
  const [floating, setFloating] = useState<Floating | null>(null)
  const [scrub, setScrub] = useState<ComposerReasoningEffort | null>(null)
  const [hud, setHud] = useState<Floating | null>(null)
  const rail = useMemo(() => composerReasoningRail(options), [options])
  // Keep Auto leading so the slider matches scrub direction and increases left-to-right.
  const sliderStops = rail
  const sliderIndex = Math.max(0, sliderStops.indexOf(current))
  const lastStop = Math.max(0, sliderStops.length - 1)
  const showFill = lastStop > 0 && current !== 'auto' && current !== 'off'
  const labelKeyFor = (effort: ComposerReasoningEffort): string =>
    options.find((option) => option.id === effort)?.labelKey ?? reasoningLabelKey(effort)
  const labelFor = (effort: ComposerReasoningEffort): string => t(labelKeyFor(effort))
  // Older providers label their top level Ultra; an explicit native Max stays plain.
  const lookFor = (effort: ComposerReasoningEffort) => {
    if (effort === 'persistent') return 'persistent'
    if (effort === 'ultra' || effort === 'kun-ultra' ||
      (effort === 'max' && labelKeyFor(effort) === 'composerReasoningMax')) return 'ultra'
    return undefined
  }
  const hintId = current === 'kun-ultra' ? `${popoverId}-hint` : undefined
  const shown = scrub ?? current
  const shownIndex = Math.max(0, rail.indexOf(shown))
  const scrubbable = !locked && rail.length > 1
  const fastSupported = fastState === 'supported'
  const fastTitle = fastSupported
    ? `${t(fastEnabled ? 'composerFastModeOn' : 'composerFastModeOff')} — ${t('composerFastModeHint')}`
    : t(fastState === 'unsupported' ? 'composerFastModeUnsupported' : 'composerFastModeUnverified')
  const label = labelFor(shown)
  const currentLabel = labelFor(current)
  const positioned = floating !== null

  const anchor = (): { rect: DOMRect; zoom: number } | null => {
    const rect = triggerRef.current?.getBoundingClientRect()
    return rect ? { rect, zoom: currentBodyZoom() } : null
  }

  useEffect(() => {
    if (!open) { setFloating(null); return }
    const place = (): void => {
      const target = anchor()
      if (!target) return
      setFloating(calculateFloatingReasoningPopoverPlacement({
        anchorRect: target.rect,
        popoverHeight: popoverRef.current?.offsetHeight || FLOATING_REASONING_POPOVER_ESTIMATED_HEIGHT,
        viewportHeight: window.innerHeight, viewportWidth: window.innerWidth, coordinateScale: target.zoom
      }))
    }
    place()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    if (popoverRef.current) resize?.observe(popoverRef.current)
    const onPointerDown = (event: PointerEvent): void => {
      const node = event.target
      if (node instanceof Node && (triggerRef.current?.contains(node) || popoverRef.current?.contains(node))) return
      setOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      triggerRef.current?.focus()
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      resize?.disconnect()
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (modelPanelOpen) setOpen(false)
  }, [modelPanelOpen])

  useEffect(() => {
    if (!open || !positioned) return
    const slider = sliderRef.current
    const target = slider && !slider.disabled ? slider : popoverRef.current
    target?.focus({ preventScroll: true })
  }, [open, positioned])

  const placeHud = (): void => {
    const target = anchor()
    if (target) setHud({ left: (target.rect.left + target.rect.right) / 2 / target.zoom, top: target.rect.top / target.zoom - 34 })
  }
  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (!scrubbable || event.button !== 0) return
    drag.current = { pointerId: event.pointerId, startX: event.clientX, start: current, active: false, live: current }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const state = drag.current
    if (!state || event.pointerId !== state.pointerId) return
    const delta = event.clientX - state.startX
    if (!state.active) {
      if (!composerEffortScrubActivated(delta)) return
      state.active = true
      setOpen(false)
      placeHud()
      const element = event.currentTarget
      if (typeof element.setPointerCapture === 'function') element.setPointerCapture(event.pointerId)
    }
    const next = composerEffortForScrub(rail, state.start, delta)
    if (next && next !== state.live) { state.live = next; setScrub(next) }
  }
  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean): void => {
    const state = drag.current
    if (!state || event.pointerId !== state.pointerId) return
    drag.current = null
    if (!state.active) return
    // The click that follows a drag release must not toggle the popover.
    swallowClick.current = true
    window.setTimeout(() => { swallowClick.current = false }, 0)
    setScrub(null)
    setHud(null)
    if (commit && !locked && rail.includes(state.live) && state.live !== state.start) onChange?.(state.live)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!scrubbable) return
    const next = composerReasoningEffortForRailKey(rail, current, event.key)
    if (!next) return
    event.preventDefault()
    if (next !== current) onChange?.(next)
  }
  const toggle = (): void => {
    if (swallowClick.current) return
    if (!open) onOpen?.()
    setOpen(!open)
  }
  const select = (effort: ComposerReasoningEffort | undefined): void => {
    if (!locked && effort && effort !== current) onChange?.(effort)
  }

  const portal = (node: ReactElement): ReactElement | null =>
    typeof document === 'undefined' ? node : createPortal(node, portalContainer ?? document.body)

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={rail.length === 0 && fastState === 'hidden'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`${t('composerReasoning')}: ${label}`}
        title={`${t('composerReasoning')}: ${label}`}
        data-composer-effort-trigger
        data-effort-level={shown}
        data-effort-look={lookFor(shown)}
        data-scrubbing={scrub ? '' : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => endDrag(event, true)}
        onPointerCancel={(event) => endDrag(event, false)}
        onKeyDown={onKeyDown}
        onClick={toggle}
        className={`ds-composer-effort-trigger${open ? ' is-open' : ''}${scrubbable ? ' is-scrubbable' : ''}`}
      >
        <span className={`ds-composer-effort-bars${shown === 'auto' ? ' is-auto' : ''}`} aria-hidden="true">
          {rail.filter((effort) => effort !== 'auto').map((effort, index) => (
            <i key={effort} className={shown !== 'auto' && index + (rail[0] === 'auto' ? 1 : 0) <= shownIndex ? 'is-on' : undefined} />
          ))}
        </span>
        <span className={`ds-composer-effort-label${shown === 'max' ? ' is-maximum' : ''}`}>{label}</span>
        {fastSupported && fastEnabled ? (
          <Zap className="ds-composer-model-trigger-fast h-3 w-3 shrink-0 fill-current" strokeWidth={2} aria-hidden="true" />
        ) : null}
      </button>
      {hud && scrub ? portal(
        <div role="status" data-composer-effort-hud className="ds-composer-effort-hud" style={{ left: hud.left, top: hud.top }}>
          {labelFor(scrub)}
        </div>
      ) : null}
      {open ? portal(
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          tabIndex={-1}
          aria-label={t('composerReasoning')}
          data-composer-effort-popover
          data-effort-look={lookFor(current)}
          className="ds-composer-effort-popover ds-no-drag fixed z-[1000]"
          style={floating ?? { left: 0, top: 0, width: FLOATING_REASONING_POPOVER_WIDTH, visibility: 'hidden' }}
        >
          <div className="ds-composer-effort-heading">
            {fastState !== 'hidden' ? (
              <button type="button" className="ds-composer-effort-action" data-effort-fast
                aria-label={t('composerFastModeLabel')} aria-pressed={fastSupported && fastEnabled}
                aria-disabled={!fastSupported || locked} title={fastTitle}
                onClick={() => { if (fastSupported && !locked) onFastToggle?.() }}>
                <Zap size={14} strokeWidth={1.6} aria-hidden="true" />
              </button>
            ) : null}
            <div className="ds-composer-effort-context">
              <div key={current} className="ds-composer-effort-value" data-effort-value>
                {currentLabel}
              </div>
              <button type="button" className="ds-composer-effort-model" disabled={!onOpenModel} title={modelLabel}
                onClick={() => { setOpen(false); onOpenModel?.() }}>
                <span>{modelLabel}</span>
                {onOpenModel ? <ChevronRight size={12} strokeWidth={1.6} aria-hidden="true" /> : null}
              </button>
            </div>
            {sliderStops.includes('auto') ? (
              <button type="button" className="ds-composer-effort-action" data-effort-reset
                disabled={locked || current === 'auto'} title={autoReasoningHint}
                aria-label={`${t('agentSettingsPicker.reset')}: ${labelFor('auto')}`}
                onClick={() => { select('auto'); sliderRef.current?.focus({ preventScroll: true }) }}>
                <RotateCcw size={14} strokeWidth={1.6} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {sliderStops.length > 0 ? (
            <div className="ds-composer-effort-slider" dir="ltr"
              style={{ '--effort-progress': `${100 * sliderIndex / Math.max(1, lastStop)}%` } as CSSProperties}>
              <div className="ds-composer-effort-track" aria-hidden="true">
                <div className="ds-composer-effort-scale">
                  {showFill ? (
                    <span className="ds-composer-effort-fill" data-at-end={sliderIndex === lastStop || undefined}>
                      {current === 'persistent' ? <span className="ds-effort-glint" /> : null}
                    </span>
                  ) : null}
                  {sliderStops.map((effort, index) => (
                    <span key={effort} data-effort-stop={effort} data-reached={showFill && index <= sliderIndex || undefined}
                      className="ds-composer-effort-stop"
                      style={{ left: `${100 * index / Math.max(1, lastStop)}%` }} />
                  ))}
                </div>
              </div>
              <input ref={sliderRef} type="range" className="ds-composer-effort-range" min={0} max={lastStop} step={1}
                value={sliderIndex} disabled={!scrubbable} aria-label={t('composerReasoning')} aria-describedby={hintId}
                aria-valuetext={current === 'auto' ? `${currentLabel} — ${autoReasoningHint}` : currentLabel}
                onChange={(event) => select(sliderStops[event.currentTarget.valueAsNumber])} />
            </div>
          ) : null}
          {hintId ? (
            <p id={hintId} role="tooltip" className="ds-composer-effort-hint" data-below={floating && floating.top < 120 ? '' : undefined}>
              {t('composerKunUltraHint')}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
