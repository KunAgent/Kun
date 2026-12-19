import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, CalendarDays, ChevronDown, ChevronRight, Folder, History, LayoutGrid, List, Minimize2, Monitor, PanelLeft, Pin, Plus, SlidersHorizontal, Tag, X } from 'lucide-react'
import { UNDATED_NOTE_DAY } from '@shared/daily-notes'
import { TODO_COMPLETE_EXIT_DELAY_MS, useListExitMotion } from '../../components/sidebar/use-list-exit-motion'
import { noteDate } from '../calendar'
import type { Quadrant } from '../tasks'
import type { DailyNotesDesktopProps, DesktopLayout, DesktopOperationResult, DesktopViewMode } from './contract'
import { desktopCopy } from './copy'
import { DesktopError, trapDesktopTab } from './dialog'
import { ActiveTagFilters, DesktopFilters } from './desktop-filter'
import { DesktopNavigation, scopeName } from './navigation'
import { ManageOrganizationDialog } from './organization-dialogs'
import { MoveTaskPopover, TaskTagsPopover } from './task-organization-popovers'
import { DateTaskSections, DesktopTaskQuadrants, EmptyTasks } from './task-views'
import {
  desktopListColor, desktopListPath, desktopScopeKey, filterDesktopTasks, taskOrganization,
  type DesktopDateOrder, type DesktopOrganizationChange, type DesktopScope, type DesktopTask
} from './model'
import '../notes.css'
import '../attachments.css'
import './desktop.css'

type DesktopDialogState = { type: 'filter' } | { type: 'manage'; section: 'lists' | 'tags'; create?: 'list' | 'tag' }
type PickerState = { kind: 'move' | 'tags'; taskId: string; source: 'inspector' | 'row'; trigger: HTMLButtonElement }
type MoveUndo = { taskId: string; from: string | null; to: string | null }
type DetailReturn = {
  trigger: HTMLElement | null
  top: number | null
  rowTop: number | null
  taskId: string | null
  parent: HTMLElement | null
  group: HTMLElement | null
}

function layoutForWidth(width: number): DesktopLayout {
  return width >= 1024 ? 'wide' : width >= 720 ? 'medium' : 'compact'
}

async function succeeded(operation: () => DesktopOperationResult) {
  try { return (await operation()) !== false } catch { return false }
}

function toggleDisclosure(previous: ReadonlySet<string>, key: string) {
  const next = new Set(previous)
  if (!next.delete(key)) next.add(key)
  return next
}

function canRestoreFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  return Boolean(element?.isConnected && !element.closest('[inert], [hidden], [data-exiting="true"]'))
}

export function DailyNotesDesktop<T extends DesktopTask>(props: DailyNotesDesktopProps<T>) {
  return <DesktopWorkspace key={props.notebookScopeKey} {...props} />
}

function DesktopWorkspace<T extends DesktopTask>(props: DailyNotesDesktopProps<T>) {
  const {
    locale, today, tasks, organization, onOrganizationChange, onCreateAndSelectTaskTag, onAddTask, onToggleTask, onChangeQuadrant,
    renderCalendar, renderTaskDetail, renderQuadrants, renderCompact, layout: layoutProp = 'auto',
    initialScope = { kind: 'today' }, initialMode = 'list', onViewModeChange, nativeWindowControls, reserveNativeWindowControls,
    onCollapseToQuickNote, syncControl, didaSyncAction, pin, loading = false, organizationDisabled = false, taskActionsDisabled = false
  } = props
  const copy = desktopCopy(locale)
  const shellRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const navToggleRef = useRef<HTMLButtonElement>(null)
  const addInputRef = useRef<HTMLInputElement>(null)
  const draftRevision = useRef(0)
  const composingDraft = useRef(false)
  const moveAnchor = useRef<HTMLButtonElement>(null)
  const tagsAnchor = useRef<HTMLButtonElement>(null)
  const rowPickerAnchor = useRef<HTMLButtonElement | null>(null)
  const detailReturn = useRef<DetailReturn | null>(null)
  const detailRequest = useRef<AbortController | null>(null)
  const restoreFocus = useRef(false)
  const uiBusy = useRef(false)
  const orgBusy = useRef(false)
  const [detectedLayout, setDetectedLayout] = useState<DesktopLayout>('compact')
  const [localMode, setMode] = useState<DesktopViewMode>(initialMode)
  const mode = props.mode ?? localMode
  const [dateOrder, setDateOrder] = useState<DesktopDateOrder | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set<string>())
  const [expandedTasks, setExpandedTasks] = useState(() => new Set<string>())
  const [chosenScope, setScope] = useState<DesktopScope>(initialScope)
  const [tagIds, setTagIds] = useState<string[]>([])
  const [selection, setSelection] = useState<string | null>(null)
  const [adopted, setAdopted] = useState<{ from: string; to: string } | null>(null)
  const [dialog, setDialog] = useState<DesktopDialogState | null>(null)
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [navCollapsed, setNavCollapsed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [undo, setUndo] = useState<MoveUndo | null>(null)
  const [pending, setPending] = useState(false)
  const [organizationPending, setOrganizationPending] = useState(false)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [focusScopeHeading, setFocusScopeHeading] = useState(false)
  const detailId = useId()
  const navigationId = useId()
  const moveId = useId()
  const tagsId = useId()
  const rowMoveId = useId()
  const rowTagsId = useId()

  const layout = layoutProp === 'auto' ? detectedLayout : layoutProp
  const scope: DesktopScope = chosenScope.kind === 'list' && !organization.lists.some(list => list.id === chosenScope.id)
    ? { kind: 'inbox' } : chosenScope
  const activeTags = tagIds.filter(id => organization.tags.some(tag => tag.id === id))
  const scopeIdKey = desktopScopeKey(scope)
  const activeTagsKey = activeTags.join(',')
  const taskExits = useListExitMotion<T>(task => task.id)
  const clearTaskExits = taskExits.clear
  useEffect(() => { clearTaskExits() }, [activeTagsKey, clearTaskExits, dateOrder, mode, scopeIdKey])
  const visibleTasks = filterDesktopTasks(tasks, organization, scope, activeTags, today)
  const hasVisibleTasks = visibleTasks.length > 0 || taskExits.trackedScopes().length > 0
  const findTask = (id: string | null) => {
    if (!id) return undefined
    const resolved = adopted?.from === id ? adopted.to : id
    return tasks.find(task => task.id === resolved) ?? tasks.find(task => task.id === id)
  }
  const selected = findTask(selection)
  const inspected = selected && mode === 'list' && props.focusedTask?.day === selected.day ? props.focusedTask : selected
  const pickerTask = picker ? findTask(picker.taskId) : undefined
  const detailOpen = Boolean(selected) && layout !== 'wide' && !(layout === 'compact' && renderCompact)
  const showInspector = detailOpen || layout === 'wide'
  const showNavigation = layout === 'compact' ? navOpen : !navCollapsed
  const organizationBusy = organizationDisabled || organizationPending || loading
  const tasksBusy = taskActionsDisabled || pending || loading
  const selectedOrganization = inspected?.parentLine === null ? taskOrganization(organization, inspected.id) : null
  const detailListColor = selectedOrganization && desktopListColor(selectedOrganization.listId)
  const openPicker = picker && pickerTask && (picker.source === 'row' || inspected?.id === pickerTask.id) ? picker : null
  const inspectorPicker = openPicker?.source === 'inspector' ? openPicker : null
  const rowPicker = openPicker?.source === 'row' ? openPicker : null
  const rowPickerOrganization = rowPicker && pickerTask ? taskOrganization(organization, pickerTask.id) : null
  const order = dateOrder ?? (scope.kind === 'completed' || scope.kind === 'earlier' ? 'desc' : 'asc')
  const SortIcon = order === 'asc' ? ArrowUp : ArrowDown
  const title = scopeName(copy, organization, scope)
  const selectedList = scope.kind === 'list' ? organization.lists.find(list => list.id === scope.id) : undefined
  const group = selectedList && organization.groups.find(item => item.id === selectedList.groupId)
  const completedCount = visibleTasks.filter(task => task.done).length
  const earlierCount = mode === 'list' && scope.kind === 'today' && !loading
    ? filterDesktopTasks(tasks, organization, { kind: 'earlier' }, activeTags, today).length : 0
  const canAdd = mode === 'list' && scope.kind !== 'completed' && scope.kind !== 'earlier'
  const addUnavailable = tasksBusy || Boolean(selectedList && organizationBusy)
  const macShortcut = /Mac/.test(globalThis.navigator?.platform ?? '')
  const focusQuickAdd = useCallback((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.shiftKey
      || event.key.toLowerCase() !== 'n' || !(macShortcut ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      || !canAdd || (!adding && addUnavailable) || dialog || openPicker || detailOpen || !addInputRef.current) return
    event.preventDefault()
    setNavOpen(false)
    addInputRef.current.focus()
  }, [addUnavailable, adding, canAdd, detailOpen, dialog, macShortcut, openPicker])

  useEffect(() => {
    // In the standalone window the body has focus until the first interaction.
    const doc = shellRef.current?.ownerDocument
    if (!doc?.documentElement.classList.contains('daily-notes-standalone')) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target === doc.body) focusQuickAdd(event)
    }
    doc.addEventListener('keydown', onKeyDown)
    return () => doc.removeEventListener('keydown', onKeyDown)
  }, [focusQuickAdd])
  const undoAvailable = undo && tasks.some(task => task.id === undo.taskId)
    && taskOrganization(organization, undo.taskId).listId === undo.to
    && (undo.from === null || organization.lists.some(list => list.id === undo.from)) ? undo : null

  useLayoutEffect(() => {
    const element = shellRef.current
    if (layoutProp !== 'auto' || !element) return
    const measure = (width: number) => { if (width > 0) setDetectedLayout(layoutForWidth(width)) }
    measure(element.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      if (entries[0]) measure(entries[0].contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [layoutProp])

  const closeDetail = useCallback((restore = true) => {
    detailRequest.current?.abort()
    detailRequest.current = null
    restoreFocus.current = restore && (detailOpen || mode === 'list')
    if (!restoreFocus.current) detailReturn.current = null
    setPicker(null)
    setSelection(null)
  }, [detailOpen, mode])

  useEffect(() => () => detailRequest.current?.abort(), [])

  useLayoutEffect(() => {
    if (!focusScopeHeading) return
    const main = mainRef.current
    if (main) {
      main.scrollTop = 0
      main.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true })
    }
    setFocusScopeHeading(false)
  }, [focusScopeHeading])

  useLayoutEffect(() => {
    if (detailOpen && !shellRef.current?.querySelector('.dnt-popover')) closeRef.current?.focus({ preventScroll: true })
  }, [detailOpen])

  useLayoutEffect(() => {
    const origin = detailReturn.current
    const main = mainRef.current
    if (!selected?.id || layout !== 'wide' || mode !== 'list' || !main || origin?.rowTop == null) return
    const row = origin.trigger?.closest('.dnt-row')
    if (row) main.scrollTop += row.getBoundingClientRect().top - main.getBoundingClientRect().top - origin.rowTop
    origin.rowTop = null
  }, [layout, mode, selected?.id])

  useLayoutEffect(() => {
    if (!loading && selection && !selected) closeDetail()
    if (loading || selection || !restoreFocus.current) return
    restoreFocus.current = false
    const origin = detailReturn.current
    detailReturn.current = null
    const main = mainRef.current
    if (origin?.top != null && main) main.scrollTop = origin.top
    const replacement = !canRestoreFocus(origin?.trigger) && origin?.taskId && main
      ? Array.from(main.querySelectorAll<HTMLButtonElement>('.dnt-task-button[data-task-id]'))
        .find(button => button.dataset.taskId === origin.taskId && canRestoreFocus(button))
      : null
    const focus = [origin?.trigger, replacement, origin?.parent, origin?.group,
      shellRef.current?.querySelector<HTMLElement>('.dnt-views [aria-pressed="true"]')].find(canRestoreFocus)
    focus?.focus({ preventScroll: true })
  }, [closeDetail, loading, selected, selection])

  async function selectTask(id: string, trigger?: HTMLButtonElement) {
    const task = tasks.find(item => item.id === id)
    if (!task) return
    const opener = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    const list = mode === 'list' ? mainRef.current : null
    const row = list && opener?.closest('.dnt-row')
    detailReturn.current = {
      trigger: opener,
      top: list?.scrollTop ?? null,
      rowTop: layout === 'wide' && list && row ? row.getBoundingClientRect().top - list.getBoundingClientRect().top : null,
      taskId: list ? task.id : null,
      parent: list ? opener?.closest('.dnt-subtasks')?.previousElementSibling?.querySelector('.dnt-subtask-toggle') ?? null : null,
      group: list ? opener?.closest('.dnt-date-section')?.querySelector('.dnt-section-toggle') ?? null : null
    }
    restoreFocus.current = false
    detailRequest.current?.abort()
    const request = new AbortController()
    detailRequest.current = request
    setPicker(null)
    setAdopted(null)
    setSelection(id)
    const onSelect = props.onSelectTask
    if (onSelect && !await succeeded(() => onSelect(task, request.signal)) && !request.signal.aborted) {
      closeDetail()
    }
  }

  function togglePicker(kind: PickerState['kind'], trigger: HTMLButtonElement) {
    if (!inspected || organizationBusy || orgBusy.current) return
    if (inspectorPicker?.kind === kind) dismissPicker(inspectorPicker, true)
    else setPicker({ kind, taskId: inspected.id, source: 'inspector', trigger })
  }

  function toggleRowPicker(task: T, kind: PickerState['kind'], trigger: HTMLButtonElement) {
    if (organizationBusy || orgBusy.current) return
    if (rowPicker?.kind === kind && pickerTask?.id === task.id) dismissPicker(rowPicker, true)
    else {
      rowPickerAnchor.current = trigger
      setPicker({ kind, taskId: task.id, source: 'row', trigger })
    }
  }

  function dismissPicker(present: PickerState, restore: boolean) {
    setPicker(current => current === present ? null : current)
    if (restore && present.trigger.isConnected && !present.trigger.disabled && !present.trigger.closest('[data-exiting="true"]')) {
      present.trigger.focus({ preventScroll: true })
    }
  }

  async function switchMode(next: DesktopViewMode) {
    if (next === mode) return true
    if (onViewModeChange && !await runTask(() => onViewModeChange(next))) return false
    closeDetail(false)
    setMode(next)
    setNavOpen(false)
    return true
  }

  async function chooseScope(next: DesktopScope) {
    if (mode === 'calendar' && !await switchMode('list')) return false
    closeDetail(false)
    setScope(next)
    if (layout === 'compact' && navOpen) navToggleRef.current?.focus()
    setNavOpen(false)
    return true
  }

  async function toggleTag(id: string, crossList = false) {
    if (crossList && !await chooseScope({ kind: 'all' })) return
    setTagIds(current => current.includes(id) ? current.filter(tagId => tagId !== id) : [...current, id])
  }

  async function runTask(operation: () => DesktopOperationResult) {
    if (uiBusy.current || taskActionsDisabled || loading) return false
    uiBusy.current = true
    setPending(true)
    setError(null)
    const ok = await succeeded(operation)
    if (!ok) setError(copy.failure)
    uiBusy.current = false
    setPending(false)
    return ok
  }

  async function runOrganization(operation: () => DesktopOperationResult) {
    if (orgBusy.current || organizationDisabled || loading || !shellRef.current) return false
    orgBusy.current = true
    setOrganizationPending(true)
    const ok = await succeeded(operation)
    orgBusy.current = false
    setOrganizationPending(false)
    return ok
  }

  async function changeOrganization(change: DesktopOrganizationChange) {
    const ok = await runOrganization(() => onOrganizationChange(change))
    if (ok && change.type === 'delete-tag') setTagIds(previous => previous.filter(id => id !== change.id))
    if (ok && change.type === 'delete-list') setScope(previous => previous.kind === 'list' && previous.id === change.id ? { kind: 'inbox' } : previous)
    return ok
  }

  async function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const title = draft.trim()
    if (!title || composingDraft.current || addUnavailable || uiBusy.current) return
    const listId = scope.kind === 'list' ? scope.id : null
    const submittedRevision = draftRevision.current
    // Keep focus when the submit button becomes disabled, without stealing it after the save.
    addInputRef.current?.focus({ preventScroll: true })
    setAdding(true)
    const targetDay = scope.kind === 'undated' ? UNDATED_NOTE_DAY : today
    await runTask(async () => {
      const result = await onAddTask({ title, day: targetDay, listId })
      if (result === false) return false
      if (draftRevision.current === submittedRevision && !composingDraft.current) setDraft('')
      if (result === 'saved-to-inbox') setError(copy.savedToInbox)
      return true
    })
    setAdding(false)
  }

  async function toggleTask(task: T, done: boolean) {
    const leavesGroup = mode === 'list' && task.parentLine === null && task.done !== done
    const patched = { ...task, done } as T
    if (leavesGroup) taskExits.hold(task.id, { item: patched })
    const ok = await runTask(() => onToggleTask(task, done))
    if (leavesGroup) {
      if (ok) taskExits.commit(task.id, { delayMs: TODO_COMPLETE_EXIT_DELAY_MS, item: patched })
      else taskExits.cancel(task.id)
    }
    return ok
  }

  async function changeQuadrant(task: T, quadrant: Quadrant | null) {
    if (task.quadrant === quadrant) return true
    const leavesQuadrant = mode === 'quadrants'
    if (leavesQuadrant) taskExits.hold(task.id)
    const ok = await runTask(() => onChangeQuadrant(task, quadrant))
    if (leavesQuadrant) {
      if (ok) taskExits.commit(task.id)
      else taskExits.cancel(task.id)
    }
    return ok
  }

  function classifyTask(task: T, operation: (taskId: string) => DesktopOperationResult) {
    return runOrganization(async () => {
      const taskId = props.onAdoptTask ? await props.onAdoptTask(task) : task.id
      if (!taskId) return false
      if (taskId !== task.id) {
        setAdopted({ from: task.id, to: taskId })
        if (detailReturn.current?.taskId === task.id) detailReturn.current.taskId = taskId
        setExpandedTasks(current => current.has(task.id) && !current.has(taskId) ? new Set([...current, taskId]) : current)
      }
      return operation(taskId)
    })
  }

  async function moveTask(task: T, from: string | null, to: string | null) {
    const leavesList = (scope.kind === 'inbox' && to !== null) || (scope.kind === 'list' && to !== scope.id)
    if (leavesList) taskExits.hold(task.id)
    const ok = await classifyTask(task, async taskId => {
      const moved = await succeeded(() => onOrganizationChange({ type: 'move-task', taskId, listId: to, expectedListId: from }))
      if (moved) setUndo({ taskId, from, to })
      return moved
    })
    if (leavesList) {
      if (ok) taskExits.commit(task.id)
      else taskExits.cancel(task.id)
    }
    return ok
  }

  async function saveTaskTags(task: T, ids: string[]) {
    const leavesFilter = activeTags.length > 0 && !activeTags.every(id => ids.includes(id))
    if (leavesFilter) taskExits.hold(task.id)
    const ok = await classifyTask(task, taskId => onOrganizationChange({ type: 'set-task-tags', taskId, tagIds: ids }))
    if (leavesFilter) {
      if (ok) taskExits.commit(task.id)
      else taskExits.cancel(task.id)
    }
    return ok
  }

  async function undoMove(move: MoveUndo) {
    setError(null)
    taskExits.cancel(move.taskId)
    if (await changeOrganization({ type: 'move-task', taskId: move.taskId, listId: move.from, expectedListId: move.to })) setUndo(null)
    else setError(copy.failure)
  }

  const viewOptions = [
    { mode: 'list', label: copy.listView, Icon: List },
    { mode: 'quadrants', label: copy.quadrants, Icon: LayoutGrid },
    { mode: 'calendar', label: copy.calendar, Icon: CalendarDays }
  ] as const
  const rows = {
    tasks: visibleTasks,
    taskExits,
    copy,
    organization,
    selectedTaskId: inspected?.id ?? null,
    onSelectTask: selectTask,
    onToggleTask: toggleTask,
    disabled: tasksBusy,
    organizationBusy,
    activeRowPicker: rowPicker && pickerTask ? { kind: rowPicker.kind, taskId: pickerTask.id } : null,
    rowPickerIds: { move: rowMoveId, tags: rowTagsId },
    onOpenRowPicker: toggleRowPicker,
    showList: scope.kind !== 'list' && scope.kind !== 'inbox'
  }
  const addLabel = selectedList ? copy.addTo(selectedList.name) : copy.add
  const dialogProps = { snapshot: organization, copy, close: () => setDialog(null), disabled: organizationBusy }
  const pickerProps = openPicker && { snapshot: organization, copy, disabled: organizationBusy,
    close: (restore: boolean) => dismissPicker(openPicker, restore) }
  const moveNotice = undoAvailable && <div className="dnt-toast">
    <span role="status">{copy.moved(desktopListPath(organization, undoAvailable.to, copy.inbox))}</span>
    <button type="button" className="dnt-button" disabled={organizationBusy} onClick={() => { void undoMove(undoAvailable) }}>{copy.undo}</button>
    <button type="button" className="dnt-icon" aria-label={copy.close} onClick={() => setUndo(null)}><X size={16} /></button>
  </div>

  return <div className="dnt-shell" data-layout={layout} ref={shellRef} onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return
    if (event.key === 'Escape' && layout === 'compact' && navOpen && !dialog && !openPicker && !detailOpen) {
      event.preventDefault()
      event.stopPropagation()
      setNavOpen(false)
      navToggleRef.current?.focus({ preventScroll: true })
      return
    }
    focusQuickAdd(event.nativeEvent)
    if (event.nativeEvent.defaultPrevented) event.stopPropagation()
  }}>
    {layout === 'compact' && renderCompact ? renderCompact() : <>
      <header className="dnt-header" inert={detailOpen}>
        <div className="dnt-brand" data-reserve-native={Boolean(reserveNativeWindowControls && !nativeWindowControls)}>
          {nativeWindowControls}
          <button type="button" className="dnt-icon" ref={navToggleRef} aria-label={copy.navigation} title={copy.navigation}
            aria-expanded={showNavigation} aria-controls={navigationId} onClick={() => {
              if (layout === 'compact') setNavOpen(open => !open)
              else setNavCollapsed(collapsed => !collapsed)
            }}><PanelLeft size={17} /></button>
        </div>
        <div className="dnt-workspace-label"><List size={15} aria-hidden="true" /><strong>{copy.title}</strong></div>
        <div className="dnt-window-actions">
          {syncControl ?? <span className="dnt-local"><Monitor size={16} /><span>{copy.local}</span></span>}
          {pin && <button type="button" className="dnt-icon" aria-label={copy.pin} title={copy.pin} aria-pressed={pin.pinned}
            disabled={tasksBusy} onClick={() => { void runTask(() => pin.onChange(!pin.pinned)) }}><Pin size={16} /></button>}
          {onCollapseToQuickNote && <button type="button" className="dnt-icon" aria-label={copy.collapse} title={copy.collapse}
            disabled={tasksBusy || organizationPending} onClick={() => { if (!orgBusy.current) void runTask(onCollapseToQuickNote) }}><Minimize2 size={16} /></button>}
        </div>
      </header>
      <div className="dnt-body" data-task-list={mode === 'list'} data-navigation={showNavigation}>
        <DesktopNavigation copy={copy} snapshot={organization} tasks={tasks} today={today} scope={scope} tags={activeTags}
          id={navigationId} inert={detailOpen} hidden={!showNavigation} disabled={organizationBusy}
          didaSyncAction={didaSyncAction}
          onScope={chooseScope} onTag={id => toggleTag(id, true)}
          onManage={(section, create) => setDialog({ type: 'manage', section, create })} />
        <div className={`dnt-main${mode === 'list' ? ' dnt-list-main' : ''}`} role={mode !== 'calendar' ? 'main' : undefined}
          inert={detailOpen} ref={mainRef}>
          {!detailOpen && <><DesktopError error={error} />{moveNotice}</>}
          <div className="dnt-list-content">
            {mode !== 'calendar' && <div className="dnt-list-header">
              {group && <div className="dnt-crumb"><Folder size={14} aria-hidden="true" />{group.name} / {copy.list}</div>}
              <div className="dnt-list-title">
                <h1 tabIndex={-1}>{title}</h1>
                {scope.kind === 'today' ? <time dateTime={today}>{noteDate(today).toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'short' })}</time>
                  : (!loading || (mode === 'list' && hasVisibleTasks)) && <span>{copy.count(visibleTasks.length - completedCount, completedCount)}</span>}
              </div>
            </div>}
            <div className="dnt-list-toolbar">
              <nav className="dnt-views" aria-label={copy.views}>
                {viewOptions.map(({ mode: next, label, Icon }) => <button type="button" key={next} aria-pressed={mode === next}
                  title={label} onClick={() => switchMode(next)}><Icon size={16} aria-hidden="true" /><span>{label}</span></button>)}
              </nav>
              {mode !== 'calendar' && <div className="dnt-list-actions">
                <button type="button" className="dnt-button" aria-label={copy.filter} title={copy.filter} aria-haspopup="dialog" onClick={() => setDialog({ type: 'filter' })}>
                  <SlidersHorizontal size={16} /><span>{copy.filter}</span>
                  {activeTags.length > 0 && <span className="dnt-filter-count" aria-hidden="true">{activeTags.length}</span>}
                </button>
                {mode === 'list' && <button type="button" className="dnt-icon" aria-label={copy.byDate} aria-pressed={order === 'desc'}
                  title={order === 'asc' ? copy.oldestFirst : copy.newestFirst} onClick={() => setDateOrder(order === 'asc' ? 'desc' : 'asc')}>
                  <SortIcon size={16} />
                </button>}
              </div>}
            </div>
            {mode !== 'calendar' && <ActiveTagFilters copy={copy} snapshot={organization} ids={activeTags} onTag={toggleTag} clear={() => setTagIds([])} />}
            {canAdd && <form className="dnt-add" onSubmit={addTask} aria-busy={adding}>
              <Plus size={18} aria-hidden="true" /><input ref={addInputRef} aria-label={addLabel} placeholder={addLabel} value={draft}
                aria-keyshortcuts={macShortcut ? 'Meta+N' : 'Control+N'} disabled={!adding && addUnavailable}
                onChange={event => {
                  draftRevision.current += 1
                  setDraft(event.currentTarget.value)
                }}
                onCompositionStart={() => { composingDraft.current = true }} onCompositionEnd={() => { composingDraft.current = false }}
                onBlur={() => { composingDraft.current = false }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (composingDraft.current || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat)) event.preventDefault()
                }} />
              <button type="submit" className="dnt-icon" aria-label={copy.add} title={copy.add}
                disabled={!draft.trim() || addUnavailable || adding} hidden={!draft.trim()}><Plus size={16} /></button>
              {!draft.trim() && !addUnavailable && <kbd aria-hidden="true">{macShortcut ? '⌘ N' : 'Ctrl+N'}</kbd>}
            </form>}
            {mode === 'calendar' ? <div className="dnt-native-view daily-notes">{renderCalendar(selectTask)}</div>
              : loading && (mode !== 'list' || !hasVisibleTasks) ? <p className="dnt-muted" role="status">{copy.loading}</p>
              : !hasVisibleTasks && (mode === 'list' || activeTags.length > 0)
                ? <EmptyTasks copy={copy} filtered={activeTags.length > 0} onClear={() => setTagIds([])} />
              : mode === 'list' ? <DateTaskSections {...rows} locale={locale} today={today} completedOnly={scope.kind === 'completed'}
                todayOnly={scope.kind === 'today'} order={order} completedOrder={dateOrder ?? 'desc'} notebookTasks={tasks}
                collapsedGroups={collapsedGroups} expandedTasks={expandedTasks}
                onToggleGroup={key => {
                  if (rowPicker) dismissPicker(rowPicker, false)
                  setCollapsedGroups(current => toggleDisclosure(current, key))
                }}
                onToggleSubtasks={id => setExpandedTasks(current => toggleDisclosure(current, id))} />
              : renderQuadrants ? <div className="dnt-native-view daily-notes">{renderQuadrants({ tasks: visibleTasks,
              selectedTaskId: rows.selectedTaskId, onSelectTask: selectTask, onToggleTask: toggleTask, onChangeQuadrant: changeQuadrant })}</div>
              : <DesktopTaskQuadrants {...rows} locale={locale} onChangeQuadrant={changeQuadrant} />}
            {earlierCount > 0 && <footer className="dnt-list-footer">
              <span><History size={16} aria-hidden="true" />{copy.earlierCount(earlierCount)}</span>
              <button type="button" className="dnt-button" onClick={() => {
                void chooseScope({ kind: 'earlier' }).then(chosen => {
                  if (chosen) setFocusScopeHeading(true)
                })
              }}>{copy.viewEarlier}<ChevronRight size={15} aria-hidden="true" /></button>
            </footer>}
          </div>
          {rowPicker && pickerTask && rowPickerOrganization && pickerProps && (
            rowPicker.kind === 'move'
              ? <MoveTaskPopover key={`row-move:${pickerTask.id}`} {...pickerProps} id={rowMoveId} anchor={rowPickerAnchor}
                  from={rowPickerOrganization.listId} move={to => moveTask(pickerTask, rowPickerOrganization.listId, to)} />
              : <TaskTagsPopover key={`row-tags:${pickerTask.id}`} {...pickerProps} id={rowTagsId} anchor={rowPickerAnchor}
                  current={rowPickerOrganization.tagIds} saveTags={ids => saveTaskTags(pickerTask, ids)}
                  createTag={onCreateAndSelectTaskTag && (name => classifyTask(pickerTask, taskId => onCreateAndSelectTaskTag({ taskId, name })))} />
          )}
        </div>
        {detailOpen && <div className="dnt-drawer-backdrop" aria-hidden="true" onClick={() => {
          if (!openPicker) closeDetail()
          else if (!orgBusy.current) dismissPicker(openPicker, true)
        }} />}
        {showInspector && <aside className="dnt-inspector" role={detailOpen ? 'dialog' : undefined}
          aria-labelledby={detailId} aria-modal={detailOpen || undefined}
          onKeyDown={event => {
            if (detailOpen) trapDesktopTab(event)
            if (event.key === 'Escape' && !event.defaultPrevented) {
              event.stopPropagation()
              if (!openPicker) closeDetail()
              else if (!orgBusy.current) dismissPicker(openPicker, true)
            }
          }}>
          <div className="dnt-inspector-header">
            {selected && <button ref={closeRef} type="button" className="dnt-icon dnt-inspector-close" aria-label={copy.close} title={copy.close}
              onClick={() => closeDetail()}><X size={17} /></button>}
            <h2 id={detailId} className={selectedOrganization ? 'dnt-sr-only' : undefined}>{copy.details}</h2>
            {inspected && selectedOrganization && <div className="dnt-inspector-list" key={`list:${inspected.id}`}>
              <button type="button" ref={moveAnchor} className="dnt-field" aria-label={copy.moveTask} aria-haspopup="dialog"
                aria-expanded={inspectorPicker?.kind === 'move'} aria-controls={inspectorPicker?.kind === 'move' ? moveId : undefined}
                aria-disabled={organizationBusy || undefined} onClick={event => togglePicker('move', event.currentTarget)}>
                {detailListColor ? <span className="dnt-list-dot" data-list-color={detailListColor} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}
                <span className="dnt-ellipsis">{desktopListPath(organization, selectedOrganization.listId, copy.inbox)}</span><ChevronDown size={14} aria-hidden="true" />
              </button>
              {inspectorPicker?.kind === 'move' && pickerProps && <MoveTaskPopover {...pickerProps} id={moveId} anchor={moveAnchor}
                from={selectedOrganization.listId} move={to => moveTask(inspected, selectedOrganization.listId, to)} />}
            </div>}
          </div>
          {detailOpen && <div className="dnt-inspector-notices"><DesktopError error={error} />{moveNotice}</div>}
          {inspected ? <>
            {selectedOrganization && <div className="dnt-detail-fields" key={`fields:${inspected.id}`}>
              <button type="button" ref={tagsAnchor} className="dnt-field dnt-detail-tags" aria-label={copy.editTags} aria-haspopup="dialog"
                aria-expanded={inspectorPicker?.kind === 'tags'} aria-controls={inspectorPicker?.kind === 'tags' ? tagsId : undefined}
                aria-disabled={organizationBusy || undefined} onClick={event => togglePicker('tags', event.currentTarget)}>
                <Tag size={15} aria-hidden="true" /><span className="dnt-chips">{selectedOrganization.tagIds.length ? organization.tags.filter(tag => selectedOrganization.tagIds.includes(tag.id))
                  .map(tag => <span className="dnt-chip" key={tag.id}>{tag.name}</span>) : copy.noTags}</span><ChevronDown size={14} aria-hidden="true" />
              </button>
              {inspectorPicker?.kind === 'tags' && pickerProps && <TaskTagsPopover {...pickerProps} id={tagsId} anchor={tagsAnchor}
                current={selectedOrganization.tagIds} saveTags={ids => saveTaskTags(inspected, ids)}
                createTag={onCreateAndSelectTaskTag && (name => classifyTask(inspected, taskId => onCreateAndSelectTaskTag({ taskId, name })))} />}
            </div>}
            <div className="dnt-native-detail daily-notes" key={inspected.id} data-quadrant={inspected.quadrant ?? undefined}>
              {loading && mode === 'list' ? <p className="dnt-inspector-empty" role="status">{copy.loading}</p> : renderTaskDetail(inspected, closeDetail)}
            </div>
          </> : <p className="dnt-inspector-empty">{copy.pickTask}</p>}
        </aside>}
      </div>
      {dialog?.type === 'filter' && <DesktopFilters {...dialogProps} scope={scope} activeTags={activeTags}
        onScope={chooseScope} onTag={toggleTag} clear={() => setTagIds([])} />}
      {dialog?.type === 'manage' && <ManageOrganizationDialog {...dialogProps} section={dialog.section}
        initialCreate={dialog.create} apply={changeOrganization} />}
    </>}
  </div>
}
