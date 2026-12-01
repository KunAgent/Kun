import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { lunarInfo, monthCells, monthLabel, monthOf, noteDate, shiftMonth, weekdayLabels } from './calendar'
import type { DailyNotesCopy } from './copy'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import type { DaySummary, NoteTask } from './tasks'

type Props = {
  locale: string
  copy: DailyNotesCopy
  month: string
  selected: string
  today: string
  dayTitle: string
  noteDays: ReadonlySet<string>
  summaries: Readonly<Record<string, DaySummary>>
  tasks: readonly NoteTask[]
  disabled: boolean
  hidden: boolean
  onChangeMonth: (month: string) => void
  onPickDay: (day: string) => void
  onOpenPage: (day: string) => void
  onOpenTask: OpenTask
  onToggleTask: (task: NoteTask, done: boolean) => void
  onAddTask: (title: string) => void
}

function dayBars(summary: DaySummary | undefined, existsOnDisk: boolean): boolean[] {
  if (summary && summary.total > 0) {
    const count = Math.min(3, summary.total)
    const filled = summary.done === 0 ? 0
      : summary.done === summary.total ? count
      : Math.min(count - 1, Math.max(1, Math.round((summary.done / summary.total) * count)))
    return Array.from({ length: count }, (_, index) => index < filled)
  }
  if (summary ? summary.hasContent : existsOnDisk) return [false]
  return []
}

export function CalendarView({
  locale, copy, month, selected, today, dayTitle, noteDays, summaries, tasks, disabled, hidden,
  onChangeMonth, onPickDay, onOpenPage, onOpenTask, onToggleTask, onAddTask
}: Props) {
  return (
    <main className="note-calendar" hidden={hidden} inert={disabled} aria-busy={disabled}>
      <div className="note-month-head">
        <h2>{monthLabel(locale, month)}</h2>
        <button type="button" className="note-icon-button" disabled={disabled}
          aria-label={copy.previousMonth} title={copy.previousMonth}
          onClick={() => onChangeMonth(shiftMonth(month, -1))}><ChevronLeft size={16} /></button>
        <button type="button" className="note-month-today" disabled={disabled}
          onClick={() => { onChangeMonth(monthOf(today)); onPickDay(today) }}>{copy.today}</button>
        <button type="button" className="note-icon-button" disabled={disabled}
          aria-label={copy.nextMonth} title={copy.nextMonth}
          onClick={() => onChangeMonth(shiftMonth(month, 1))}><ChevronRight size={16} /></button>
      </div>

      <div className="note-month-grid">
        {weekdayLabels(locale).map((label, index) => (
          <span key={index} className="note-weekday-label" aria-hidden>{label}</span>
        ))}
        {monthCells(month).map(({ day, inMonth }) => {
          const lunar = lunarInfo(locale, day)
          const bars = dayBars(summaries[day], noteDays.has(day))
          return (
            <button key={day} type="button" data-calendar-day={day}
              className={'note-month-cell' + (inMonth ? '' : ' is-outside') + (day === today ? ' is-today' : '') + (day === selected ? ' is-selected' : '')}
              aria-label={noteDate(day).toLocaleDateString(locale, { dateStyle: 'full' })}
              aria-current={day === today ? 'date' : undefined}
              aria-pressed={day === selected}
              onClick={() => onPickDay(day)}
              onDoubleClick={() => onOpenPage(day)}>
              <span className="note-month-num">{Number(day.slice(8))}</span>
              {lunar && <small className={lunar.isMonthStart ? 'is-lunar-month' : undefined}>{lunar.text}</small>}
              {bars.length > 0 && (
                <span className="note-day-bars" aria-hidden>
                  {bars.map((done, index) => <i key={index} className={done ? 'is-done' : undefined} />)}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <section className="note-day-pane" aria-label={dayTitle} tabIndex={-1}>
        <header className="note-day-pane-head">
          <strong>{dayTitle}</strong>
          {selected === today && <span className="note-chip">{copy.today}</span>}
          <button type="button" className="note-open-page" disabled={disabled} onClick={() => onOpenPage(selected)}>
            <span>{copy.openPage}</span><ArrowRight size={13} aria-hidden />
          </button>
        </header>
        {tasks.length > 0 ? tasks.map(task => (
          <TaskTitleRow key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
            onOpen={onOpenTask} onToggle={done => onToggleTask(task, done)} />
        )) : <p className="note-list-empty">{copy.noTasks}</p>}
        <TaskAdder copy={copy} disabled={disabled} onAdd={onAddTask} />
      </section>
    </main>
  )
}
