import { ChevronLeft, FileText } from 'lucide-react'
import type { ReactNode } from 'react'
import type { DailyNotesCopy } from './copy'
import { OverviewHeader, type RolloverBanner } from './overview-header'
import { QuadrantView } from './quadrant-view'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import type { NoteTask, Quadrant } from './tasks'

type Props = {
  mode: 'page' | 'quadrants'
  heading: ReactNode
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
  mode, heading, copy, tasks, done, total, disabled, rollover, onPlan,
  onOpenOriginal, onOpenTask, onToggleTask, onMoveTask, onAddTask, children
}: Props) {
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
            {tasks.length > 0 ? tasks.map(task => (
              <TaskTitleRow key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
                onOpen={onOpenTask} onToggle={checked => onToggleTask(task, checked)} />
            )) : <p className="note-list-empty">{copy.noTasks}</p>}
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
