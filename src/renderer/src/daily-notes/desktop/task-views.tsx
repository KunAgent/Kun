import { useId, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, Folder, Inbox, ListTree, Paperclip, Tag } from 'lucide-react'
import { compareNotePageKeys, isUndatedNoteDay } from '@shared/daily-notes'
import { ListExitRow } from '../../components/sidebar/ListExitRow'
import type { ListExitController, ListExitEntry } from '../../components/sidebar/use-list-exit-motion'
import { noteDate } from '../calendar'
import { QUADRANT_NUMERALS, QUADRANTS } from '../tasks'
import type { DesktopQuadrantsContext } from './contract'
import type { DesktopCopy } from './copy'
import { desktopListColor, desktopListPath, groupDesktopTasksByDay, taskOrganization, type DesktopDateOrder, type DesktopOrganizationSnapshot, type DesktopTask } from './model'

export type RowPickerKind = 'move' | 'tags'
export type ActiveRowPicker = { kind: RowPickerKind; taskId: string }

type TaskRowProps<T extends DesktopTask> = Pick<DesktopQuadrantsContext<T>, 'selectedTaskId' | 'onToggleTask'> & {
  copy: DesktopCopy
  onSelectTask: (taskId: string, trigger?: HTMLButtonElement) => void
  organization: DesktopOrganizationSnapshot
  disabled: boolean
  organizationBusy?: boolean
  activeRowPicker?: ActiveRowPicker | null
  rowPickerIds?: { move: string; tags: string }
  onOpenRowPicker?: (task: T, kind: RowPickerKind, trigger: HTMLButtonElement) => void
  showList?: boolean
  showDate?: string
}

type TaskRowsProps<T extends DesktopTask> = TaskRowProps<T> & {
  tasks: readonly T[]
  taskExits?: ListExitController<T>
}

function TaskRow<T extends DesktopTask>({
  copy, task, exiting = false, organization, selectedTaskId, onSelectTask, onToggleTask, disabled,
  organizationBusy = false, activeRowPicker, rowPickerIds, onOpenRowPicker, extraActions, disclosure, showList, showDate, childSummary
}: TaskRowProps<T> & { task: T; exiting?: boolean; extraActions?: ReactNode; disclosure?: ReactNode; childSummary?: { done: number; total: number } }) {
  const name = task.text || copy.untitled
  const { tagIds, listId } = taskOrganization(organization, task.id)
  const tags = organization.tags.filter(tag => tagIds.includes(tag.id))
  const listColor = desktopListColor(listId)
  const attachmentCount = task.attachmentIds ? new Set(task.attachmentIds).size : 0
  const selected = !exiting && selectedTaskId === task.id
  const rowMoveOpen = !exiting && activeRowPicker?.taskId === task.id && activeRowPicker.kind === 'move'
  const rowTagsOpen = !exiting && activeRowPicker?.taskId === task.id && activeRowPicker.kind === 'tags'
  const hasMeta = Boolean(showList || showDate)
  const actions = extraActions ?? (onOpenRowPicker ? (
      <>
        <button type="button" className="dnt-row-action" aria-label={`${copy.moveTask}: ${name}`} title={copy.moveTask}
          aria-haspopup="dialog" aria-expanded={rowMoveOpen} aria-controls={rowMoveOpen ? rowPickerIds?.move : undefined}
          disabled={exiting} aria-disabled={organizationBusy || undefined}
          onClick={event => onOpenRowPicker(task, 'move', event.currentTarget)}>
          <Folder size={14} aria-hidden="true" />
        </button>
        <button type="button" className="dnt-row-action" aria-label={`${copy.editTags}: ${name}`} title={copy.editTags}
          aria-haspopup="dialog" aria-expanded={rowTagsOpen} aria-controls={rowTagsOpen ? rowPickerIds?.tags : undefined}
          disabled={exiting} aria-disabled={organizationBusy || undefined}
          onClick={event => onOpenRowPicker(task, 'tags', event.currentTarget)}>
          <Tag size={14} aria-hidden="true" />
        </button>
      </>
  ) : null)
  const hasActions = Boolean(actions)
  return (
    <div className={`dnt-row${task.done ? ' is-done' : ''}`} data-selected={selected} data-quadrant={task.quadrant ?? undefined}
      data-has-actions={hasActions ? 'true' : undefined}
      data-has-meta={hasMeta ? 'true' : 'false'}
      data-actions-open={rowMoveOpen || rowTagsOpen ? 'true' : undefined}>
      {disclosure}
      <label className="dnt-check-target">
        <input type="checkbox" checked={task.done} disabled={disabled || exiting}
          aria-label={task.done ? copy.markOpen(name) : copy.markDone(name)}
          onChange={event => { void onToggleTask(task, event.currentTarget.checked) }} />
      </label>
      <button type="button" className="dnt-task-button" data-task-id={task.id} aria-pressed={selected} disabled={exiting}
        onClick={event => onSelectTask(task.id, event.currentTarget)}>
        <strong>{name}</strong>
        {(childSummary || attachmentCount > 0 || tags.length > 0) && <span className="dnt-row-facts">
          {childSummary && <span className="dnt-row-fact" title={copy.subtasks(childSummary.done, childSummary.total)}>
            <ListTree size={14} aria-hidden="true" /><span aria-hidden="true">{childSummary.done} / {childSummary.total}</span>
            <span className="dnt-sr-only">{copy.subtasks(childSummary.done, childSummary.total)}</span>
          </span>}
          {attachmentCount > 0 && <span className="dnt-row-fact" title={copy.attachments(attachmentCount)}>
            <Paperclip size={13} aria-hidden="true" /><span aria-hidden="true">{attachmentCount}</span>
            <span className="dnt-sr-only">{copy.attachments(attachmentCount)}</span>
          </span>}
          {tags.length > 0 && <span className="dnt-chips">{tags.map(tag => <span className="dnt-chip" key={tag.id}>{tag.name}</span>)}</span>}
        </span>}
      </button>
      {(hasMeta || hasActions) && (
        <div className="dnt-row-trailing" data-has-meta={hasMeta ? 'true' : 'false'} data-has-actions={hasActions ? 'true' : 'false'}>
          {hasMeta && (
            <div className="dnt-row-meta">
              {showList && <span className="dnt-row-list">
                {listColor && <span className="dnt-list-dot" data-list-color={listColor} aria-hidden="true" />}
                <span className="dnt-task-meta">{desktopListPath(organization, listId, copy.inbox)}</span>
              </span>}
              {showDate && (
                isUndatedNoteDay(task.day)
                  ? <span className="dnt-task-meta">{copy.undated}</span>
                  : <time className="dnt-task-meta" dateTime={task.day}>{noteDate(task.day).toLocaleDateString(showDate, { month: 'short', day: 'numeric' })}</time>
              )}
            </div>
          )}
          {hasActions && <div className="dnt-row-actions">{actions}</div>}
        </div>
      )}
    </div>
  )
}

function mergeDayGroups<T extends DesktopTask>(
  groups: [string, T[]][],
  prefix: string,
  order: DesktopDateOrder,
  taskExits?: ListExitController<T>
): Array<[string, ListExitEntry<T>[], number]> {
  const byDay = new Map<string, T[]>(groups)
  if (taskExits) {
    for (const scope of taskExits.trackedScopes()) {
      if (scope.startsWith(prefix)) {
        const day = scope.slice(prefix.length)
        if (!byDay.has(day)) byDay.set(day, [])
      }
    }
  }
  return [...byDay]
    .sort(([a], [b]) => compareNotePageKeys(a, b, order))
    .map(([day, items]) => {
      const merged = taskExits
        ? taskExits.merge(`${prefix}${day}`, items)
        : items.map(item => ({ item, exiting: false }))
      return [day, merged, items.length] as [string, ListExitEntry<T>[], number]
    })
    .filter(([, entries]) => entries.length > 0)
}

function OutlineDisclosure({ id, open, className, indented, inert, children }: {
  id: string; open: boolean; className: string; indented?: boolean; inert?: boolean; children: ReactNode
}) {
  const [opened, setOpened] = useState(open)
  if (open && !opened) setOpened(true)
  return <div id={id} className={`dnt-outline-fold ${className}`} data-open={open} data-indented={indented} inert={!open || inert}>
    <div className="dnt-outline-content">{opened && children}</div>
  </div>
}

function TaskSection({ label, count, open, onToggle, today, completed, progress, children }: {
  label: ReactNode; count: number; open: boolean; onToggle: () => void; today?: boolean; completed?: boolean; progress?: string; children: ReactNode
}) {
  const id = useId()
  return <section className="dnt-date-section" data-today={today || undefined} data-completed={completed || undefined}>
    <div className="dnt-section-header">
      <h2><button type="button" className="dnt-section-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <ChevronRight size={15} aria-hidden="true" />
        <span className="dnt-section-label">{label}</span>
        <span className="dnt-section-count">{count}</span>
      </button></h2>
      {progress && <span className="dnt-section-progress">{progress}</span>}
    </div>
    <OutlineDisclosure id={id} className="dnt-section-rows" open={open}>{children}</OutlineDisclosure>
  </section>
}

function taskLocation(day: string, line: number) {
  return `${day}:${line}`
}

type TaskBranchProps<T extends DesktopTask> = {
  entry: ListExitEntry<T>
  rows: TaskRowProps<T>
  childrenByParent: ReadonlyMap<string, T[]>
  expandedTasks: ReadonlySet<string>
  onToggleSubtasks: (id: string) => void
  depth?: number
}

function TaskBranch<T extends DesktopTask>({
  entry: { item: task, exiting, delayMs }, rows, childrenByParent, expandedTasks, onToggleSubtasks, depth = 0
}: TaskBranchProps<T>) {
  const id = useId()
  const children = childrenByParent.get(taskLocation(task.day, task.line))
  const open = expandedTasks.has(task.id)
  const name = task.text || rows.copy.untitled
  const foldLabel = open ? rows.copy.collapseSubtasks(name) : rows.copy.expandSubtasks(name)
  const disclosure = children ? (
    <button type="button" className="dnt-subtask-toggle" aria-label={foldLabel} title={foldLabel}
      aria-expanded={open} aria-controls={id} disabled={exiting} onClick={() => onToggleSubtasks(task.id)}>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  ) : <span className="dnt-subtask-gutter" aria-hidden="true" />

  return <ListExitRow exiting={exiting} delayMs={delayMs}>
    <TaskRow {...rows} task={task} exiting={exiting} disclosure={disclosure}
      showList={depth === 0 && rows.showList} showDate={depth === 0 ? rows.showDate : undefined}
      childSummary={children && { total: children.length, done: children.filter(child => child.done).length }}
      onOpenRowPicker={depth === 0 ? rows.onOpenRowPicker : undefined} />
    {children && <OutlineDisclosure id={id} className="dnt-subtasks" open={open} indented={depth < 5} inert={exiting}>
      {children.map(child => <TaskBranch key={child.id} entry={{ item: child, exiting: false }}
        rows={rows} childrenByParent={childrenByParent} expandedTasks={expandedTasks} onToggleSubtasks={onToggleSubtasks}
        depth={depth + 1} />)}
    </OutlineDisclosure>}
  </ListExitRow>
}

export function DateTaskSections<T extends DesktopTask>(props: TaskRowsProps<T> & {
  locale: string; today: string; todayOnly: boolean; completedOnly: boolean; order: DesktopDateOrder; completedOrder: DesktopDateOrder
  notebookTasks: readonly T[]
  collapsedGroups: ReadonlySet<string>
  expandedTasks: ReadonlySet<string>
  onToggleGroup: (id: string) => void
  onToggleSubtasks: (id: string) => void
}) {
  const { copy, tasks, today, locale, todayOnly, completedOnly, order, completedOrder, taskExits, notebookTasks,
    collapsedGroups, expandedTasks, onToggleGroup, onToggleSubtasks } = props
  const childrenByParent = useMemo(() => {
    const index = new Map<string, T[]>()
    for (const task of notebookTasks) {
      if (task.parentLine === null) continue
      const location = taskLocation(task.day, task.parentLine)
      const siblings = index.get(location)
      if (siblings) siblings.push(task)
      else index.set(location, [task])
    }
    return index
  }, [notebookTasks])
  const pending = completedOnly ? tasks : tasks.filter(task => !task.done)
  const activeGroups = mergeDayGroups(
    groupDesktopTasksByDay(pending, order),
    completedOnly ? 'completed-only:' : 'active:',
    order,
    taskExits
  )
  // Keep today's progress in place after the final pending row finishes exiting.
  if (todayOnly && activeGroups.length === 0) activeGroups.push([today, [], 0])
  const completeLive = completedOnly ? [] : tasks.filter(task => task.done)
  const completeGroups = completedOnly
    ? []
    : mergeDayGroups(groupDesktopTasksByDay(completeLive, completedOrder), 'completed:', completedOrder, taskExits)
  const renderBranches = (entries: readonly ListExitEntry<T>[], showDate?: string) => entries.map(entry => (
    <TaskBranch key={entry.item.id} entry={entry} rows={{ ...props, showDate }} childrenByParent={childrenByParent}
      expandedTasks={expandedTasks} onToggleSubtasks={onToggleSubtasks} />
  ))
  return <div className="dnt-sections">
    {activeGroups.map(([day, entries, liveCount]) => {
      const key = todayOnly ? `pending:${day}` : `${completedOnly ? 'completed:' : 'day:'}${day}`
      const isToday = day === today
      const isUndated = isUndatedNoteDay(day)
      const date = isUndated
        ? <strong>{copy.undated}</strong>
        : <time dateTime={day}>{noteDate(day).toLocaleDateString(locale, {
            month: 'short', day: 'numeric', weekday: 'short', year: day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric'
          })}</time>
      return <TaskSection key={key} label={todayOnly ? copy.pending : isToday ? <><strong>{copy.today}</strong>{date}</> : date}
        count={liveCount} today={isToday && !todayOnly} completed={completedOnly}
        progress={todayOnly ? copy.progress(completeLive.length, tasks.length) : undefined}
        open={!collapsedGroups.has(key)} onToggle={() => onToggleGroup(key)}>
        {renderBranches(entries)}
      </TaskSection>
    })}
    {completeGroups.length > 0 && <TaskSection label={copy.completed} count={completeLive.length} completed
      open={!collapsedGroups.has('completed')} onToggle={() => onToggleGroup('completed')}>
      {completeGroups.map(([day, entries]) => <div key={day}>{renderBranches(entries, todayOnly ? undefined : locale)}</div>)}
    </TaskSection>}
  </div>
}

export function EmptyTasks({ copy, filtered, onClear }: { copy: DesktopCopy; filtered: boolean; onClear: () => void }) {
  return <div className="dnt-empty">
    <Inbox size={28} />
    <strong>{filtered ? copy.noResults : copy.nothing}</strong>
    <p>{filtered ? copy.noResultsHint : copy.emptyHint}</p>
    {filtered && <button type="button" className="dnt-button" onClick={onClear}>{copy.clearTags}</button>}
  </div>
}

export function DesktopTaskQuadrants<T extends DesktopTask>(props: TaskRowsProps<T> & Pick<DesktopQuadrantsContext<T>, 'onChangeQuadrant'> & { locale: string }) {
  const { copy, tasks, disabled, onChangeQuadrant, locale, taskExits } = props
  return <>
    <div className="dnt-quadrants">
      {([...QUADRANTS, null] as const).map(quadrant => {
        const liveRows = tasks.filter(task => task.quadrant === quadrant)
        const scopeKey = `quadrant:${quadrant ?? 'unassigned'}`
        const renderedRows: readonly ListExitEntry<T>[] = taskExits
          ? taskExits.merge(scopeKey, liveRows)
          : liveRows.map(item => ({ item, exiting: false }))
        return <section key={quadrant ?? 'unassigned'} data-quadrant={quadrant ?? 'unassigned'}>
          <h2>{quadrant !== null && <span className="dnt-quadrant-number">{QUADRANT_NUMERALS[quadrant]}</span>}
            {quadrant === null ? copy.unassigned : copy[`q${quadrant}`]} <span>{liveRows.length}</span></h2>
          {renderedRows.map(({ item: task, exiting, delayMs }) => (
            <ListExitRow key={task.id} exiting={exiting} delayMs={delayMs}>
              <div className="dnt-quadrant-row">
                <TaskRow
                  {...props}
                  task={task}
                  showDate={locale}
                  onOpenRowPicker={undefined}
                  extraActions={(
                    <select className="dnt-quadrant-select" aria-label={`${copy.quadrant}: ${task.text || copy.untitled}`} value={quadrant ?? ''}
                      disabled={disabled || exiting} onChange={event => {
                        const value = event.currentTarget.value
                        void onChangeQuadrant(task, value === '' ? null : QUADRANTS.find(q => String(q) === value) ?? null)
                      }}>
                      <option value="">{copy.unassigned}</option>
                      {QUADRANTS.map(value => <option key={value} value={value}>{QUADRANT_NUMERALS[value]} · {copy[`q${value}`]}</option>)}
                    </select>
                  )}
                />
              </div>
            </ListExitRow>
          ))}
        </section>
      })}
    </div>
    <p className="dnt-muted">{copy.quadrantHint}</p>
  </>
}
