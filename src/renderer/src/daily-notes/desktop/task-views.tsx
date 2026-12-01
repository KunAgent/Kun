import { ChevronDown, Inbox } from 'lucide-react'
import { noteDate } from '../calendar'
import { QUADRANT_NUMERALS, QUADRANTS } from '../tasks'
import type { DesktopQuadrantsContext } from './contract'
import type { DesktopCopy } from './copy'
import { desktopListPath, groupDesktopTasksByDay, taskOrganization, type DesktopDateOrder, type DesktopOrganizationSnapshot, type DesktopTask } from './model'

type TaskRowsProps<T extends DesktopTask> = Pick<DesktopQuadrantsContext<T>, 'selectedTaskId' | 'onSelectTask' | 'onToggleTask'> & {
  copy: DesktopCopy
  tasks: readonly T[]
  organization: DesktopOrganizationSnapshot
  disabled: boolean
  showList?: boolean
  showDate?: string
}

export function TaskRows<T extends DesktopTask>({
  copy, tasks, organization, selectedTaskId, onSelectTask, onToggleTask, disabled, showList, showDate
}: TaskRowsProps<T>) {
  return tasks.map(task => {
    const name = task.text || copy.untitled
    const { tagIds, listId } = taskOrganization(organization, task.id)
    const tags = organization.tags.filter(tag => tagIds.includes(tag.id))
    return (
      <div className={`dnt-row${task.done ? ' is-done' : ''}`} data-selected={selectedTaskId === task.id} key={task.id}>
        <label className="dnt-check-target">
          <input type="checkbox" checked={task.done} disabled={disabled}
            aria-label={task.done ? copy.markOpen(name) : copy.markDone(name)}
            onChange={event => { void onToggleTask(task, event.currentTarget.checked) }} />
        </label>
        <button type="button" className="dnt-task-button" aria-pressed={selectedTaskId === task.id}
          onClick={() => onSelectTask(task.id)}>
          <strong>{name}</strong>
          {tags.length > 0 && <span className="dnt-chips">{tags.map(tag => <span className="dnt-chip" key={tag.id}>{tag.name}</span>)}</span>}
        </button>
        {showList && <span className="dnt-task-meta">{desktopListPath(organization, listId, copy.inbox)}</span>}
        {showDate && <time className="dnt-task-meta" dateTime={task.day}>{noteDate(task.day).toLocaleDateString(showDate, { month: 'short', day: 'numeric' })}</time>}
      </div>
    )
  })
}

export function DateTaskSections<T extends DesktopTask>(props: TaskRowsProps<T> & {
  locale: string; today: string; completedOnly: boolean; order: DesktopDateOrder; completedOrder: DesktopDateOrder
}) {
  const { copy, tasks, today, locale, completedOnly, order, completedOrder } = props
  const active = groupDesktopTasksByDay(completedOnly ? tasks : tasks.filter(task => !task.done), order)
  const complete = completedOnly ? [] : tasks.filter(task => task.done)
  return <div className="dnt-sections">
    {active.map(([day, items]) => (
      <section key={day}>
        <h2><ChevronDown size={14} />{day === today ? copy.today : <time dateTime={day}>{noteDate(day).toLocaleDateString(locale, { dateStyle: 'full' })}</time>} <span>{items.length}</span></h2>
        <TaskRows {...props} tasks={items} />
      </section>
    ))}
    {complete.length > 0 && <section>
      <h2><ChevronDown size={14} />{copy.completed} <span>{complete.length}</span></h2>
      {groupDesktopTasksByDay(complete, completedOrder).map(([day, items]) => <TaskRows key={day} {...props} tasks={items} showDate={locale} />)}
    </section>}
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
  const { copy, tasks, disabled, onChangeQuadrant, locale } = props
  return <>
    <div className="dnt-quadrants">
      {([...QUADRANTS, null] as const).map(quadrant => {
        const rows = tasks.filter(task => task.quadrant === quadrant)
        return <section key={quadrant ?? 'unassigned'} data-quadrant={quadrant ?? 'unassigned'}>
          <h2>{quadrant !== null && <span className="dnt-quadrant-number">{QUADRANT_NUMERALS[quadrant]}</span>}
            {quadrant === null ? copy.unassigned : copy[`q${quadrant}`]} <span>{rows.length}</span></h2>
          {rows.map(task => (
            <div className="dnt-quadrant-row" key={task.id}>
              <TaskRows {...props} tasks={[task]} showDate={locale} />
              <select aria-label={`${copy.quadrant}: ${task.text || copy.untitled}`} value={quadrant ?? ''}
                disabled={disabled} onChange={event => {
                  const value = event.currentTarget.value
                  void onChangeQuadrant(task, value === '' ? null : QUADRANTS.find(item => String(item) === value) ?? null)
                }}>
                <option value="">{copy.unassigned}</option>
                {QUADRANTS.map(value => <option key={value} value={value}>{QUADRANT_NUMERALS[value]} · {copy[`q${value}`]}</option>)}
              </select>
            </div>
          ))}
        </section>
      })}
    </div>
    <p className="dnt-muted">{copy.quadrantHint}</p>
  </>
}
