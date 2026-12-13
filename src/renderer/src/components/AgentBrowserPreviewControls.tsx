import { useEffect, useId, useRef, useState, type ComponentProps, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft, ArrowRight, Bot, GripVertical, Hand, Maximize2, Minimize2,
  Minus, MoreHorizontal, PanelRight, RefreshCw, Square, Trash2
} from 'lucide-react'
import type { BrowserUseViewState } from '@shared/browser-use'
import type { useAgentBrowserPreviewFrame } from './use-agent-browser-preview-frame'
import { browserPreviewStatusKey } from './agent-browser-preview-status'

export type AgentBrowserPreviewActions = {
  onClose: () => void
  onDock?: () => void
  onToggleControl: () => void
  onNavigate: (command: 'back' | 'forward' | 'reload') => void
  onZoom: (zoomPercent: number) => void
  onStop: () => void
  onClear: () => void
  pendingOperation?: 'action' | 'stop'
  operationError?: string
}

function Action({ label, active = false, danger = false, children, ...props }: ComponentProps<'button'> & {
  label: string
  active?: boolean
  danger?: boolean
}) {
  const tone = danger
    ? 'text-red-600 hover:bg-red-500/10 dark:text-red-300'
    : active
      ? 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-200'
      : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
  return <button type="button" aria-label={label} title={label}
    className={`inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-35 ${tone}`}
    {...props}>{children}</button>
}

function displayHost(origin?: string): string {
  if (!origin) return ''
  return origin.replace(/^https?:\/\//i, '').replace(/\/$/, '')
}

export function AgentBrowserPreviewControls({
  state, attention, gestures, expanded, onToggleExpanded, visible, placeBelow, alignLeft,
  containerRef, onMoreChange, hideImmediately, ...actions
}: AgentBrowserPreviewActions & {
  state: BrowserUseViewState
  attention: boolean
  gestures: ReturnType<typeof useAgentBrowserPreviewFrame>
  expanded: boolean
  onToggleExpanded: () => void
  visible: boolean
  hideImmediately?: boolean
  placeBelow?: boolean
  alignLeft?: boolean
  containerRef?: RefObject<HTMLDivElement | null>
  onMoreChange?: (open: boolean) => void
}) {
  const { t } = useTranslation('common')
  const hint = useId()
  const moreButton = useRef<HTMLButtonElement | null>(null)
  const [more, setMore] = useState(false)
  const tab = state.tabs.find((item) => item.id === state.activeTabId) ?? state.tabs[0]
  const manual = state.controlOwner === 'manual'
  const consent = Boolean(state.pendingOriginConsent || state.pendingActionConsent)
  const failed = Boolean(actions.operationError || state.lifecycle === 'error' || state.capabilityStatus === 'unavailable' || state.capabilityStatus === 'disabled')
  const busy = Boolean(actions.pendingOperation)
  const stopped = state.lifecycle === 'stopped'
  const loading = !failed && !stopped && (state.lifecycle === 'loading' || tab?.loading)
  const disabled = busy || consent || stopped
  const zoom = tab?.zoomPercent ?? 100
  const zoomOptions = [...new Set([50, 67, 80, 90, 100, 110, 125, 150, 175, 200, zoom])].sort((a, b) => a - b)
  const expandLabel = t(expanded ? 'browserUseRestorePreview' : 'browserUseExpandPreview')
  const statusLabel = t(browserPreviewStatusKey(state, actions.operationError))
  const host = displayHost(tab?.origin)

  const toggleMore = (next: boolean) => {
    setMore(next)
    onMoreChange?.(next)
  }

  useEffect(() => {
    if (!visible && more) {
      setMore(false)
      onMoreChange?.(false)
    }
  }, [visible, more, onMoreChange])

  const dotClass = failed || consent
    ? 'bg-red-500'
    : manual
      ? 'bg-amber-500'
      : stopped
        ? 'bg-ds-faint'
        : loading
          ? 'bg-blue-500 animate-pulse motion-reduce:animate-none'
          : 'bg-blue-500'

  const verticalClass = placeBelow ? 'top-full pt-2 flex-col' : 'bottom-full pb-2 flex-col-reverse'
  const horizontalClass = alignLeft ? 'left-0 items-start' : 'right-0 items-end'

  return <div ref={containerRef}
    data-browser-preview-tools
    data-browser-preview-tools-visible={visible}
    className={`absolute z-[95] flex w-max max-w-[min(560px,calc(100vw-24px))] gap-1.5 ${hideImmediately ? 'invisible' : 'transition-opacity duration-150'} ${verticalClass} ${horizontalClass} ${
      visible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
    }`}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && more) {
        event.preventDefault()
        toggleMore(false)
        moreButton.current?.focus()
      }
    }}>
    <div className="flex h-9 items-center gap-0.5 rounded-xl border border-ds-border-strong bg-ds-card/95 px-1.5 shadow-[0_10px_28px_rgba(15,23,42,0.18)] backdrop-blur-md">
      <button type="button" aria-label={t('browserUseMovePreview')} aria-describedby={hint}
        title={`${t('browserUseMovePreviewHint')} · ${statusLabel}`}
        className="flex h-7 max-w-[160px] touch-none items-center gap-1.5 rounded-lg px-1.5 text-left text-ds-muted cursor-grab active:cursor-grabbing hover:bg-ds-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        onPointerDown={(event) => gestures.begin(event)} {...gestures.pointerEvents} onKeyDown={gestures.keyDown}>
        <GripVertical size={13} className="shrink-0 opacity-65" />
        <span className={`size-2 shrink-0 rounded-full ${dotClass}`} />
        <span className="truncate text-[11px] font-medium text-ds-ink">
          {host || statusLabel}
        </span>
      </button>
      <span id={hint} className="sr-only">{t('browserUseMovePreviewHint')}</span>
      <span className="sr-only" aria-live="polite">{statusLabel}</span>
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-ds-border-muted" />
      <Action label={t(manual ? 'browserUseReturnControl' : 'browserUseTakeControl')}
        active={manual} disabled={disabled} onClick={actions.onToggleControl}>
        {manual ? <Bot size={14} /> : <Hand size={14} />}
        <span className="hidden sm:inline">{t(manual ? 'browserUseReturnControl' : 'browserUseTakeControl')}</span>
      </Action>
      <Action label={t('browserUseStop')} disabled={actions.pendingOperation === 'stop' || stopped} onClick={actions.onStop}>
        <Square size={12} />
      </Action>
      {actions.onDock ? <Action label={t('browserUseDockPreview')} disabled={attention || busy} onClick={actions.onDock}>
        <PanelRight size={14} />
      </Action> : null}
      <Action label={expandLabel} onClick={onToggleExpanded}>
        {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
      </Action>
      <button ref={moreButton} type="button" aria-label={t('browserUseMoreActions')} title={t('browserUseMoreActions')}
        aria-expanded={more} onClick={() => toggleMore(!more)}
        className={`grid size-7 shrink-0 place-items-center rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
          more ? 'bg-ds-hover text-ds-ink' : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
        }`}>
        <MoreHorizontal size={15} />
      </button>
      <Action label={t('browserUseClosePreview')} disabled={consent} onClick={actions.onClose}>
        <Minus size={14} />
      </Action>
    </div>

    {more ? <div role="group" aria-label={t('browserUseMoreActions')}
      className="flex h-9 items-center gap-1 rounded-xl border border-ds-border-strong bg-ds-card/95 px-1.5 shadow-[0_10px_28px_rgba(15,23,42,0.18)] backdrop-blur-md">
      <Action label={t('browserBack')} disabled={disabled || !tab?.canGoBack} onClick={() => actions.onNavigate('back')}>
        <ArrowLeft size={14} />
      </Action>
      <Action label={t('browserForward')} disabled={disabled || !tab?.canGoForward} onClick={() => actions.onNavigate('forward')}>
        <ArrowRight size={14} />
      </Action>
      <Action label={t('browserReload')} disabled={disabled || !tab} onClick={() => actions.onNavigate('reload')}>
        <RefreshCw size={13} className={tab?.loading ? 'animate-spin motion-reduce:animate-none' : ''} />
      </Action>
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-ds-border-muted" />
      <label className="flex shrink-0 items-center gap-1 px-1 text-[10.5px] text-ds-muted" title={t('browserUsePageZoomHint')}>
        <select aria-label={t('browserUsePageZoom')} value={zoom} disabled={disabled || !tab}
          onChange={(event) => actions.onZoom(Number(event.target.value))}
          className="h-7 rounded-md border border-ds-border-muted bg-ds-surface-subtle px-1 text-[11px] text-ds-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-35">
          {zoomOptions.map((value) => <option key={value} value={value}>{value}%</option>)}
        </select>
      </label>
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-ds-border-muted" />
      <Action label={t('browserUseClear')} danger disabled={busy || consent} onClick={() => { toggleMore(false); actions.onClear() }}>
        <Trash2 size={13} />
        <span>{t('browserUseClear')}</span>
      </Action>
    </div> : null}
  </div>
}
