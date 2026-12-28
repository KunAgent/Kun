import './compact-toolbar.css'
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle, BookOpen, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight,
  Cloud, CloudCheck, CloudOff, Ellipsis, LayoutGrid, List, ListChecks, Maximize2, Minimize2,
  PanelLeft, Pin, PinOff, RefreshCw, SquareCheckBig
} from 'lucide-react'
import {
  buildCloudView, localSaveLabel,
  type CloudAction, type CloudCapabilities, type CompactCloudInput, type CompactCloudView, type CompactLocalSave
} from './cloud-status'
import { compactToolbarCopy } from './copy'
import { SyncStatusPopover } from './sync-status-popover'

export const TaskBar = createContext<{ title: ReactNode; tail: ReactNode } | null>(null)

export type CompactToolbarViewMode = 'page' | 'quadrants' | 'calendar'

export type CompactToolbarProps = {
  locale?: string
  surface?: 'window' | 'docked'
  dateLabel: string
  selectedDay: string
  today: string
  viewMode: CompactToolbarViewMode
  originalOpen?: boolean
  detailOpen?: boolean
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
  onOpenDidaSync?: () => void
  didaSyncIndicator?: { phase: string; conflicts: number; label: string }
  /** Emits one explicit action. `retry-status` only reads cloudStatus; `enable` still uses host opt-in. */
  onCloudAction?: (action: CloudAction) => void
}

function SyncTriggerIcon({ view }: { view: CompactCloudView }) {
  if (view.phase === 'synced') return <CloudCheck size={16} aria-hidden />
  if (view.phase === 'off' || view.phase === 'signed-out') return <CloudOff size={15} aria-hidden />
  if (view.phase === 'reading' || view.phase === 'enabling' || view.phase === 'syncing') {
    return <RefreshCw size={15} className="ct-spin" aria-hidden />
  }
  if (view.tone === 'warning' || view.tone === 'danger') return <AlertTriangle size={15} aria-hidden />
  return <Cloud size={15} aria-hidden />
}

export function CompactToolbar({
  locale = 'zh-CN', surface = 'window', dateLabel, selectedDay, today, viewMode, originalOpen = false,
  detailOpen = false, pinned = false, canPin = true, busy = false, localSave = 'idle', cloud, cloudCapabilities,
  datePicker, onPreviousDay, onNextDay, onToday, onChooseDate, onSelectView, onTogglePin,
  onDockToWorkbench, onOpenDesktop, onCollapseQuickNote, onOpenOriginalNote, onOpenDidaSync, didaSyncIndicator, onCloudAction, dockedControls
}: CompactToolbarProps) {
  const { toolbar: copy } = compactToolbarCopy(locale)
  const pinLabel = pinned ? copy.unpin : copy.pin
  const isToday = selectedDay === today
  const bar = useContext(TaskBar)
  const showDate = !detailOpen && (bar || originalOpen || viewMode !== 'calendar')
  const localMessage = localSaveLabel(localSave, locale)
  const showLocal = localSave !== 'idle' && (originalOpen || localSave !== 'saved')
  const modes = [
    { mode: 'page', label: copy.listLabel, icon: List },
    { mode: 'quadrants', label: copy.viewQuadrants, icon: LayoutGrid },
    { mode: 'calendar', label: copy.viewCalendar, icon: Calendar }
  ] as const
  const more = surface === 'window' && onDockToWorkbench && (
    <CompactMore label={copy.more} dockLabel={copy.dock} disabled={busy} onDock={onDockToWorkbench} />
  )

  return (
    <section className={'compact-notes-toolbar ct-compact' + (surface === 'docked' ? ' is-docked' : '')}
      data-agenda={bar ? true : undefined} data-surface={surface} data-phase={buildCloudView(cloud, cloudCapabilities, locale).phase} aria-label={copy.toolbarLabel}>
      <header className="ct-chrome">
        <div className="ct-sections" role="group" aria-label={copy.sectionGroup}>
          <button type="button" aria-label={copy.tasks} title={copy.tasks} aria-pressed={!originalOpen}
            disabled={busy || !onSelectView} onClick={() => onSelectView?.('page')}>
            <SquareCheckBig size={15} aria-hidden /> <span>{copy.tasks}</span>
          </button>
          <button type="button" data-note-original className="note-open-original" aria-label={copy.notes} title={copy.notes} aria-pressed={originalOpen}
            disabled={busy || (!originalOpen && !onOpenOriginalNote)} onClick={originalOpen ? undefined : onOpenOriginalNote}>
            <BookOpen size={15} aria-hidden /> <span>{copy.notes}</span>
          </button>
        </div>
        <div className="ct-actions">
          <SyncStatusMenu {...{ locale, cloud, cloudCapabilities }} onAction={onCloudAction} />
          {onOpenDidaSync && (
            <button type="button" className="ct-icon ct-dida-btn" aria-haspopup="dialog"
              title={didaSyncIndicator?.label ?? (locale.toLowerCase().startsWith('zh') ? '滴答清单 / TickTick 同步' : 'Dida365 / TickTick Sync')}
              aria-label={didaSyncIndicator?.label ?? (locale.toLowerCase().startsWith('zh') ? '滴答清单 / TickTick 同步' : 'Dida365 / TickTick Sync')}
              onClick={onOpenDidaSync}>
              {didaSyncIndicator?.phase === 'syncing'
                ? <RefreshCw size={15} className="ct-spin" aria-hidden />
                : <ListChecks size={15} aria-hidden />}
              {didaSyncIndicator && didaSyncIndicator.phase !== 'disconnected' && (
                <span
                  className="dnt-side-dida-dot"
                  data-phase={didaSyncIndicator.conflicts > 0 ? 'error' : didaSyncIndicator.phase}
                  aria-hidden
                />
              )}
            </button>
          )}
          {surface === 'window' && canPin && onTogglePin && (
            <button type="button" className="ct-icon ct-pin" aria-pressed={pinned}
              title={pinLabel} aria-label={pinLabel} onClick={onTogglePin}>
              {pinned ? <Pin size={17} aria-hidden /> : <PinOff size={17} aria-hidden />}
            </button>
          )}
          {onOpenDesktop && (
            <button type="button" className="ct-icon" title={copy.openDesktop}
              aria-label={copy.openDesktop} onClick={onOpenDesktop}>
              <Maximize2 size={17} aria-hidden />
            </button>
          )}
          {surface === 'docked' && onCollapseQuickNote && (
            <button type="button" className="ct-icon" title={copy.collapse}
              aria-label={copy.collapse} onClick={onCollapseQuickNote}>
              <Minimize2 size={16} aria-hidden />
            </button>
          )}
          {surface === 'docked' && dockedControls}
          {!showDate && more}
        </div>
      </header>

      {showDate && <div className="ct-date-row" data-today={isToday}>
        {bar ? bar.title : <>
        {isToday && <span className="ct-today-heading" aria-current="date">{copy.today}</span>}
        <div className="ct-date-slot">
          {datePicker ?? (onChooseDate ? (
            <button type="button" className="ct-date" aria-haspopup="dialog"
              aria-label={`${copy.chooseDate}：${dateLabel}`} title={dateLabel} disabled={busy} onClick={onChooseDate}>
              <span>{dateLabel}</span>
              <ChevronDown size={14} aria-hidden />
            </button>
          ) : <span className="ct-date-static" title={dateLabel}>{dateLabel}</span>)}
        </div>
        <div className="ct-day-nav" role="group" aria-label={copy.dateNavigation}>
          {onPreviousDay && <button type="button" className="ct-icon" title={copy.previousDay}
            aria-label={copy.previousDay} disabled={busy} onClick={onPreviousDay}>
            <ChevronLeft size={16} aria-hidden />
          </button>}
          {!isToday && onToday && <button type="button" className="ct-today" aria-label={copy.backToToday}
            disabled={busy} onClick={onToday}>{copy.today}</button>}
          {onNextDay && <button type="button" className="ct-icon" title={copy.nextDay}
            aria-label={copy.nextDay} disabled={busy} onClick={onNextDay}>
            <ChevronRight size={16} aria-hidden />
          </button>}
        </div>
        </>}
        {more}
      </div>}

      {!detailOpen && !originalOpen && (
        <div className="ct-modes" role="group" aria-label={copy.viewGroup}>
          {modes.map(({ mode, label, icon: Icon }) => (
            <button key={mode} type="button" aria-label={label} title={label}
              aria-pressed={viewMode === mode} disabled={busy || !onSelectView} onClick={() => onSelectView?.(mode)}>
              <Icon size={16} aria-hidden /> <span>{label}</span>
            </button>
          ))}
          {bar?.tail}
        </div>
      )}
      {!detailOpen && showLocal && (
        <div className="ct-local-row">
          {localSave === 'saved' && <Check size={14} aria-hidden />}
          <span className="ct-local" data-local-save={localSave} aria-live="polite">{localMessage}</span>
        </div>
      )}
    </section>
  )
}

function CompactMore({ label, dockLabel, disabled, onDock }: {
  label: string; dockLabel: string; disabled: boolean; onDock: () => void
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (disabled) { setOpen(false); return }
    if (!open) return
    action.current?.focus()
    const outside = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open, disabled])

  return (
    <div className="ct-more" ref={wrap} onBlur={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }} onKeyDown={event => {
      if (!open || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }}>
      <button type="button" ref={trigger} className="ct-icon" title={label} aria-label={label}
        aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} onClick={() => setOpen(!open)}>
        <Ellipsis size={17} aria-hidden />
      </button>
      {open && !disabled && <div id={id} className="ct-popover ct-more-popover">
        <button type="button" className="ct-action is-quiet" ref={action} aria-label={dockLabel} onClick={() => {
          setOpen(false)
          trigger.current?.focus()
          onDock()
        }}><PanelLeft size={16} aria-hidden /> {dockLabel}</button>
      </div>}
    </div>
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
