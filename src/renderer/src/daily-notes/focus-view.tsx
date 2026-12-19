import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { BookOpen, CalendarDays, ChevronRight, Flag, Pencil, Plus } from 'lucide-react'
import {
  UNDATED_NOTE_DAY,
  isNotePageKey,
  isUndatedNoteDay,
  localNoteDay,
  type DailyNoteLinkSummary,
  type DailyNotesApi
} from '@shared/daily-notes'
import { MAX_DAILY_NOTE_TASK_ATTACHMENTS } from '@shared/daily-notes-attachments'
import { readDailyNoteAttachmentId } from '../../../../kun/src/contracts/daily-notes-attachments'
import { protectedTodoNote, protectedTodoTitle } from '../../../../kun/src/contracts/daily-notes-markdown'
import { appendTaskAttachments, removeTaskAttachment } from './attachment-editor'
import { NoteAttachments, useNoteAttachmentInput, type NoteAttachmentSession } from './attachments'
import { noteDate } from './calendar'
import type { DailyNotesCopy } from './copy'
import { TaskLinkControls } from './link-pill'
import { NoteBackButton } from './note-overview'
import { TaskTitleRow } from './task-list'
import {
  applyNoteChange, extractDailyNoteTaskSubtree, linkChange, parseTasks, quadrantChange, QUADRANT_NUMERALS, QUADRANTS,
  setDailyNoteTaskTitleChange, toggleChange,
  type NoteChange, type NoteTask, type Quadrant, type TaskEdit
} from './tasks'
import './focus-view.css'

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
  onLocateNote?: (task: NoteTask) => void
  onMoveDate?: (task: NoteTask, day: string) => Promise<boolean>
  locale?: string
}

function childLines(markdown: string, task: NoteTask, children: readonly NoteTask[]): Set<number> {
  const result = new Set<number>()
  for (const child of children) {
    const start = child.line - task.line - 1
    const size = child.subRange ? extractDailyNoteTaskSubtree(markdown, child).split('\n').length + 1 : 1
    for (let index = start; index < start + size; index++) result.add(index)
  }
  return result
}

export function ownDescription(markdown: string, task: NoteTask, children: readonly NoteTask[]): string {
  const nested = childLines(markdown, task, children)
  return extractDailyNoteTaskSubtree(markdown, task).split('\n')
    .filter((line, index) => !nested.has(index) && readDailyNoteAttachmentId(line) === null)
    .map(line => line.replace(/^<!--kun:note-->/, ''))
    .join('\n')
    .trim()
}

function noteEol(markdown: string, task: NoteTask): string {
  return /^\r?\n/.exec(markdown.slice(task.end, task.end + 2))?.[0] ?? (markdown.includes('\r\n') ? '\r\n' : '\n')
}

function changeDescription(markdown: string, task: NoteTask, children: readonly NoteTask[], value: string): NoteChange {
  const eol = noteEol(markdown, task)
  const pad = ' '.repeat(task.indent + 2)
  const nested = childLines(markdown, task, children)
  // Keep child blocks and attachment lines byte-for-byte; only replace this task's own prose.
  const preserved = markdown.slice(task.end, task.subtreeEnd).match(/\r?\n[^\r\n]*/g)
    ?.filter((line, index) => nested.has(index) || readDailyNoteAttachmentId(line) !== null)
    .join('') ?? ''
  const notes = value ? value.split('\n').map(line => {
    const literal = /^\s*(?:`{3,}|~{3,})/.test(line) ? `<!--kun:note-->${line}` : protectedTodoNote(line)
    return eol + pad + literal
  }).join('') : ''
  return { from: task.end, to: task.subtreeEnd, insert: notes + preserved }
}

const noChange = (): NoteChange => ({ from: 0, to: 0, insert: '' })
type EditField = 'title' | 'description'

export function FocusTaskView({
  day, dayTitle, backLabel, markdown, task, tasks, copy, summaries, canSend, canStartSession, disabled,
  attachmentSession, onEditTask, onOpenTask, onBack, onSendTask, onStartSession, onOpenLink,
  onLocateNote, onMoveDate, locale
}: Props) {
  const [editing, setEditing] = useState<EditField | null>(null)
  const [adding, setAdding] = useState(false)
  const [moving, setMoving] = useState(false)
  const [editError, setEditError] = useState(false)
  const [moveError, setMoveError] = useState(false)
  const [addError, setAddError] = useState(false)
  const liveTask = useRef<NoteTask | null>(task)
  const movingRef = useRef(false)
  const editBase = useRef('')
  const editInput = useRef<HTMLTextAreaElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const dateInput = useRef<HTMLInputElement>(null)
  const titleButton = useRef<HTMLButtonElement>(null)
  const descriptionButton = useRef<HTMLButtonElement>(null)
  const scroll = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const progressId = useId()
  const label = task.text || copy.task
  const children = useMemo(() => tasks.filter(item => item.parentLine === task.line), [tasks, task.line])
  const completed = children.filter(item => item.done).length
  const tasksByLine = useMemo(() => new Map(tasks.map(item => [item.line, item])), [tasks])
  const description = useMemo(() => ownDescription(markdown, task, children), [markdown, task, children])
  const attachmentIds = useMemo(() => [...new Set(task.attachmentIds ?? [])], [task.attachmentIds])
  const locked = disabled || moving
  const resolvedLocale = locale || 'en'
  const zh = locale ? resolvedLocale.toLowerCase().startsWith('zh') : copy.today === '今天'
  const locate = zh ? '定位到笔记' : 'Locate in note'
  const addChild = zh ? '添加子任务' : 'Add subtask'
  const moveDate = zh ? '调整日期' : 'Change date'
  const clearDateLabel = zh ? '设为无日期' : 'Remove date'
  const undatedText = zh ? '无日期（任务池）' : 'No date (Pool)'
  const isUndated = isUndatedNoteDay(day)
  const dateLabel = isUndated
    ? undatedText
    : (locale ? noteDate(day).toLocaleDateString(resolvedLocale, { month: 'short', day: 'numeric', year: 'numeric' }) : dayTitle)
  const shownDate = isUndated ? undatedText : (day === localNoteDay() ? `${copy.today} · ${dateLabel}` : dateLabel)
  const attachmentInput = useNoteAttachmentInput(
    attachmentSession,
    locked,
    ids => {
      const target = liveTask.current
      return Boolean(target && onEditTask(target, (fresh, text) => {
        const combined = new Set([...(fresh.attachmentIds ?? []), ...ids])
        if (combined.size > MAX_DAILY_NOTE_TASK_ATTACHMENTS) return noChange()
        return appendTaskAttachments(fresh, text, ids.filter(id => !fresh.attachmentIds?.includes(id)))
      }, day))
    },
    count => attachmentIds.length + count <= MAX_DAILY_NOTE_TASK_ATTACHMENTS
  )
  const ancestors: NoteTask[] = []
  for (let ancestor = task.parentLine; ancestor !== null;) {
    const parent = tasksByLine.get(ancestor)
    if (!parent) break
    ancestors.unshift(parent)
    ancestor = parent.parentLine
  }

  useLayoutEffect(() => {
    liveTask.current = task
    return () => { liveTask.current = null }
  }, [task])
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => { if (editing) editInput.current?.focus({ preventScroll: true }) }, [editing])

  function finishEdit(input = editInput.current, restoreFocus = false): boolean {
    if (!editing || !input) return true
    const field = editing
    const next = (field === 'title' ? input.value.replace(/[\r\n]+/g, ' ') : input.value.replace(/\r\n?/g, '\n')).trim()
    const base = editBase.current.trim()
    let updatedTask: NoteTask | undefined
    if (next !== base && !(field === 'title' && !next)) {
      if (locked || !onEditTask(liveTask.current ?? task, (fresh, text) => {
        if (field === 'title') {
          if (fresh.text !== base) return noChange()
          const change = setDailyNoteTaskTitleChange(fresh, next)
          // Accept only a title that still parses as text, without changing task metadata.
          const parsed = parseTasks(applyNoteChange(text, change)).find(item => item.line === fresh.line)
          if (parsed?.text !== next || parsed.quadrant !== fresh.quadrant || parsed.link?.url !== fresh.link?.url) return noChange()
          updatedTask = parsed
          return change
        }
        const freshChildren = parseTasks(text).filter(item => item.parentLine === fresh.line)
        if (ownDescription(text, fresh, freshChildren) !== base ||
            next.split('\n').some(line => readDailyNoteAttachmentId(line))) return noChange()
        return changeDescription(text, fresh, freshChildren, next)
      }, day)) {
        setEditError(true)
        return false
      }
    }
    // A click and its blur can share a render; don't submit the same text twice.
    editBase.current = next
    if (updatedTask) liveTask.current = updatedTask
    setEditing(null)
    setEditError(false)
    if (restoreFocus) focusField(field)
    return true
  }

  function focusField(field: EditField): void {
    requestAnimationFrame(() => (field === 'title' ? titleButton : descriptionButton).current?.focus({ preventScroll: true }))
  }

  function beginEdit(field: EditField): void {
    if (locked || (editing && !finishEdit())) return
    editBase.current = field === 'title' ? task.text : description
    setEditing(field)
  }

  function openNested(target: NoteTask): void {
    if (attachmentInput.importing || !finishEdit()) return
    onOpenTask(target)
    if (scroll.current) scroll.current.scrollTop = 0
  }

  function returnToOverview(): void {
    if (!attachmentInput.importing && finishEdit()) onBack()
  }

  function goUp(): void {
    const parent = task.parentLine === null ? undefined : tasksByLine.get(task.parentLine)
    if (parent) openNested(parent)
    else returnToOverview()
  }

  function handleKey(event: KeyboardEvent<HTMLElement>): void {
    if (locked || event.defaultPrevented || event.nativeEvent.isComposing || event.target instanceof HTMLSelectElement) return
    if (event.key === 'Escape' && !event.currentTarget.querySelector('.note-link-more[aria-expanded="true"]')) {
      event.preventDefault()
      if (editing) {
        if (finishEdit(editInput.current, true)) return
        // An unsuccessful save must leave the draft available for copying or explicit cancellation.
        editInput.current?.focus()
      } else goUp()
    }
  }

  async function moveTo(next: string): Promise<void> {
    if (!onMoveDate || locked || movingRef.current || attachmentInput.importing || next === day ||
        !isNotePageKey(next) || !finishEdit()) return
    movingRef.current = true
    setMoveError(false)
    setMoving(true)
    let moved = false
    try { moved = await onMoveDate(liveTask.current ?? task, next) }
    catch { /* Display the same failure state for a refusal and an exception. */ }
    movingRef.current = false
    setMoving(false)
    setMoveError(!moved)
    if (!moved) requestAnimationFrame(() => dateInput.current?.focus({ preventScroll: true }))
  }

  const hasKunActions = Boolean(task.link || (!task.done && task.text && (canSend || canStartSession)))

  return (
    <main className="note-task-detail note-focus-detail" inert={locked} aria-busy={locked} onKeyDown={handleKey}
      {...attachmentInput.events}>
      <div className="note-detail-bar">
        <NoteBackButton label={backLabel} disabled={locked || attachmentInput.importing} onBack={returnToOverview} />
        <span>{dayTitle} · {copy.taskDetails}</span>
      </div>
      <article className="note-detail-scroll" ref={scroll}>
        {ancestors.length > 0 && (
          <nav className="note-breadcrumbs" aria-label={copy.zoomOut}>
            {ancestors.map(ancestor => (
              <span className="note-crumb-step" key={ancestor.line}>
                <button type="button" disabled={locked || attachmentInput.importing}
                  onClick={() => openNested(ancestor)}>{ancestor.text || copy.task}</button>
                <ChevronRight size={12} aria-hidden />
              </span>
            ))}
          </nav>
        )}
        <div className={'note-detail-title-row' + (task.quadrant ? ` has-q${task.quadrant}` : '')}>
          <label className="note-task-check-target">
            <input type="checkbox" className="note-checkbox" checked={task.done} disabled={locked}
              aria-label={label} onChange={event => {
                const done = event.target.checked
                if (finishEdit()) onEditTask(liveTask.current ?? task, fresh => toggleChange(fresh, done), day)
              }} />
          </label>
          {editing === 'title' ? (
            <textarea className="note-focus-title-input" ref={editInput} rows={1} defaultValue={task.text} aria-label={copy.task}
              placeholder={copy.task} disabled={locked} onBlur={event => finishEdit(event.currentTarget)} onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.key !== 'Enter') return
                event.preventDefault()
                finishEdit(event.currentTarget, true)
              }} />
          ) : <h1 ref={heading} tabIndex={-1} className={task.done ? 'is-completed' : undefined}>
            <button className="note-focus-inline" type="button" ref={titleButton} title={copy.editTask} disabled={locked}
              onClick={() => beginEdit('title')}>{label}</button>
          </h1>}
        </div>
        <div className="note-detail-meta">
          <label className="note-focus-date">
            <CalendarDays size={14} aria-hidden />
            {isUndated
              ? <span title={shownDate}>{shownDate}</span>
              : <time dateTime={day} title={shownDate}>{shownDate}</time>}
            {onMoveDate && <input ref={dateInput} type="date" aria-label={moveDate} value={isUndated ? '' : day}
              disabled={locked || attachmentInput.importing} onChange={event => void moveTo(event.currentTarget.value)} />}
          </label>
          {onMoveDate && !isUndated && (
            <button type="button" className="note-quiet-button" disabled={locked || attachmentInput.importing}
              onClick={() => void moveTo(UNDATED_NOTE_DAY)}>{clearDateLabel}</button>
          )}
          <label className={'note-focus-quadrant' + (task.quadrant ? ` note-q${task.quadrant}` : '')}>
            <Flag size={14} aria-hidden />
            <select className="note-detail-quadrant" aria-label={copy.changeQuadrant} disabled={locked}
              value={task.quadrant ?? ''} onChange={event => {
                const next = event.target.value ? Number(event.target.value) as Quadrant : null
                if (finishEdit()) onEditTask(liveTask.current ?? task, fresh => quadrantChange(fresh, next), day)
              }}>
              <option value="">{copy.unsorted}</option>
              {QUADRANTS.map(q => <option key={q} value={q}>{QUADRANT_NUMERALS[q]} · {copy[`q${q}`]}</option>)}
            </select>
          </label>
          <button type="button" className="note-quiet-button note-focus-edit" disabled={locked}
            onMouseDown={event => { if (editing) event.preventDefault() }}
            onClick={() => editing ? finishEdit(editInput.current, true) : beginEdit('title')}>
            {!editing && <Pencil size={13} aria-hidden />}{editing ? copy.finishTaskEdit : copy.editTask}
          </button>
          {editError && <button type="button" className="note-quiet-button" onMouseDown={event => event.preventDefault()}
            onClick={() => { if (editing) focusField(editing); setEditing(null); setEditError(false) }}>{copy.cancel}</button>}
        </div>
        {moveError && <p className="note-focus-error" role="alert">{zh ? '未能调整任务日期。' : 'Could not change the task date.'}</p>}
        {editError && <p className="note-focus-error" role="alert">{copy.saveFailed}</p>}
        <section className="note-detail-section" aria-label={copy.taskDescription}>
          <h2>{zh ? '备注' : 'Notes'}</h2>
          {editing === 'description' ? (
            <textarea className="note-focus-description-input" ref={editInput} aria-label={copy.taskDescription} rows={3}
              defaultValue={description} placeholder={copy.subnotesPlaceholder} disabled={locked}
              onBlur={event => finishEdit(event.currentTarget)} onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
                event.preventDefault()
                finishEdit(event.currentTarget, true)
              }} />
          ) : <p className={'note-detail-description' + (description ? '' : ' is-empty')}>
            <button className="note-focus-inline" type="button" ref={descriptionButton} disabled={locked}
              aria-label={copy.taskDescription} onClick={() => beginEdit('description')}>{description || copy.noDescription}</button>
          </p>}
        </section>
        <section className="note-detail-section" aria-labelledby={progressId}>
          <div className="note-focus-progress-head">
            <h2 className="note-focus-section-head" id={progressId}>{zh ? '子任务' : copy.taskSubtasks}
              <span className="note-focus-count">{completed} / {children.length}</span>
            </h2>
            {children.length > 0 && <progress className="note-focus-progress" aria-labelledby={progressId}
              max={children.length} value={completed} />}
          </div>
          {children.map(child => (
            <TaskTitleRow key={child.taskId ?? child.line} task={child} copy={copy} disabled={locked}
              onOpen={openNested} onToggle={done => onEditTask(child, fresh => toggleChange(fresh, done), day)} />
          ))}
          {adding ? <form className="note-focus-add-form" onSubmit={event => {
            event.preventDefault()
            const input = event.currentTarget.elements.namedItem('title') as HTMLInputElement
            const title = input.value.trim()
            if (!title || locked || !finishEdit()) return
            const accepted = onEditTask(liveTask.current ?? task, (fresh, text) => {
              const id = crypto.randomUUID()
              const line = `${' '.repeat(fresh.indent + 2)}- [ ] <!--kun:todo=${id}--> ${protectedTodoTitle(title)}`
              const change = { from: fresh.subtreeEnd, to: fresh.subtreeEnd, insert: noteEol(text, fresh) + line }
              const child = parseTasks(applyNoteChange(text, change)).find(item => item.taskId === id)
              return child?.text === title && child.parentLine === fresh.line ? change : noChange()
            }, day)
            setAddError(!accepted)
            if (accepted) input.value = ''
          }} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.key !== 'Escape') return
            event.preventDefault()
            setAdding(false)
            setAddError(false)
            requestAnimationFrame(() => addButton.current?.focus())
          }}>
            <input type="text" name="title" className="note-inline-input" autoFocus disabled={locked}
              aria-label={addChild} placeholder={copy.newTaskPlaceholder} />
            <button type="submit" className="note-quiet-button" disabled={locked}><Plus size={15} aria-hidden />{addChild}</button>
            <button type="button" className="note-quiet-button" disabled={locked}
              onClick={() => { setAdding(false); setAddError(false); requestAnimationFrame(() => addButton.current?.focus()) }}>{copy.cancel}</button>
          </form> : <button type="button" className="note-task-add" ref={addButton} disabled={locked}
            onClick={() => { if (finishEdit()) setAdding(true) }}><Plus size={15} aria-hidden />{addChild}</button>}
          {addError && <p className="note-focus-error" role="alert">{copy.saveFailed}</p>}
        </section>
        {attachmentSession && (
          <section className="note-detail-section note-focus-attachments">
            <h2 className="note-focus-section-head">{attachmentSession.copy.heading} <span className="note-focus-count">{attachmentIds.length}</span></h2>
            <NoteAttachments session={attachmentSession} ids={attachmentIds} input={attachmentInput}
              disabled={locked} remove={id => {
                if (finishEdit()) onEditTask(liveTask.current ?? task, (fresh, text) => removeTaskAttachment(fresh, text, id), day)
              }} />
          </section>
        )}
      </article>
      {(onLocateNote || hasKunActions) && (
        <footer className="note-detail-actions">
          {onLocateNote && <button type="button" className="note-quiet-button note-focus-locate" disabled={locked || attachmentInput.importing}
            onClick={() => { if (finishEdit()) onLocateNote(liveTask.current ?? task) }}><BookOpen size={15} aria-hidden />{locate}</button>}
          {hasKunActions && <TaskLinkControls task={task} summary={task.link ? summaries[task.link.url] : undefined} copy={copy}
            disabled={locked} canSend={canSend} canStartSession={canStartSession} showLabels
            onSendToKun={(target, draftOnly) => { if (finishEdit()) onSendTask(liveTask.current ?? target, draftOnly) }}
            onStartSession={target => { if (finishEdit()) onStartSession(liveTask.current ?? target) }} onOpenLink={onOpenLink}
            onMarkDone={(target, done) => { if (finishEdit()) onEditTask(liveTask.current ?? target, fresh => toggleChange(fresh, done), day) }}
            onUnlink={target => { if (finishEdit()) onEditTask(liveTask.current ?? target, fresh => linkChange(fresh, null), day) }} />}
        </footer>
      )}
    </main>
  )
}
