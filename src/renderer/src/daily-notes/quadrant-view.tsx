import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { ChevronDown, Inbox } from 'lucide-react'
import { ListExitRow } from '../components/sidebar/ListExitRow'
import { useListExitMotion } from '../components/sidebar/use-list-exit-motion'
import type { DailyNotesCopy } from './copy'
import { TaskAdder, TaskTitleRow, type OpenTask } from './task-list'
import {
  QUADRANT_NUMERALS, QUADRANTS, type NoteTask, type Quadrant
} from './tasks'
import './calendar-quadrant.css'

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
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<Quadrant | 'unsorted' | null>(null)
  const [incompleteOnly, setIncompleteOnly] = useState(true)
  const taskExits = useListExitMotion<NoteTask>(noteTaskKey)
  const visibleTasks = incompleteOnly ? tasks.filter(task => !task.done) : tasks
  const unsorted = visibleTasks.filter(task => task.quadrant === null)
  // Use the supplied copy as the locale source for both docked and standalone views.
  const zh = copy.unsorted === '未分类'
  const renderedUnsorted = taskExits.merge('quadrant:unsorted', unsorted)

  const endDrag = useCallback((): void => {
    draggingTask.current = null
    setDragging(null)
    setDropTarget(null)
  }, [])

  useEffect(() => {
    if (dragging === null) return
    if (disabled) {
      endDrag()
      return
    }
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') endDrag()
    }
    window.addEventListener('keydown', cancelOnEscape)
    return () => window.removeEventListener('keydown', cancelOnEscape)
  }, [disabled, dragging, endDrag])

  const dropZone = (zone: Quadrant | 'unsorted') => ({
    onDragOver: (event: DragEvent<HTMLElement>): void => {
      const task = draggingTask.current
      if (!task || disabled || task.quadrant === (zone === 'unsorted' ? null : zone)) return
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
          active: dragging === noteTaskKey(task),
          onStart: event => {
            draggingTask.current = task
            setDragging(noteTaskKey(task))
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', task.text)
          },
          onEnd: endDrag
        }} />
    </ListExitRow>
  )

  const dropHint = (title: string) => (
    <div className="note-quadrant-drop-hint" role="status">{zh ? `松开，移到${title}` : `Drop to move to ${title}`}</div>
  )

  return (
    <div className="note-quadrants-view">
      <label className="note-quadrant-filter">
        <select aria-label={zh ? '筛选待办' : 'Filter tasks'} disabled={disabled || dragging !== null}
          value={incompleteOnly ? 'incomplete' : 'all'} onChange={event => {
            taskExits.clear()
            setIncompleteOnly(event.target.value === 'incomplete')
          }}>
          <option value="incomplete">{zh ? '仅未完成' : 'Incomplete only'}</option>
          <option value="all">{zh ? '全部待办' : 'All tasks'}</option>
        </select>
        <ChevronDown size={13} aria-hidden />
      </label>
      <div className="note-quadrants-grid">
        {QUADRANTS.map(quadrant => {
          const title = copy[`q${quadrant}`]
          const items = visibleTasks.filter(task => task.quadrant === quadrant)
          const renderedItems = taskExits.merge(`quadrant:${quadrant}`, items)
          return (
            <section key={quadrant} data-quadrant={quadrant} aria-label={title}
              className={`note-quadrant-card${dropTarget === quadrant ? ' is-drop-target' : ''}`} {...dropZone(quadrant)}>
              <TaskAdder copy={copy} group={title} disabled={disabled} onAdd={value => onAddTask(value, quadrant)}
                renderCompact={(trigger, composer) => (
                  <>
                    <header className="note-quadrant-head">
                      <span className="note-quadrant-number" aria-hidden>{QUADRANT_NUMERALS[quadrant]}</span>
                      <h2>{title}</h2>
                      <span className="note-quadrant-count">{items.length}</span>
                      {items.length > 0 && trigger}
                    </header>
                    {renderedItems.map(({ item, exiting }) => renderItem(item, exiting))}
                    {items.length === 0 && <div className="note-quadrant-empty-add">{trigger}</div>}
                    {composer}
                    {dropTarget === quadrant && dropHint(title)}
                  </>
                )} />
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
          {dropTarget === 'unsorted' && dropHint(copy.unsorted)}
        </section>
      )}
      {dragging !== null && (
        <footer className="note-quadrant-drag-footer">
          <span>{zh ? '只调整象限，日期与清单保持不变' : 'Only the quadrant changes; the date and list stay the same'}</span>
          <span><kbd>Esc</kbd> {copy.cancel}</span>
        </footer>
      )}
    </div>
  )
}
