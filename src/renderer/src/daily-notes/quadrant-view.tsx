import { useRef, useState, type DragEvent } from 'react'
import { Inbox } from 'lucide-react'
import { ListExitRow } from '../components/sidebar/ListExitRow'
import { useListExitMotion } from '../components/sidebar/use-list-exit-motion'
import type { DailyNotesCopy } from './copy'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import {
  QUADRANT_NUMERALS, QUADRANTS, type NoteTask, type Quadrant
} from './tasks'

type Props = {
  tasks: readonly NoteTask[]
  copy: DailyNotesCopy
  disabled: boolean
  onOpenTask: OpenTask
  onToggleTask: (task: NoteTask, done: boolean) => void
  onMoveTask: (task: NoteTask, quadrant: Quadrant | null) => void
  onAddTask: (title: string, quadrant: Quadrant) => void
}

function noteTaskKey(task: NoteTask): string {
  return task.taskId ?? String(task.line)
}

export function QuadrantView({ tasks, copy, disabled, onOpenTask, onToggleTask, onMoveTask, onAddTask }: Props) {
  const draggingTask = useRef<NoteTask | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const [dropTarget, setDropTarget] = useState<Quadrant | 'unsorted' | null>(null)
  const taskExits = useListExitMotion<NoteTask>(noteTaskKey)
  const unsorted = tasks.filter(task => task.quadrant === null)
  const renderedUnsorted = taskExits.merge('quadrant:unsorted', unsorted)

  const endDrag = (): void => {
    draggingTask.current = null
    setDragging(null)
    setDropTarget(null)
  }

  const dropZone = (zone: Quadrant | 'unsorted') => ({
    onDragOver: (event: DragEvent<HTMLElement>): void => {
      if (!draggingTask.current || disabled) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setDropTarget(zone)
    },
    onDragLeave: (event: DragEvent<HTMLElement>): void => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
        setDropTarget(current => current === zone ? null : current)
      }
    },
    onDrop: (event: DragEvent<HTMLElement>): void => {
      const task = draggingTask.current
      if (!task || disabled) return
      event.preventDefault()
      endDrag()
      const next = zone === 'unsorted' ? null : zone
      if (task.quadrant !== next) {
        taskExits.begin(noteTaskKey(task))
        onMoveTask(task, next)
      }
    }
  })

  const renderItem = (task: NoteTask, exiting = false) => (
    <ListExitRow key={noteTaskKey(task)} exiting={exiting}>
      <TaskTitleRow task={task} copy={copy} disabled={disabled || exiting}
        onOpen={onOpenTask} onToggle={done => onToggleTask(task, done)} drag={exiting ? undefined : {
          active: dragging === task.line,
          onStart: event => {
            draggingTask.current = task
            setDragging(task.line)
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', task.text)
          },
          onEnd: endDrag
        }} />
    </ListExitRow>
  )

  return (
    <>
      <div className="note-quadrants-grid">
        {QUADRANTS.map(quadrant => {
          const title = copy[`q${quadrant}`]
          const items = tasks.filter(task => task.quadrant === quadrant)
          const renderedItems = taskExits.merge(`quadrant:${quadrant}`, items)
          return (
            <section key={quadrant} data-quadrant={quadrant} aria-label={title}
              className={`note-quadrant-card${dropTarget === quadrant ? ' is-drop-target' : ''}`} {...dropZone(quadrant)}>
              <header className="note-quadrant-head">
                <span className={`note-quadrant note-q${quadrant}`} aria-hidden>{QUADRANT_NUMERALS[quadrant]}</span>
                <h2>{title}</h2>
                <span>{items.length}</span>
              </header>
              {renderedItems.length > 0
                ? renderedItems.map(({ item, exiting }) => renderItem(item, exiting))
                : <p className="note-quadrant-empty">{copy.noTasks}</p>}
              <TaskAdder copy={copy} group={title} disabled={disabled} onAdd={title => onAddTask(title, quadrant)} />
            </section>
          )
        })}
      </div>
      {(renderedUnsorted.length > 0 || dragging !== null) && (
        <section data-quadrant="unsorted" aria-label={copy.unsorted}
          className={'note-unsorted-tray' + (dropTarget === 'unsorted' ? ' is-drop-target' : '')} {...dropZone('unsorted')}>
          <header className="note-quadrant-head">
            <Inbox size={16} aria-hidden />
            <h2>{copy.unsorted}</h2>
            <span>{unsorted.length}</span>
          </header>
          {renderedUnsorted.map(({ item, exiting }) => renderItem(item, exiting))}
        </section>
      )}
    </>
  )
}
