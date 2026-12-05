import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import type { EditorView } from '@codemirror/view'
import type { DailyNoteLinkSummary, DailyNotesApi } from '@shared/daily-notes'
import { MAX_DAILY_NOTE_TASK_ATTACHMENTS } from '@shared/daily-notes-attachments'
import { readDailyNoteAttachmentId } from '../../../../kun/src/contracts/daily-notes-attachments'
import {
  appendTaskAttachments,
  findEnclosingTaskAtCursor,
  insertAttachmentsAtCursor,
  removeTaskAttachment
} from './attachment-editor'
import { NoteAttachments, useNoteAttachmentInput, type NoteAttachmentSession } from './attachments'
import type { DailyNotesCopy } from './copy'
import { insertDailyTask, NoteEditor } from './editor'
import { TaskLinkControls } from './link-pill'
import { NoteBackButton } from './note-overview'
import { TaskTitleRow } from './task-list'
import {
  extractDailyNoteTaskSubtree, linkChange, quadrantChange, QUADRANT_NUMERALS, QUADRANTS,
  replaceDailyNoteTaskSubtreeChange, setDailyNoteTaskTitleChange, toggleChange,
  type NoteTask, type Quadrant, type TaskEdit
} from './tasks'

type Props = {
  day: string
  dayTitle: string
  backLabel: string
  markdown: string
  task: NoteTask
  tasks: readonly NoteTask[]
  copy: DailyNotesCopy
  summaries: Readonly<Record<string, DailyNoteLinkSummary>>
  canSend: boolean
  canStartSession: boolean
  disabled: boolean
  api: DailyNotesApi
  attachmentSession?: NoteAttachmentSession
  onEditTask: TaskEdit
  onOpenTask: (task: NoteTask) => void
  onBack: () => void
  onSendTask: (task: NoteTask, draftOnly: boolean) => void
  onStartSession: (task: NoteTask) => void
  onOpenLink: (url: string) => void
}

export function ownDescription(markdown: string, task: NoteTask, children: readonly NoteTask[]): string {
  const lines = extractDailyNoteTaskSubtree(markdown, task).split('\n')
  const parts: string[] = []
  let from = 0
  for (const child of children) {
    const offset = child.line - task.line - 1
    parts.push(...lines.slice(from, offset))
    from = offset + 1 + (child.subRange ? extractDailyNoteTaskSubtree(markdown, child).split('\n').length : 0)
  }
  return parts
    .concat(lines.slice(from))
    .filter(line => readDailyNoteAttachmentId(line) === null)
    .map(line => line.replace(/^<!--kun:note-->/, ''))
    .join('\n')
    .trim()
}

export function FocusTaskView({
  day, dayTitle, backLabel, markdown, task, tasks, copy, summaries, canSend, canStartSession, disabled, api,
  attachmentSession, onEditTask, onOpenTask, onBack, onSendTask, onStartSession, onOpenLink
}: Props) {
  const [editing, setEditing] = useState(false)
  const subEditor = useRef<EditorView | null>(null)
  const scroll = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const titleInput = useRef<HTMLTextAreaElement>(null)
  const label = task.text || copy.task
  const subtree = useMemo(() => extractDailyNoteTaskSubtree(markdown, task), [markdown, task])
  const children = useMemo(() => tasks.filter(item => item.parentLine === task.line), [tasks, task.line])
  const tasksByLine = useMemo(() => new Map(tasks.map(item => [item.line, item])), [tasks])
  const description = useMemo(() => ownDescription(markdown, task, children), [markdown, task, children])
  const attachmentIds = useMemo(() => [...new Set(task.attachmentIds ?? [])], [task.attachmentIds])
  const detailAttachmentInput = useNoteAttachmentInput(
    attachmentSession,
    disabled,
    ids => {
      onEditTask(task, (fresh, text) => appendTaskAttachments(fresh, text, ids))
      return true
    },
    count => attachmentIds.length + count <= MAX_DAILY_NOTE_TASK_ATTACHMENTS
  )
  const editorAttachmentInput = useNoteAttachmentInput(
    attachmentSession,
    disabled,
    ids => (subEditor.current ? insertAttachmentsAtCursor(subEditor.current, ids) : false),
    count => {
      const view = subEditor.current
      if (!view) return true
      const enclosing = findEnclosingTaskAtCursor(view.state.doc, view.state.selection.main.head)
      const existing = enclosing ? new Set(enclosing.attachmentIds ?? []).size : attachmentIds.length
      return existing + count <= MAX_DAILY_NOTE_TASK_ATTACHMENTS
    }
  )
  const ancestors: NoteTask[] = []
  for (let ancestor = task.parentLine; ancestor !== null;) {
    const parent = tasksByLine.get(ancestor)
    if (!parent) break
    ancestors.unshift(parent)
    ancestor = parent.parentLine
  }

  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => {
    if (titleInput.current && titleInput.current !== document.activeElement) titleInput.current.value = task.text
  }, [task.text])

  const openNested = (target: NoteTask): void => {
    setEditing(false)
    onOpenTask(target)
    if (scroll.current) scroll.current.scrollTop = 0
  }

  const editSubtree = useCallback((_day: string, nextSubtree: string) => {
    onEditTask(task, (fresh, text) => replaceDailyNoteTaskSubtreeChange(text, fresh, nextSubtree))
  }, [onEditTask, task])
  const childAt = (line: number): NoteTask | undefined => tasksByLine.get(task.line + 1 + line)
  const goUp = (): void => {
    const parent = task.parentLine === null ? undefined : tasksByLine.get(task.parentLine)
    if (parent) openNested(parent)
    else onBack()
  }
  const finishEditing = (): void => {
    titleInput.current?.blur()
    setEditing(false)
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
  }
  const returnToOverview = (): void => { titleInput.current?.blur(); onBack() }
  const handleKey = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.target instanceof HTMLSelectElement) return
    if (event.key === 'Escape' && !event.currentTarget.querySelector('.note-link-more[aria-expanded="true"]')) {
      event.preventDefault()
      if (editing) finishEditing()
      else goUp()
    }
  }

  return (
    <main className="note-task-detail" inert={disabled} aria-busy={disabled} onKeyDown={handleKey}
      {...(!editing ? detailAttachmentInput.events : {})}>
      <div className="note-detail-bar">
        <NoteBackButton label={backLabel} disabled={disabled} onBack={returnToOverview} />
        <span>{dayTitle} · {copy.taskDetails}</span>
      </div>
      <article className="note-detail-scroll" ref={scroll}>
        {ancestors.length > 0 && (
          <nav className="note-breadcrumbs" aria-label={copy.zoomOut}>
            {ancestors.map(ancestor => (
              <span className="note-crumb-step" key={ancestor.line}>
                <button type="button" onClick={() => openNested(ancestor)}>{ancestor.text || copy.task}</button>
                <ChevronRight size={12} aria-hidden />
              </span>
            ))}
          </nav>
        )}
        <div className="note-detail-title-row">
          <label className="note-task-check-target">
            <input type="checkbox" className="note-checkbox" checked={task.done} disabled={disabled}
              aria-label={label} onChange={event => {
                const done = event.target.checked
                onEditTask(task, fresh => toggleChange(fresh, done))
              }} />
          </label>
          {editing ? (
            <textarea className="note-focus-title-input" ref={titleInput} rows={1} defaultValue={task.text} aria-label={copy.task}
              placeholder={copy.task} disabled={disabled} onBlur={event => {
                const value = event.target.value.replace(/[\r\n]+/g, ' ').trim()
                event.target.value = value
                if (value && value !== task.text) onEditTask(task, fresh => setDailyNoteTaskTitleChange(fresh, value))
                else event.target.value = task.text
              }} onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.key !== 'Enter') return
                event.preventDefault()
                subEditor.current?.focus()
              }} />
          ) : <h1 ref={heading} tabIndex={-1}>{label}</h1>}
        </div>
        <div className="note-detail-meta">
          <select className={'note-detail-quadrant' + (task.quadrant ? ` note-q${task.quadrant}` : '')}
            aria-label={copy.changeQuadrant} disabled={disabled} value={task.quadrant ?? ''} onChange={event => {
              const next = event.target.value ? Number(event.target.value) as Quadrant : null
              onEditTask(task, fresh => quadrantChange(fresh, next))
            }}>
            <option value="">{copy.unsorted}</option>
            {QUADRANTS.map(q => <option key={q} value={q}>{QUADRANT_NUMERALS[q]} · {copy[`q${q}`]}</option>)}
          </select>
          <span>{task.done ? copy.todoCompleted : copy.todoIncomplete}</span>
          <button type="button" className="note-quiet-button" disabled={disabled} onClick={() => {
            if (editing) finishEditing()
            else {
              setEditing(true)
              requestAnimationFrame(() => titleInput.current?.focus())
            }
          }}>{editing ? copy.finishTaskEdit : copy.editTask}</button>
        </div>
        <section className="note-detail-section" aria-label={copy.taskDescription}>
          <h2>{copy.taskDescription}</h2>
          {editing ? (
            <>
              <NoteEditor key={`${day}:${task.line}`} day={day} value={subtree} copy={copy} summaries={summaries}
                canSend={canSend} canStartSession={canStartSession} canZoom autoFocus={false} api={api}
                attachmentSession={attachmentSession} attachmentInput={editorAttachmentInput} viewRef={subEditor}
                placeholderText={copy.subnotesPlaceholder} ariaLabel={copy.taskDescription} onEdit={editSubtree}
                onSendLine={(line, draftOnly) => { const child = childAt(line); if (child) onSendTask(child, draftOnly) }}
                onStartSessionLine={line => { const child = childAt(line); if (child) onStartSession(child) }}
                onZoomLine={line => { const child = childAt(line); if (child) openNested(child) }}
                onZoomOut={goUp} onOpenLink={onOpenLink} />
              <div className="note-original-actions">
                <button type="button" className="note-task-add" disabled={disabled}
                  onClick={() => { if (subEditor.current) insertDailyTask(subEditor.current) }}>
                  <Plus size={16} aria-hidden />{copy.addTask}
                </button>
                {editorAttachmentInput.importing && attachmentSession && (
                  <span className="note-attachment-feedback" role="status">{attachmentSession.copy.working}</span>
                )}
                {editorAttachmentInput.error && (
                  <span className="note-attachment-feedback is-error" role="alert">{editorAttachmentInput.error}</span>
                )}
              </div>
            </>
          ) : <p className={'note-detail-description' + (description ? '' : ' is-empty')}>{description || copy.noDescription}</p>}
        </section>
        {!editing && attachmentSession && (
          <section className="note-detail-section" aria-label={attachmentSession.copy.heading}>
            <h2>{attachmentSession.copy.heading}</h2>
            <NoteAttachments session={attachmentSession} ids={attachmentIds} input={detailAttachmentInput}
              disabled={disabled} remove={id => onEditTask(task, (fresh, text) => removeTaskAttachment(fresh, text, id))} />
          </section>
        )}
        {!editing && children.length > 0 && (
          <section className="note-detail-section" aria-label={copy.taskSubtasks}>
            <h2>{copy.taskSubtasks}</h2>
            {children.map(child => (
              <TaskTitleRow key={child.taskId ?? child.line} task={child} copy={copy} disabled={disabled}
                onOpen={openNested} onToggle={done => onEditTask(child, fresh => toggleChange(fresh, done))} />
            ))}
          </section>
        )}
      </article>
      {(task.link || (!task.done && task.text && (canSend || canStartSession))) && (
        <footer className="note-detail-actions">
          <TaskLinkControls task={task} summary={task.link ? summaries[task.link.url] : undefined} copy={copy}
            disabled={disabled} canSend={canSend} canStartSession={canStartSession} showLabels
            onSendToKun={onSendTask} onStartSession={onStartSession} onOpenLink={onOpenLink}
            onMarkDone={(target, done) => onEditTask(target, fresh => toggleChange(fresh, done))}
            onUnlink={target => onEditTask(target, fresh => linkChange(fresh, null))} />
        </footer>
      )}
    </main>
  )
}
