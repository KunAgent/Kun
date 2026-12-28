import { useId, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronRight, CornerDownLeft, Paperclip, Plus } from 'lucide-react'
import type { DailyNotesCopy } from './copy'
import { QUADRANTS, QUADRANT_NUMERALS, type NoteTask } from './tasks'

export type OpenTask = (task: NoteTask, trigger: HTMLButtonElement) => void

export function QuadrantMark({ value }: { value: number }) {
  return <>{QUADRANTS.map(q => <i key={q} aria-hidden className={'agenda-dot' + (q === value ? ' active' : '')} />)}</>
}

type RowProps = {
  agenda?: boolean
  task: NoteTask
  copy: DailyNotesCopy
  disabled: boolean
  dateLabel?: string
  progress?: string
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

export function TaskTitleRow({ agenda, dateLabel, progress, task, copy, disabled, toggleDisabled, showQuadrant, onOpen, onToggle, drag }: RowProps) {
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
        {dateLabel && <span className="agenda-meta">{dateLabel}</span>}
        {progress && <span className="agenda-progress">{progress}</span>}
        {task.attachmentIds && task.attachmentIds.length > 0 && (
          <span className="note-task-att-badge" aria-hidden>
            <Paperclip size={12} />
            {task.attachmentIds.length > 1 ? task.attachmentIds.length : null}
          </span>
        )}
        {showQuadrant && task.quadrant && (
          <span className={`note-quadrant note-q${task.quadrant}`} title={copy[`q${task.quadrant}`]}>
            {agenda ? <QuadrantMark value={task.quadrant} /> : QUADRANT_NUMERALS[task.quadrant]}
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
  renderCompact?: (trigger: ReactNode, composer: ReactNode) => ReactNode
}

export function TaskAdder({ copy, disabled, onAdd, group, renderCompact }: AddProps) {
  const [adding, setAdding] = useState(false)
  const inputValue = useRef('')
  const buttonRef = useRef<HTMLButtonElement>(null)
  const hintId = useId()

  const finish = (commit: boolean): void => {
    const title = inputValue.current.trim()
    inputValue.current = ''
    if (commit && title) onAdd(title)
    setAdding(false)
  }

  const input = adding && (
    <input type="text" className="note-inline-input" autoFocus disabled={disabled}
      aria-label={group ? `${group}: ${copy.addTask}` : copy.addTask} placeholder={copy.newTaskPlaceholder}
      aria-describedby={renderCompact ? hintId : undefined}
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
  )
  const trigger = !adding && (
    <button type="button" className="note-task-add" ref={buttonRef} disabled={disabled}
      aria-label={group ? `${group}: ${copy.addInQuadrant}` : undefined} onClick={() => setAdding(true)}>
      <Plus size={16} aria-hidden />{group ? copy.addInQuadrant : copy.addTask}
    </button>
  )
  if (!renderCompact) return input || trigger
  return renderCompact(trigger, input && (
    <div className="note-compact-composer">
      <label className="note-compact-field">
        <Plus size={16} aria-hidden />
        {input}
        <kbd aria-hidden><CornerDownLeft size={14} /></kbd>
      </label>
      <p className="note-compact-key-hint" id={hintId}>
        <span>{copy.compactEnterHint}</span><span aria-hidden>·</span><span><kbd>Esc</kbd> {copy.cancel}</span>
      </p>
    </div>
  ))
}
