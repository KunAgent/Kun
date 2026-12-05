import { BookOpen, ChevronLeft, ClipboardPlus, FileText } from 'lucide-react'
import type { ReactNode } from 'react'
import type { DailyNotesCopy } from './copy'
import { OverviewHeader, OverviewProgress, OverviewRollover, type RolloverBanner } from './overview-header'
import { QuadrantView } from './quadrant-view'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import type { NoteTask, Quadrant } from './tasks'

type Props = {
  mode: 'page' | 'quadrants'
  heading: ReactNode
  compactList?: boolean
  isToday?: boolean
  hasEarlier?: boolean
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
  onOpenOriginal, onOpenTask, onToggleTask, onMoveTask, onAddTask, children
}: Props) {
  const rows = mode === 'page' && tasks.map(task => (
    <TaskTitleRow key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
      onOpen={onOpenTask} onToggle={checked => onToggleTask(task, checked)} />
  ))
  if (mode === 'page' && compactList) return (
    <>
      <TaskAdder copy={copy} disabled={disabled} onAdd={title => onAddTask(title, null)}
        renderCompact={(trigger, composer) => (
          <section aria-labelledby="note-list-label">
            <header className="note-list-head">
              <h1 id="note-list-label">{isToday ? copy.todayTaskList : copy.taskList}</h1>
              <button type="button" className="note-quiet-button note-open-original" disabled={disabled} onClick={onOpenOriginal}
                aria-label={copy.compactNoteSourceAria} title={copy.compactNoteSourceAria}>
                <BookOpen size={14} aria-hidden />
                <span className="note-source-label">{copy.compactNoteSource}</span>
                <span className="note-source-short">{copy.compactNoteSourceShort}</span>
              </button>
              {trigger}
            </header>
            {onRetrySync && <aside className="note-compact-sync" aria-label={copy.localEditingAvailable}>
              <span role="status">{copy.localEditingAvailable}</span>
              <button className="note-quiet-button" type="button" onClick={() => void onRetrySync()}>{copy.retry}</button>
            </aside>}
            {composer}
            <OverviewProgress {...{ copy, done, total, disabled, onPlan }} />
            {tasks.length > 0 ? <div className="note-current-rows">{rows}</div> : ready && !composer && (hasEarlier ? (
              <p className="note-compact-empty-line">{isToday ? copy.compactEmptyToday : copy.noTasks}</p>
            ) : (
              <div className="note-compact-empty">
                <span className="note-compact-empty-icon" aria-hidden><ClipboardPlus size={28} strokeWidth={1.5} /></span>
                <div>
                  <strong>{isToday ? copy.compactEmptyToday : copy.noTasks}</strong>
                  <p>{copy.compactEmptyHint}</p>
                </div>
              </div>
            ))}
            <OverviewRollover compact {...{ rollover, disabled }} />
          </section>
        )} />
      {children}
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
            {tasks.length > 0 ? rows : <p className="note-list-empty">{copy.noTasks}</p>}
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
