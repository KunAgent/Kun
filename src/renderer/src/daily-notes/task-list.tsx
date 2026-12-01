import { useRef, useState, type DragEvent } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import type { DailyNotesCopy } from './copy'
import { QUADRANT_NUMERALS, type NoteTask } from './tasks'

export type OpenTask = (task: NoteTask, trigger: HTMLButtonElement) => void

type RowProps = {
  task: NoteTask
  copy: DailyNotesCopy
  disabled: boolean
  toggleDisabled?: boolean
  showQuadrant?: boolean
  onOpen: OpenTask
  onToggle: (done: boolean) => void
  drag?: {
    active: boolean
    onStart: (event: DragEvent<HTMLButtonElement>) => void
    onEnd: () => void
  }
}

export function TaskTitleRow({ task, copy, disabled, toggleDisabled, showQuadrant, onOpen, onToggle, drag }: RowProps) {
  const title = task.text || copy.task
  return (
    <div className={'note-task-row' + (drag?.active ? ' is-dragging' : '')}
      data-task-line={task.line}>
      <label className="note-task-check-target">
        <input type="checkbox" className="note-checkbox" checked={task.done} disabled={disabled || toggleDisabled}
          aria-label={title} onChange={event => onToggle(event.target.checked)} />
      </label>
      <button type="button" className="note-task-open" disabled={disabled} title={title}
        draggable={drag && !disabled} onDragStart={drag?.onStart} onDragEnd={drag?.onEnd}
        aria-label={`${title}: ${copy.taskDetails}`} onClick={event => onOpen(task, event.currentTarget)}>
        <span className={'note-task-title' + (task.done ? ' is-completed' : '')}>{title}</span>
        {showQuadrant && task.quadrant && (
          <span className={`note-quadrant note-q${task.quadrant}`} title={copy[`q${task.quadrant}`]}>
            {QUADRANT_NUMERALS[task.quadrant]}
          </span>
        )}
        <ChevronRight size={16} className="note-task-chevron" aria-hidden />
      </button>
    </div>
  )
}

type AddProps = {
  copy: DailyNotesCopy
  disabled: boolean
  onAdd: (title: string) => void
  group?: string
}

export function TaskAdder({ copy, disabled, onAdd, group }: AddProps) {
  const [adding, setAdding] = useState(false)
  const inputValue = useRef('')
  const buttonRef = useRef<HTMLButtonElement>(null)

  const finish = (commit: boolean): void => {
    const title = inputValue.current.trim()
    inputValue.current = ''
    if (commit && title) onAdd(title)
    setAdding(false)
  }

  return adding ? (
    <input type="text" className="note-inline-input" autoFocus disabled={disabled}
      aria-label={group ? `${group}: ${copy.addTask}` : copy.addTask} placeholder={copy.newTaskPlaceholder}
      onChange={event => { inputValue.current = event.target.value }}
      onBlur={() => finish(true)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter' && inputValue.current.trim()) {
          event.preventDefault()
          if (!disabled) onAdd(inputValue.current.trim())
          inputValue.current = event.currentTarget.value = ''
        } else if (event.key === 'Escape') {
          event.preventDefault()
          finish(false)
          requestAnimationFrame(() => buttonRef.current?.focus())
        }
      }} />
  ) : (
    <button type="button" className="note-task-add" ref={buttonRef} disabled={disabled}
      aria-label={group ? `${group}: ${copy.addInQuadrant}` : undefined} onClick={() => setAdding(true)}>
      <Plus size={16} aria-hidden />{group ? copy.addInQuadrant : copy.addTask}
    </button>
  )
}
