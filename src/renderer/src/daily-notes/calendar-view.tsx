import { useEffect, useRef } from 'react'
import { ArrowRight, BookOpen, ChevronLeft, ChevronRight } from 'lucide-react'
import { isNoteDay } from '@shared/daily-notes'
import { monthLabel, monthOf, noteDate, shiftDay, shiftMonth, weekdayLabels } from './calendar'
import type { DailyNotesCopy } from './copy'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import type { DaySummary, NoteTask } from './tasks'
import './calendar-quadrant.css'

type Props = {
  filter?: import('./agenda').AgendaStatus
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
  onWriteNote?: (day: string) => void
  onOpenTask: OpenTask
  onToggleTask: (task: NoteTask, done: boolean) => void
  onAddTask: (title: string) => void
}

function monthDates(month: string): string[] {
  const first = `${month}-01`
  const last = shiftDay(`${shiftMonth(month, 1)}-01`, -1)
  const start = shiftDay(first, -((noteDate(first).getDay() + 6) % 7))
  const end = shiftDay(last, (7 - noteDate(last).getDay()) % 7)
  const days: string[] = []
  for (let day = start; day <= end; day = shiftDay(day, 1)) days.push(day)
  return days
}

function dayMarker(summary: DaySummary | undefined): 'task' | 'note' | undefined {
  if (summary && summary.total > 0) return 'task'
  // File existence alone says nothing about content, and mixed days cannot be distinguished.
  if (summary?.hasContent) return 'note'
  return undefined
}

const DOUBLE_CLICK_WINDOW_MS = 500

export function CalendarView({
  filter, locale, copy, month, selected, today, dayTitle, summaries, tasks, disabled, hidden,
  onChangeMonth, onPickDay, onOpenPage, onWriteNote, onOpenTask, onToggleTask, onAddTask
}: Props) {
  const pendingPick = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pickDay = useRef(onPickDay)
  pickDay.current = onPickDay
  const cancelPick = () => clearTimeout(pendingPick.current)
  // A single pick can disable or remount the grid while its page loads.
  useEffect(() => () => clearTimeout(pendingPick.current), [month, selected, disabled, hidden])

  const zh = locale.toLowerCase().startsWith('zh')
  const activeDay = isNoteDay(selected) ? selected : today
  const day = noteDate(activeDay)
  const dateLabel = day.toLocaleDateString(locale, activeDay.slice(0, 4) === today.slice(0, 4)
    ? { month: 'long', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' })
  const weekday = day.toLocaleDateString(locale, { weekday: 'short' })
  const relativeDay = activeDay === today ? copy.today : activeDay === shiftDay(today, 1) ? (zh ? '明天' : 'Tomorrow') : undefined
  const count = (summary?: DaySummary) => !summary ? 0 : filter === 'done' ? summary.done : filter === 'pending' ? summary.total - summary.done : summary.total
  const visible = tasks.filter(t => !filter || filter === 'all' || t.done === (filter === 'done'))
  const monthCount = Object.entries(summaries).reduce((n, [key, summary]) => monthOf(key) === month ? n + count(summary) : n, 0)
  const taskMarkerLabel = zh ? '有待办' : 'Has tasks'
  const noteMarkerLabel = zh ? '有笔记' : 'Has notes'
  const addLabel = zh ? `添加到 ${dateLabel}` : `Add to ${dateLabel}`
  const weekdays = weekdayLabels(locale)

  return (
    <main data-agenda={filter} className="note-calendar note-month-view" hidden={hidden} inert={disabled} aria-busy={disabled}>
      {!filter && <div className="note-month-head">
        <h2>{monthLabel(locale, month)}</h2>
        <button type="button" className="note-icon-button" disabled={disabled}
          aria-label={copy.previousMonth} title={copy.previousMonth}
          onClick={() => { cancelPick(); onChangeMonth(shiftMonth(month, -1)) }}><ChevronLeft size={16} /></button>
        <button type="button" className="note-month-today" disabled={disabled}
          onClick={() => { cancelPick(); onChangeMonth(monthOf(today)); onPickDay(today) }}>{copy.today}</button>
        <button type="button" className="note-icon-button" disabled={disabled}
          aria-label={copy.nextMonth} title={copy.nextMonth}
          onClick={() => { cancelPick(); onChangeMonth(shiftMonth(month, 1)) }}><ChevronRight size={16} /></button>
      </div>}

      <div className="note-month-grid">
        {[...weekdays.slice(1), weekdays[0]].map((label, index) => (
          <span key={index} className="note-weekday-label" aria-hidden>{label}</span>
        ))}
        {monthDates(month).map((date, index) => {
          const amount = count(summaries[date])
          const marker = filter && !amount && summaries[date]?.total ? undefined : dayMarker(summaries[date])
          const fullDate = noteDate(date).toLocaleDateString(locale, { dateStyle: 'full' })
          return (
            <button key={date} type="button" data-calendar-day={date} disabled={disabled}
              className={'note-month-cell' + (monthOf(date) === month ? '' : ' is-outside') + (index % 7 >= 5 ? ' is-weekend' : '') + (date === today ? ' is-today' : '') + (date === activeDay ? ' is-selected' : '')}
              aria-label={marker ? `${fullDate} · ${marker === 'task' ? taskMarkerLabel + (filter ? ` ${amount}` : '') : noteMarkerLabel}` : fullDate}
              aria-current={date === today ? 'date' : undefined}
              aria-pressed={date === activeDay}
              onClick={event => {
                cancelPick()
                if (event.detail === 0) pickDay.current(date)
                else if (event.detail === 1) pendingPick.current = setTimeout(() => pickDay.current(date), DOUBLE_CLICK_WINDOW_MS)
              }}
              onDoubleClick={() => { cancelPick(); onOpenPage(date) }}>
              <span className="note-month-num">{Number(date.slice(8))}</span>
              {filter && amount > 0 ? <sup>{amount}</sup> : marker && <span className={`note-month-dot is-${marker}`} aria-hidden />}
            </button>
          )
        })}
      </div>
      <div className="note-month-legend">
        <span><i className="note-month-dot is-task" aria-hidden />{filter === 'pending' ? copy.todoIncomplete : filter === 'done' ? copy.todoCompleted : taskMarkerLabel}</span>
        <span><i className="note-month-dot is-note" aria-hidden />{noteMarkerLabel}</span>
        {filter && <span>{zh ? `本月共 ${monthCount} 项` : `${monthCount} this month`}</span>}
      </div>

      <section className="note-day-pane" aria-label={dayTitle} tabIndex={-1}>
        <header className="note-day-pane-head">
          <h3>{dateLabel}</h3>{filter && <span>{visible.length}</span>}
          <span className="note-month-weekday">{weekday}{relativeDay ? ` · ${relativeDay}` : ''}</span>
          <button type="button" className="note-open-page" disabled={disabled}
            onClick={() => { cancelPick(); (onWriteNote ?? onOpenPage)(selected) }}>
            {onWriteNote ? <BookOpen size={14} aria-hidden /> : <ArrowRight size={14} aria-hidden />}
            <span>{onWriteNote ? (zh ? '写笔记' : 'Write note') : copy.openPage}</span>
          </button>
        </header>
        {visible.length > 0 ? visible.map(task => (
          <TaskTitleRow agenda={Boolean(filter)} key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
            onOpen={onOpenTask} onToggle={done => onToggleTask(task, done)} />
        )) : <p className="note-list-empty">{copy.noTasks}</p>}
        {!filter && <TaskAdder copy={{ ...copy, addTask: addLabel }} disabled={disabled} onAdd={onAddTask} />}
      </section>
    </main>
  )
}
