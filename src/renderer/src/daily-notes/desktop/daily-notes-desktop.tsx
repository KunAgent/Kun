import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, CalendarDays, ChevronDown, Folder, LayoutGrid, List, Monitor, PanelLeft, Pin, Plus, SlidersHorizontal, Tag, X } from 'lucide-react'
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
  desktopListPath, filterDesktopTasks, taskOrganization,
  type DesktopDateOrder, type DesktopOrganizationChange, type DesktopScope, type DesktopTask
} from './model'
import '../notes.css'
import './desktop.css'

type DesktopDialogState = { type: 'filter' } | { type: 'manage'; section: 'lists' | 'tags'; create?: 'list' | 'tag' }
type PickerState = { kind: 'move' | 'tags'; taskId: string; trigger: HTMLButtonElement }
type MoveUndo = { taskId: string; from: string | null; to: string | null }

function layoutForWidth(width: number): DesktopLayout {
  return width >= 1024 ? 'wide' : width >= 720 ? 'medium' : 'compact'
}

async function succeeded(operation: () => DesktopOperationResult) {
  try { return (await operation()) !== false } catch { return false }
}

export function DailyNotesDesktop<T extends DesktopTask>(props: DailyNotesDesktopProps<T>) {
  return <DesktopWorkspace key={props.notebookScopeKey} {...props} />
}

function DesktopWorkspace<T extends DesktopTask>(props: DailyNotesDesktopProps<T>) {
  const {
    locale, today, tasks, organization, onOrganizationChange, onCreateAndSelectTaskTag, onAddTask, onToggleTask, onChangeQuadrant,
    renderCalendar, renderTaskDetail, renderQuadrants, renderCompact, layout: layoutProp = 'auto',
    initialScope = { kind: 'today' }, initialMode = 'list', onViewModeChange, nativeWindowControls, reserveNativeWindowControls,
    onCollapseToQuickNote, syncControl, pin, loading = false, organizationDisabled = false, taskActionsDisabled = false
  } = props
  const copy = desktopCopy(locale)
  const shellRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const navToggleRef = useRef<HTMLButtonElement>(null)
  const moveAnchor = useRef<HTMLButtonElement>(null)
  const tagsAnchor = useRef<HTMLButtonElement>(null)
  const selectedTrigger = useRef<HTMLElement | null>(null)
  const restoreFocus = useRef(false)
  const uiBusy = useRef(false)
  const orgBusy = useRef(false)
  const [detectedLayout, setDetectedLayout] = useState<DesktopLayout>('compact')
  const [localMode, setMode] = useState<DesktopViewMode>(initialMode)
  const mode = props.mode ?? localMode
  const [dateOrder, setDateOrder] = useState<DesktopDateOrder | null>(null)
  const [chosenScope, setScope] = useState<DesktopScope>(initialScope)
  const [tagIds, setTagIds] = useState<string[]>([])
  const [selection, setSelection] = useState<string | null>(null)
  const [adopted, setAdopted] = useState<{ from: string; to: string } | null>(null)
  const [dialog, setDialog] = useState<DesktopDialogState | null>(null)
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [navOpen, setNavOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [undo, setUndo] = useState<MoveUndo | null>(null)
  const [pending, setPending] = useState(false)
  const [organizationPending, setOrganizationPending] = useState(false)
  const [draft, setDraft] = useState('')
  const detailId = useId()
  const navigationId = useId()
  const moveId = useId()
  const tagsId = useId()

  const layout = layoutProp === 'auto' ? detectedLayout : layoutProp
  const scope: DesktopScope = chosenScope.kind === 'list' && !organization.lists.some(list => list.id === chosenScope.id)
    ? { kind: 'inbox' } : chosenScope
  const activeTags = tagIds.filter(id => organization.tags.some(tag => tag.id === id))
  const visibleTasks = filterDesktopTasks(tasks, organization, scope, activeTags, today)
  const selected = selection ? tasks.find(task => task.id === (adopted?.from === selection ? adopted.to : selection) && task.parentLine === null)
    ?? tasks.find(task => task.id === selection && task.parentLine === null) : undefined
  const detailOpen = Boolean(selected) && layout !== 'wide' && !(layout === 'compact' && renderCompact)
  const organizationBusy = organizationDisabled || organizationPending || loading
  const tasksBusy = taskActionsDisabled || pending || loading
  const selectedOrganization = selected ? taskOrganization(organization, selected.id) : null
  const openPicker = selected && picker?.taskId === selected.id ? picker : null
  const order = dateOrder ?? (scope.kind === 'completed' ? 'desc' : 'asc')
  const SortIcon = order === 'asc' ? ArrowUp : ArrowDown
  const title = scopeName(copy, organization, scope)
  const selectedList = scope.kind === 'list' ? organization.lists.find(list => list.id === scope.id) : undefined
  const group = selectedList && organization.groups.find(item => item.id === selectedList.groupId)
  const completedCount = visibleTasks.filter(task => task.done).length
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

  useLayoutEffect(() => {
    if (detailOpen) {
      if (!shellRef.current?.querySelector('.dnt-popover')) closeRef.current?.focus()
    } else if (restoreFocus.current) {
      restoreFocus.current = false
      const trigger = selectedTrigger.current
      if (trigger?.isConnected && !trigger.closest('[inert], [hidden]')) trigger.focus()
      else shellRef.current?.querySelector<HTMLElement>('.dnt-views [aria-pressed="true"]')?.focus()
    }
  }, [detailOpen])

  useLayoutEffect(() => {
    if (!loading && selection && !selected) {
      restoreFocus.current = layout !== 'wide'
      setPicker(null)
      setSelection(null)
      if (restoreFocus.current) {
        restoreFocus.current = false
        const trigger = selectedTrigger.current
        if (trigger?.isConnected && !trigger.closest('[inert], [hidden]')) trigger.focus()
        else shellRef.current?.querySelector<HTMLElement>('.dnt-views [aria-pressed="true"]')?.focus()
      }
    }
  }, [layout, loading, selected, selection])

  function closeDetail() {
    restoreFocus.current = detailOpen
    setPicker(null)
    setSelection(null)
  }

  function selectTask(id: string) {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) selectedTrigger.current = document.activeElement
    setPicker(null)
    setAdopted(null)
    setSelection(id)
    const task = tasks.find(item => item.id === id)
    if (task) props.onSelectTask?.(task)
  }

  function togglePicker(kind: PickerState['kind'], trigger: HTMLButtonElement) {
    if (!selected || organizationBusy || orgBusy.current) return
    if (openPicker?.kind === kind) dismissPicker(openPicker, true)
    else setPicker({ kind, taskId: selected.id, trigger })
  }

  function dismissPicker(present: PickerState, restore: boolean) {
    setPicker(current => current === present ? null : current)
    if (restore && present.trigger.isConnected) present.trigger.focus({ preventScroll: true })
  }

  async function switchMode(next: DesktopViewMode) {
    if (next === mode) return true
    if (onViewModeChange && !await runTask(() => onViewModeChange(next))) return false
    closeDetail()
    setMode(next)
    setNavOpen(false)
    return true
  }

  async function chooseScope(next: DesktopScope) {
    if (mode === 'calendar' && !await switchMode('list')) return false
    closeDetail()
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
    if (!title) return
    const listId = scope.kind === 'list' ? scope.id : null
    if (listId !== null && organizationBusy) return
    if (await runTask(() => onAddTask({ title, day: today, listId }))) setDraft('')
  }

  function toggleTask(task: T, done: boolean) {
    return runTask(() => onToggleTask(task, done))
  }

  function changeQuadrant(task: T, quadrant: Quadrant | null) {
    return task.quadrant === quadrant ? Promise.resolve(true) : runTask(() => onChangeQuadrant(task, quadrant))
  }

  function classifyTask(task: T, operation: (taskId: string) => DesktopOperationResult) {
    return runOrganization(async () => {
      const taskId = props.onAdoptTask ? await props.onAdoptTask(task) : task.id
      if (!taskId) return false
      if (taskId !== task.id) setAdopted({ from: task.id, to: taskId })
      return operation(taskId)
    })
  }

  function moveTask(task: T, from: string | null, to: string | null) {
    return classifyTask(task, async taskId => {
      const ok = await succeeded(() => onOrganizationChange({ type: 'move-task', taskId, listId: to, expectedListId: from }))
      if (ok) setUndo({ taskId, from, to })
      return ok
    })
  }

  async function undoMove(move: MoveUndo) {
    setError(null)
    if (await changeOrganization({ type: 'move-task', taskId: move.taskId, listId: move.from, expectedListId: move.to })) setUndo(null)
    else setError(copy.failure)
  }

  const viewOptions = [
    { mode: 'list', label: copy.listView, Icon: List },
    { mode: 'quadrants', label: copy.quadrants, Icon: LayoutGrid },
    { mode: 'calendar', label: copy.calendar, Icon: CalendarDays }
  ] as const
  const rows = { tasks: visibleTasks, copy, organization, selectedTaskId: selected?.id ?? null, onSelectTask: selectTask,
    onToggleTask: toggleTask, disabled: tasksBusy, showList: scope.kind !== 'list' && scope.kind !== 'inbox' }
  const addLabel = selectedList ? copy.addTo(selectedList.name) : copy.add
  const dialogProps = { snapshot: organization, copy, close: () => setDialog(null), disabled: organizationBusy }
  const pickerProps = openPicker && { snapshot: organization, copy, disabled: organizationBusy,
    close: (restore: boolean) => dismissPicker(openPicker, restore) }
  const moveNotice = undoAvailable && <div className="dnt-toast">
    <span role="status">{copy.moved(desktopListPath(organization, undoAvailable.to, copy.inbox))}</span>
    <button type="button" className="dnt-button" disabled={organizationBusy} onClick={() => { void undoMove(undoAvailable) }}>{copy.undo}</button>
    <button type="button" className="dnt-icon" aria-label={copy.close} onClick={() => setUndo(null)}><X size={16} /></button>
  </div>

  return <div className="dnt-shell" data-layout={layout} ref={shellRef}>
    {layout === 'compact' && renderCompact ? renderCompact() : <>
      <header className="dnt-header" inert={detailOpen}>
        <div className="dnt-brand" data-reserve-native={Boolean(reserveNativeWindowControls && !nativeWindowControls)}>
          {nativeWindowControls}
          {layout === 'compact' && <button type="button" className="dnt-icon" ref={navToggleRef}
            aria-label={copy.navigation} aria-expanded={navOpen} aria-controls={navigationId}
            onClick={() => setNavOpen(open => !open)}><PanelLeft size={16} /></button>}
          <strong>{copy.title}</strong>
        </div>
        <nav className="dnt-views" aria-label={copy.views}>
          {viewOptions.map(({ mode: next, label, Icon }) => <button type="button" key={next} aria-pressed={mode === next}
            title={label} onClick={() => switchMode(next)}><Icon size={16} /><span>{label}</span></button>)}
        </nav>
        <div className="dnt-window-actions">
          {syncControl ?? <span className="dnt-local"><Monitor size={16} /><span>{copy.local}</span></span>}
          {pin && <button type="button" className="dnt-icon" aria-label={copy.pin} title={copy.pin} aria-pressed={pin.pinned}
            disabled={tasksBusy} onClick={() => { void runTask(() => pin.onChange(!pin.pinned)) }}><Pin size={16} /></button>}
          {onCollapseToQuickNote && <button type="button" className="dnt-button"
            disabled={tasksBusy || organizationPending} onClick={() => { if (!orgBusy.current) void runTask(onCollapseToQuickNote) }}>{copy.collapse}</button>}
        </div>
      </header>
      <div className="dnt-body">
        <DesktopNavigation copy={copy} snapshot={organization} tasks={tasks} today={today} scope={scope} tags={activeTags}
          id={navigationId} inert={detailOpen} hidden={layout === 'compact' && !navOpen} disabled={organizationBusy}
          onScope={chooseScope} onTag={id => toggleTag(id, true)}
          onManage={(section, create) => setDialog({ type: 'manage', section, create })} />
        <div className={`dnt-main${mode === 'calendar' ? ' dnt-calendar-host' : ''}`} inert={detailOpen}>
          {!detailOpen && <><DesktopError error={error} />{moveNotice}</>}
          {mode === 'calendar' ? <div className="dnt-native-view daily-notes">{renderCalendar(selectTask)}</div> : <main>
            <div className="dnt-list-header">
              <div className="dnt-list-title">
                {group && <div className="dnt-crumb"><Folder size={14} />{group.name} / {copy.list}</div>}
                <h1>{title}</h1>
                {!loading && <p>{copy.count(visibleTasks.length - completedCount, completedCount)}</p>}
              </div>
              <div className="dnt-list-actions">
                <button type="button" className="dnt-button" aria-haspopup="dialog" onClick={() => setDialog({ type: 'filter' })}>
                  <SlidersHorizontal size={16} />{copy.filter}
                </button>
                {mode === 'list' && <button type="button" className="dnt-button" aria-pressed={order === 'desc'}
                  title={order === 'asc' ? copy.oldestFirst : copy.newestFirst} onClick={() => setDateOrder(order === 'asc' ? 'desc' : 'asc')}>
                  {copy.byDate}<SortIcon size={14} />
                </button>}
              </div>
            </div>
            <ActiveTagFilters copy={copy} snapshot={organization} ids={activeTags} onTag={toggleTag} clear={() => setTagIds([])} />
            {mode === 'list' && scope.kind !== 'completed' && <form className="dnt-add" onSubmit={addTask}>
              <Plus size={18} /><input aria-label={addLabel} placeholder={addLabel} value={draft}
                onChange={event => setDraft(event.currentTarget.value)} disabled={tasksBusy || Boolean(selectedList && organizationBusy)} />
              <button type="submit" className="dnt-button" aria-label={copy.add} disabled={!draft.trim() || tasksBusy || Boolean(selectedList && organizationBusy)}>{copy.add}</button>
            </form>}
            {loading ? <p className="dnt-muted" role="status">{copy.loading}</p>
              : !visibleTasks.length && (mode === 'list' || activeTags.length > 0)
                ? <EmptyTasks copy={copy} filtered={activeTags.length > 0} onClear={() => setTagIds([])} />
              : mode === 'list' ? <DateTaskSections {...rows} locale={locale} today={today} completedOnly={scope.kind === 'completed'} order={order} completedOrder={dateOrder ?? 'desc'} />
              : renderQuadrants ? <div className="dnt-native-view daily-notes">{renderQuadrants({ tasks: visibleTasks,
              selectedTaskId: rows.selectedTaskId, onSelectTask: selectTask, onToggleTask: toggleTask, onChangeQuadrant: changeQuadrant })}</div>
              : <DesktopTaskQuadrants {...rows} locale={locale} onChangeQuadrant={changeQuadrant} />}
          </main>}
        </div>
        {detailOpen && <div className="dnt-drawer-backdrop" aria-hidden="true" onClick={() => {
          if (!openPicker) closeDetail()
          else if (!orgBusy.current) dismissPicker(openPicker, true)
        }} />}
        {(layout === 'wide' || detailOpen) && <aside className="dnt-inspector" role={detailOpen ? 'dialog' : undefined}
          aria-labelledby={detailId} aria-modal={detailOpen || undefined}
          onKeyDown={event => {
            if (detailOpen) trapDesktopTab(event)
            if (event.key === 'Escape' && !event.defaultPrevented) {
              event.stopPropagation()
              if (!openPicker) closeDetail()
              else if (!orgBusy.current) dismissPicker(openPicker, true)
            }
          }}>
          <div className="dnt-inspector-header"><h2 id={detailId}>{copy.details}</h2>
            {selected && <button ref={closeRef} type="button" className="dnt-icon" aria-label={copy.close} onClick={closeDetail}><X size={16} /></button>}</div>
          {detailOpen && <div className="dnt-inspector-notices"><DesktopError error={error} />{moveNotice}</div>}
          {selected && selectedOrganization ? <>
            <dl className="dnt-detail-fields" key={`fields:${selected.id}`}>
              <dt>{copy.list}</dt><dd><button type="button" ref={moveAnchor} className="dnt-field" aria-label={copy.moveTask} aria-haspopup="dialog"
                aria-expanded={openPicker?.kind === 'move'} aria-controls={openPicker?.kind === 'move' ? moveId : undefined}
                aria-disabled={organizationBusy || undefined} onClick={event => togglePicker('move', event.currentTarget)}>
                <Folder size={16} /><span>{desktopListPath(organization, selectedOrganization.listId, copy.inbox)}</span><ChevronDown size={14} />
              </button>
              {openPicker?.kind === 'move' && pickerProps && <MoveTaskPopover {...pickerProps} id={moveId} anchor={moveAnchor}
                from={selectedOrganization.listId} move={to => moveTask(selected, selectedOrganization.listId, to)} />}</dd>
              <dt>{copy.tags}</dt><dd><button type="button" ref={tagsAnchor} className="dnt-field" aria-label={copy.editTags} aria-haspopup="dialog"
                aria-expanded={openPicker?.kind === 'tags'} aria-controls={openPicker?.kind === 'tags' ? tagsId : undefined}
                aria-disabled={organizationBusy || undefined} onClick={event => togglePicker('tags', event.currentTarget)}>
                <Tag size={16} /><span className="dnt-chips">{selectedOrganization.tagIds.length ? organization.tags.filter(tag => selectedOrganization.tagIds.includes(tag.id))
                  .map(tag => <span className="dnt-chip" key={tag.id}>{tag.name}</span>) : copy.noTags}</span><ChevronDown size={14} />
              </button>
              {openPicker?.kind === 'tags' && pickerProps && <TaskTagsPopover {...pickerProps} id={tagsId} anchor={tagsAnchor}
                current={selectedOrganization.tagIds} saveTags={ids => classifyTask(selected, taskId => onOrganizationChange({ type: 'set-task-tags', taskId, tagIds: ids }))}
                createTag={onCreateAndSelectTaskTag && (name => classifyTask(selected, taskId => onCreateAndSelectTaskTag({ taskId, name })))} />}</dd>
            </dl>
            <div className="dnt-native-detail daily-notes" key={selected.id}>{renderTaskDetail(selected, closeDetail)}</div>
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
