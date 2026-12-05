import './compact-toolbar.css'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle, BookOpen, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight,
  Cloud, CloudOff, FileText, LayoutGrid, List, Maximize2, Minimize2, PanelLeft, Pin, PinOff, RefreshCw
} from 'lucide-react'
import {
  buildCloudView, localSaveLabel,
  type CloudAction, type CloudCapabilities, type CompactCloudInput, type CompactCloudView, type CompactLocalSave
} from './cloud-status'
import { compactToolbarCopy } from './copy'
import { SyncStatusPopover } from './sync-status-popover'

export type CompactToolbarViewMode = 'page' | 'quadrants' | 'calendar'

export type CompactToolbarProps = {
  locale?: string
  surface?: 'window' | 'docked'
  dateLabel: string
  selectedDay: string
  today: string
  viewMode: CompactToolbarViewMode
  listLayout?: boolean
  pinned?: boolean
  canPin?: boolean
  busy?: boolean
  localSave?: CompactLocalSave
  cloud: CompactCloudInput
  cloudCapabilities?: CloudCapabilities
  /** Reuse the existing page DatePicker so both surfaces share one calendar. */
  datePicker?: ReactNode
  onPreviousDay?: () => void
  onNextDay?: () => void
  onToday?: () => void
  onChooseDate?: () => void
  onSelectView?: (mode: CompactToolbarViewMode) => void
  onTogglePin?: () => void
  onDockToWorkbench?: () => void
  dockedControls?: ReactNode
  onOpenDesktop?: () => void
  onCollapseQuickNote?: () => void
  onOpenOriginalNote?: () => void
  /** Emits one explicit action. `retry-status` only reads cloudStatus; `enable` still uses host opt-in. */
  onCloudAction?: (action: CloudAction) => void
}

function SyncTriggerIcon({ view }: { view: CompactCloudView }) {
  if (view.phase === 'synced') return <Check size={15} aria-hidden />
  if (view.phase === 'off' || view.phase === 'signed-out') return <CloudOff size={15} aria-hidden />
  if (view.phase === 'reading' || view.phase === 'enabling' || view.phase === 'syncing') {
    return <RefreshCw size={15} className="ct-spin" aria-hidden />
  }
  if (view.tone === 'warning' || view.tone === 'danger') return <AlertTriangle size={15} aria-hidden />
  return <Cloud size={15} aria-hidden />
}

export function CompactToolbar({
  locale = 'zh-CN', surface = 'window', dateLabel, selectedDay, today, viewMode, listLayout = false,
  pinned = false, canPin = true, busy = false, localSave = 'idle', cloud, cloudCapabilities,
  datePicker, onPreviousDay, onNextDay, onToday, onChooseDate, onSelectView, onTogglePin,
  onDockToWorkbench, onOpenDesktop, onCollapseQuickNote, onOpenOriginalNote, onCloudAction, dockedControls
}: CompactToolbarProps) {
  const copy = compactToolbarCopy(locale)
  const pinLabel = pinned ? copy.toolbar.unpin : copy.toolbar.pin
  const list = listLayout && surface === 'window' && viewMode === 'page'
  const modes = [
    { mode: 'page', label: list ? copy.toolbar.listLabel : copy.toolbar.viewList, icon: list ? List : FileText },
    { mode: 'quadrants', label: copy.toolbar.viewQuadrants, icon: LayoutGrid },
    { mode: 'calendar', label: copy.toolbar.viewCalendar, icon: Calendar }
  ] as const
  const viewSwitcher = (
    <div className="ct-modes" role="group" aria-label={copy.toolbar.viewGroup}>
      {modes.map(({ mode, label, icon: Icon }) => (
        <button key={mode} type="button" aria-label={label} title={label}
          aria-pressed={viewMode === mode} disabled={busy || !onSelectView} onClick={() => onSelectView?.(mode)}>
          <Icon size={14} aria-hidden />
          {list && <span className="ct-mode-label">{label}</span>}
        </button>
      ))}
    </div>
  )
  const localMessage = localSaveLabel(localSave, locale)
  const localStatus = <span className="ct-local" data-local-save={localSave} aria-live="polite">
    {list && (localSave === 'saved' || localSave === 'idle') ? null : localMessage}
  </span>
  const previous = onPreviousDay && (
    <button type="button" className="ct-icon" title={copy.toolbar.previousDay}
      aria-label={copy.toolbar.previousDay} disabled={busy} onClick={onPreviousDay}>
      <ChevronLeft size={16} aria-hidden />
    </button>
  )
  const next = onNextDay && (
    <button type="button" className="ct-icon" title={copy.toolbar.nextDay}
      aria-label={copy.toolbar.nextDay} disabled={busy} onClick={onNextDay}>
      <ChevronRight size={16} aria-hidden />
    </button>
  )
  const todayControl = selectedDay === today ? (
    <span className="ct-today" aria-current="date">{copy.toolbar.today}</span>
  ) : onToday ? (
    <button type="button" className="ct-today" aria-label={copy.toolbar.backToToday}
      disabled={busy} onClick={onToday}>{copy.toolbar.today}</button>
  ) : null
  const expand = surface === 'window' && onOpenDesktop && (
    <button type="button" className="ct-text ct-expand" aria-label={copy.toolbar.openDesktop}
      title={copy.toolbar.openDesktop} onClick={onOpenDesktop}>
      <Maximize2 size={list ? 14 : 13} aria-hidden />
      <span className="ct-text-label">{copy.toolbar.openDesktop}</span>
      {list && <span className="ct-expand-short">{copy.toolbar.expandShort}</span>}
    </button>
  )

  return (
    <section className={'compact-notes-toolbar' + (surface === 'docked' ? ' is-docked' : '') + (list ? ' is-list-layout' : '')}
      data-surface={surface} data-phase={buildCloudView(cloud, cloudCapabilities, locale).phase} aria-label={copy.toolbar.toolbarLabel}>
      <header className="ct-chrome">
        {list && <span className="ct-caption">{copy.toolbar.listCaption}</span>}
        <div className="ct-actions">
          {surface === 'docked' && onOpenDesktop && (
            <button type="button" className="ct-icon" title={copy.toolbar.openDesktop}
              aria-label={copy.toolbar.openDesktop} onClick={onOpenDesktop}>
              <Maximize2 size={15} aria-hidden />
            </button>
          )}
          {surface === 'docked' && onCollapseQuickNote && (
            <button type="button" className="ct-icon" title={copy.toolbar.collapse}
              aria-label={copy.toolbar.collapse} onClick={onCollapseQuickNote}>
              <Minimize2 size={15} aria-hidden />
            </button>
          )}
          {surface === 'window' && onDockToWorkbench && (
            <button type="button" className="ct-icon" title={copy.toolbar.dock}
              aria-label={copy.toolbar.dock} disabled={busy} onClick={onDockToWorkbench}>
              <PanelLeft size={15} aria-hidden />
            </button>
          )}
          {surface === 'window' && canPin && onTogglePin && (
            <button type="button" className="ct-icon ct-pin" aria-pressed={pinned}
              title={pinLabel} aria-label={pinLabel} onClick={onTogglePin}>
              {pinned ? <Pin size={15} aria-hidden /> : <PinOff size={15} aria-hidden />}
            </button>
          )}
          {surface === 'docked' && dockedControls}
          <SyncStatusMenu {...{ locale, cloud, cloudCapabilities }} onAction={onCloudAction} />
        </div>
      </header>

      <div className="ct-date-row">
        <div className="ct-date-slot">
          {datePicker ?? (onChooseDate ? (
            <button type="button" className="ct-date" aria-haspopup="dialog"
              aria-label={`${copy.toolbar.chooseDate}：${dateLabel}`} title={dateLabel}
              disabled={busy} onClick={onChooseDate}>
              <span>{dateLabel}</span>
              <ChevronDown size={14} aria-hidden />
            </button>
          ) : (
            <span className="ct-date-static" title={dateLabel}>{dateLabel}</span>
          ))}
        </div>
        {list ? (
          <div className="ct-day-nav" role="group" aria-label={copy.toolbar.dateNavigation}>
            {previous}{todayControl}{next}
          </div>
        ) : <>{todayControl}{previous}{next}{viewSwitcher}</>}
      </div>

      {list ? (
        <footer className="ct-footer">
          {viewSwitcher}{expand}{localStatus}
        </footer>
      ) : (
        <footer className="ct-footer">
          {localStatus}
          <span className="ct-footer-actions">
            {onOpenOriginalNote && (
              <button type="button" className="ct-text" aria-label={copy.toolbar.originalAria}
                title={copy.toolbar.originalAria} onClick={onOpenOriginalNote}>
                <BookOpen size={13} aria-hidden />
                <span className="ct-text-label">{copy.toolbar.original}</span>
              </button>
            )}
            {expand}
          </span>
        </footer>
      )}
    </section>
  )
}

/** Narrow and wide windows share the same status trigger and accessible dialog. */
export function SyncStatusMenu({ locale, cloud, cloudCapabilities, onAction }: {
  locale: string
  cloud: CompactCloudInput
  cloudCapabilities?: CloudCapabilities
  onAction?: (action: CloudAction) => void
}) {
  const copy = compactToolbarCopy(locale)
  const view = buildCloudView(cloud, onAction ? cloudCapabilities : { retry: cloudCapabilities?.retry }, locale)
  const dialogView = onAction ? view : { ...view, actions: [], retryable: false }
  const [open, setOpen] = useState(false)
  const syncWrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    const node = panel.current
    node?.focus()
    const onPointerDown = (event: MouseEvent): void => {
      if (!syncWrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
        return
      }
      if (event.key !== 'Tab' || !node) return
      const items = Array.from(node.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ))
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === node)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
  <div className="ct-sync-wrap" ref={syncWrap}>
    <button type="button" ref={trigger} className="ct-sync" data-phase={view.phase} data-tone={view.tone}
      data-open={open ? 'true' : undefined} aria-label={view.triggerLabel} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? panelId : undefined} title={view.triggerLabel}
      onClick={() => setOpen(value => !value)}>
      <SyncTriggerIcon view={view} />
      <span className="ct-sync-label">{view.shortLabel}</span>
      <ChevronDown size={12} aria-hidden />
    </button>
    {open && (
      <SyncStatusPopover id={panelId} view={dialogView} copy={copy} panelRef={panel}
        onAction={action => onAction?.(action)}
        onClose={() => { setOpen(false); trigger.current?.focus() }} />
    )}
  </div>
  )
}
