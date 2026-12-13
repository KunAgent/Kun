import { BookOpen, ChevronLeft, ChevronRight, History, FileText } from 'lucide-react'
import type { ReactNode } from 'react'
import type { DailyNotesCopy } from './copy'
import { OverviewHeader, OverviewProgress, OverviewRollover, type RolloverBanner } from './overview-header'
import { QuadrantView } from './quadrant-view'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import type { NoteTask, Quadrant } from './tasks'
import { QuickTaskInput, type QuickAdd } from './quick-task-input'

type Props = {
  mode: 'page' | 'quadrants'
  heading: ReactNode
  compactList?: boolean
  isToday?: boolean
  hasEarlier?: boolean
  selectedDay?: string
  onQuickAdd?: QuickAdd
  ready?: boolean
  onRetrySync?: () => Promise<void>
  copy: DailyNotesCopy
  tasks: readonly NoteTask[]
  done: number
  total: number
  disabled: boolean
  rollover?: RolloverBanner | null
  onPlan?: (draftOnly: boolean) => void
  onOpenOriginal: () => void
  onOpenTask: OpenTask
  onToggleTask: (task: NoteTask, done: boolean) => void
  onMoveTask: (task: NoteTask, quadrant: Quadrant | null) => void
  onAddTask: (title: string, quadrant: Quadrant | null) => void
  children?: ReactNode
}

export function NoteOverview({
  mode, heading, compactList, isToday, hasEarlier, ready = true, onRetrySync, copy, tasks, done, total, disabled, rollover, onPlan,
  onOpenOriginal, onOpenTask, onToggleTask, onMoveTask, onAddTask, children, selectedDay, onQuickAdd
}: Props) {
  const renderRows = (items: readonly NoteTask[]) => items.map(task => (
    <TaskTitleRow key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
      onOpen={onOpenTask} onToggle={checked => onToggleTask(task, checked)} />
  ))
  if (mode === 'page' && compactList) return (
    <>
      <section aria-labelledby="note-list-label">
            <header className="note-list-head">
              <h1 id="note-list-label">{isToday ? copy.todayTaskList : copy.taskList}</h1>
              <button type="button" className="note-quiet-button note-open-original" disabled={disabled} onClick={onOpenOriginal}
                aria-label={copy.compactNoteSourceAria} title={copy.compactNoteSourceAria}>
                <BookOpen size={14} aria-hidden />
                <span className="note-source-label">{copy.compactNoteSource}</span>
                <span className="note-source-short">{copy.compactNoteSourceShort}</span>
              </button>
            </header>
            {onRetrySync && <aside className="note-compact-sync" aria-label={copy.localEditingAvailable}>
              <span role="status">{copy.localEditingAvailable}</span>
              <button className="note-quiet-button" type="button" onClick={() => void onRetrySync()}>{copy.retry}</button>
            </aside>}
            {selectedDay && onQuickAdd ? <QuickTaskInput key={selectedDay} day={selectedDay} copy={copy} disabled={disabled} add={onQuickAdd} />
              : <TaskAdder copy={copy} disabled={disabled} onAdd={title => onAddTask(title, null)} />}
            {total > 0 && <>
              <div className="note-quick-group"><strong>{copy.todoIncomplete}</strong><span>{total - done}</span>
                <OverviewProgress {...{ copy, done, total, disabled, onPlan }} /></div>
              <div className="note-current-rows">{renderRows(tasks.filter(task => !task.done))}</div>
              {done > 0 && <details className="note-quick-fold" open>
                <summary><ChevronRight size={14} aria-hidden />{copy.todoCompleted} <span>{done}</span></summary>
                <div className="note-current-rows">{renderRows(tasks.filter(task => task.done))}</div>
              </details>}
            </>}
            {ready && total === 0 && <div className="note-compact-empty note-quick-empty">
              <svg viewBox="0 0 180 132" width="170" height="126" aria-hidden>
                <ellipse cx="89" cy="119" rx="64" ry="6" fill="var(--accent-soft)" />
                <path d="M29 90C4 48 57 12 85 26s54-13 70 21-16 67-46 67-61 9-80-24" fill="var(--accent-soft)" />
                <g transform="rotate(-9 80 77)">
                  <rect x="50" y="30" width="70" height="87" rx="10" fill="#9ab5fc" />
                  <rect x="56" y="36" width="58" height="75" rx="5" fill="var(--paper)" />
                  <rect x="68" y="26" width="33" height="14" rx="4" fill="#6f92ef" />
                  <path d="m66 54 4 4 6-9m-10 23 4 4 6-9m-9 22h8m8-34h20m-20 18h16m-16 18h12" fill="none" stroke="#7b9aef" strokeWidth="3" strokeLinecap="round" />
                </g>
                <path d="m108 49 46-25-11 40-14-12-9 10 1-14z" fill="#739aff" />
                <path d="m121 48 33-24-25 28-9 10z" fill="#4269df" />
                <path d="M34 37v12m-6-6h12m105 60v10m-5-5h10" stroke="#eaaa4e" strokeWidth="3" strokeLinecap="round" />
              </svg>
              <strong>{isToday ? copy.compactEmptyToday : copy.noTasks}</strong><p>{copy.compactEmptyHint}</p>
              <button type="button" className="note-quiet-button" onClick={onOpenOriginal} disabled={disabled}>
                <BookOpen size={15} aria-hidden />{/[\u3400-\u9fff]/.test(copy.today) ? '先写一篇笔记' : 'Write a note instead'}
              </button>
            </div>}
            <OverviewRollover compact {...{ rollover, disabled }} />
      </section>
      {hasEarlier && children && <details className="note-quick-fold note-quick-history">
        <summary><History size={14} aria-hidden />{/[\u3400-\u9fff]/.test(copy.today) ? '查看之前的待办' : 'View earlier tasks'}<ChevronRight size={14} aria-hidden /></summary>
        {children}
      </details>}
    </>
  )
  return (
    <>
      <OverviewHeader heading={heading} copy={copy} done={done} total={total} disabled={disabled}
        rollover={rollover} onPlan={onPlan} />
      {mode === 'quadrants' ? (
        <QuadrantView tasks={tasks} copy={copy} disabled={disabled} onOpenTask={onOpenTask}
          onToggleTask={onToggleTask} onMoveTask={onMoveTask} onAddTask={onAddTask} />
      ) : (
        <>
          <section aria-labelledby="note-list-label">
            <header className="note-list-head">
              <h2 id="note-list-label">{copy.taskList}</h2>
              <button type="button" className="note-quiet-button note-open-original" disabled={disabled} onClick={onOpenOriginal}>
                <FileText size={14} aria-hidden />{copy.dayOriginal}
              </button>
            </header>
            {tasks.length > 0 ? renderRows(tasks) : <p className="note-list-empty">{copy.noTasks}</p>}
            <TaskAdder copy={copy} disabled={disabled} onAdd={title => onAddTask(title, null)} />
          </section>
          {children}
        </>
      )}
    </>
  )
}

export function NoteBackButton({ label, onBack, disabled }: { label: string; onBack: () => void; disabled: boolean }) {
  return (
    <button type="button" className="note-crumb-back" onClick={onBack} disabled={disabled}>
      <ChevronLeft size={16} aria-hidden />{label}
    </button>
  )
}
