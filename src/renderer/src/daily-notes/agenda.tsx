import { useState, type ReactNode, type Ref } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, SlidersHorizontal } from 'lucide-react'
import { isNoteDay, isUndatedNoteDay, UNDATED_NOTE_DAY } from '@shared/daily-notes'
import { monthLabel, monthOf, noteDate, shiftDay, shiftMonth } from './calendar'
import { TaskBar, type CompactToolbarViewMode } from './compact-toolbar/compact-toolbar'
import type { DailyNotesCopy } from './copy'
import type { DesktopTaskBatchState } from './desktop/host/use-task-batch'
import { QuadrantView } from './quadrant-view'
import { QuickTaskInput, type QuickAdd } from './quick-task-input'
import { TaskTitleRow } from './task-list'
import { parseTasks, type DaySummary, type NoteTask, type Quadrant } from './tasks'
import './agenda.css'

export type AgendaStatus = 'pending' | 'done' | 'all'
type Range = 'through' | 'today' | 'past' | 'week' | 'undated' | 'all' | 'date'
export type AgendaTask = NoteTask & { day: string; markdown: string; dateLabel: string; progress?: string }

function inRange(day: string, range: Range, today: string, selected: string) {
  switch (range) {
    case 'through': return isNoteDay(day) && day <= today
    case 'today': return day === today
    case 'past': return isNoteDay(day) && day < today
    case 'week': return isNoteDay(day) && day >= today && day <= shiftDay(today, 6)
    case 'undated': return isUndatedNoteDay(day)
    case 'date': return day === selected
    case 'all': return true
  }
}

type Props = {
  batch: DesktopTaskBatchState; chrome: ReactNode; overview: Ref<HTMLElement>; locale: string; copy: DailyNotesCopy
  today: string; selected: string; text: string; mode: CompactToolbarViewMode; disabled: boolean; hidden: boolean
  initialDay?: string | null; month: string; setMonth: (month: string) => void
  calendar: (status: AgendaStatus, counts: Record<string, DaySummary>, only: (day: string) => void) => ReactNode; add: QuickAdd; notices: ReactNode
  pick: (day: string) => Promise<boolean>; original: (day: string) => void; rollover?: (day: string) => void
  open: (task: NoteTask, trigger: HTMLButtonElement, day: string) => void
  change: (day: string, markdown: string, task: NoteTask, update: { done: boolean } | { quadrant: Quadrant | null }) => void
  plan?: (draft: boolean) => void
}

export function Agenda(p: Props) {
  const { today, selected, locale, copy, disabled, batch, mode, month, setMonth } = p
  const zh = locale.startsWith('zh')
  const [range, setRange] = useState<Range>(() => isUndatedNoteDay(p.initialDay ?? '') ? 'undated' : p.initialDay && p.initialDay > today ? 'date' : 'through')
  const [specific, setSpecific] = useState(p.initialDay || today)
  const [status, setStatus] = useState<AgendaStatus>('pending')
  const calendar = mode === 'calendar'
  const dateLabel = (day: string) => isNoteDay(day) ? noteDate(day).toLocaleDateString(locale,
    day.slice(0, 4) === today.slice(0, 4) ? { month: 'short', day: 'numeric' } : { dateStyle: 'short' }) : zh ? '无日期' : 'No date'
  const ranges = zh ? { through: '今天及以前', today: '仅今天', past: '仅看历史', week: '未来 7 天', undated: '无日期', all: '所有日期', date: '选择日期…' }
    : { through: 'Through today', today: 'Today', past: 'Earlier', week: 'Next 7 days', undated: 'No date', all: 'All dates', date: 'Pick date…' }
  const statuses = zh ? { pending: '未完成', done: '已完成', all: '全部状态' } : { pending: 'Open', done: 'Done', all: 'All' }
  const source = (day: string) => day === selected ? p.text : batch.pages.get(day)?.markdown ?? ''
  const daysInBatch = new Set([...batch.pages.keys(), selected])
  const rowsFor = (day: string) => day === selected ? parseTasks(p.text) : batch.pages.get(day)?.rows ?? []
  const counts: Record<string, DaySummary> = {}
  if (calendar) for (const day of daysInBatch) {
    const roots = rowsFor(day).filter(t => t.parentLine === null)
    counts[day] = { total: roots.length, done: roots.filter(t => t.done).length, hasContent: Boolean(source(day).trim()) }
  }
  const days = calendar ? [] : [...daysInBatch].filter(day => inRange(day, range, today, specific))
    .sort((a, b) => isUndatedNoteDay(a) ? 1 : isUndatedNoteDay(b) ? -1 : range === 'week' ? a.localeCompare(b) : b.localeCompare(a))
  const groups = days.flatMap(day => {
    const rows = rowsFor(day)
    const progress = new Map<number, { total: number; done: number }>()
    for (const row of rows) if (row.parentLine !== null) {
      const count = progress.get(row.parentLine) ?? { total: 0, done: 0 }
      count.total++
      if (row.done) count.done++
      progress.set(row.parentLine, count)
    }
    const label = day === today ? copy.today : dateLabel(day)
    const tasks: AgendaTask[] = rows.filter(t => t.parentLine === null && (status === 'all' || t.done === (status === 'done'))).map(t => {
      const count = progress.get(t.line)
      return { ...t, day, markdown: source(day), dateLabel: label, progress: count && `${count.done}/${count.total}` }
    })
    return tasks.length ? [{ day, tasks, label }] : []
  })
  const tasks = groups.flatMap(g => g.tasks)
  const choose = async (day: string) => {
    if (!isNoteDay(day) || !await p.pick(day)) return
    setSpecific(day)
    setRange('date')
  }
  const stateFilter = <label className="agenda-state"><SlidersHorizontal size={14} />{statuses[status]}<ChevronDown size={13} />
    <select aria-label={zh ? '筛选待办' : 'Filter tasks'} value={status} disabled={disabled} onChange={e => setStatus(e.target.value as AgendaStatus)}>
      {Object.entries(statuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
    </select></label>
  const title = calendar ? <><strong className="agenda-month">{monthLabel(locale, month)}</strong>
    <button type="button" className="ct-icon" disabled={disabled} aria-label={copy.previousMonth} onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={16} /></button>
    <button type="button" className="ct-today" disabled={disabled} onClick={() => { setMonth(monthOf(today)); void p.pick(today) }}>{copy.today}</button>
    <button type="button" className="ct-icon" disabled={disabled} aria-label={copy.nextMonth} onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={16} /></button></> : <>
    <label className="agenda-range">{range === 'date' ? dateLabel(specific) : ranges[range]}<ChevronDown size={16} />
      <select aria-label={zh ? '日期范围' : 'Date range'} value={range} disabled={disabled} onChange={e => {
        const next = e.target.value as Range
        if (next === 'date') { void choose(isNoteDay(selected) ? selected : today); return }
        setRange(next)
      }}>{Object.entries(ranges).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    {range === 'date' && <label className="agenda-date"><CalendarDays size={16} />
      <input type="date" aria-label={copy.chooseDate} value={specific} disabled={disabled} onChange={e => void choose(e.target.value)} />
    </label>}
    {stateFilter}</>
  const addDay = calendar ? selected
    : range === 'date' ? specific
    : range === 'undated' ? UNDATED_NOTE_DAY
    : p.initialDay === selected && range === 'through' ? selected : today
  const add: QuickAdd = async (title, day, quadrant, notes) => {
    const saved = await p.add(title, day, quadrant, notes)
    if (saved) {
      if (day !== selected) batch.reload(day)
      if (status === 'done') setStatus('pending')
      if (calendar && day !== selected) await p.pick(day)
      if (!calendar && !inRange(day, range, today, specific)) {
        setSpecific(day)
        setRange(isUndatedNoteDay(day) ? 'undated' : 'date')
      }
    }
    return saved
  }
  const open = (task: NoteTask, trigger: HTMLButtonElement) => p.open(task, trigger, (task as AgendaTask).day)
  const update = (task: NoteTask, change: Parameters<Props['change']>[3]) => {
    const { day, markdown } = task as AgendaTask
    p.change(day, markdown, task, change)
  }
  const toggle = (task: NoteTask, done: boolean) => update(task, { done })
  const tail = calendar ? stateFilter : <span className="agenda-total">{zh ? `共 ${tasks.length} 项` : `${tasks.length} tasks`}</span>
  return <>
    <TaskBar.Provider value={p.hidden ? null : { title, tail }}>{p.chrome}</TaskBar.Provider>
    {calendar ? p.calendar(status, counts, day => { setSpecific(day); setRange('date') }) : <main className="note-overview agenda" ref={p.overview} tabIndex={-1} hidden={p.hidden} inert={disabled} aria-busy={disabled || !batch.ready}>
      {p.notices}
      {!batch.ready && !tasks.length && <p className="note-list-empty" role="status">{zh ? '正在加载待办…' : 'Loading tasks…'}</p>}
      {mode === 'quadrants' ? <QuadrantView key={`${range}:${status}:${specific}`} agenda tasks={tasks} copy={copy} disabled={disabled}
        onOpenTask={open} onToggleTask={toggle} onMoveTask={(task, quadrant) => update(task, { quadrant })}
        onAddTask={(name, quadrant) => void add(name, addDay, quadrant, '')} /> : <>
        {groups.map(({ day, label, tasks }) => <details key={day} open data-stream-day={day} className="agenda-day">
          <summary><ChevronDown size={14} /><strong>{label}</strong>{isNoteDay(day) && noteDate(day).toLocaleDateString(locale, { weekday: 'short' })}<span>{tasks.length}</span>
            <select value="" aria-label={`${label} · ${zh ? '更多操作' : 'Actions'}`} disabled={disabled} onClick={e => e.stopPropagation()} onChange={e => {
              switch (e.target.value) {
                case 'day': void choose(day); break
                case 'original': p.original(day); break
                case 'roll': p.rollover?.(day); break
                case 'plan': p.plan?.(false); break
              }
            }}><option value="" disabled>•••</option>
              {isNoteDay(day) && <option value="day">{zh ? '只看' : 'Only'} {dateLabel(day)}</option>}
              <option value="original">{copy.dayOriginal}</option>
              {day === selected && p.plan && <option value="plan">{copy.planWithKun}</option>}
              {p.rollover && isNoteDay(day) && day < today && tasks.some(t => !t.done) && <option value="roll">{copy.rolloverAction}</option>}
            </select></summary>
          <div className="note-current-rows">{tasks.map(task => <TaskTitleRow agenda key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
            progress={task.progress} onOpen={open} onToggle={done => toggle(task, done)} />)}</div>
        </details>)}
        {!tasks.length && batch.ready && !batch.failedDays.length && !disabled && <p className="note-list-empty">{copy.noTasks}</p>}
      </>}
    </main>}
    <footer hidden={p.hidden} className="agenda-footer"><QuickTaskInput today={today} day={addDay} copy={copy} disabled={disabled} add={add} /></footer>
  </>
}
