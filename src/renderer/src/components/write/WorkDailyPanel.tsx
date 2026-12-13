import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, ChevronDown, CircleAlert, CircleCheck, Plus } from 'lucide-react'
import { noteDate } from '../../daily-notes/calendar'
import { dailyNotesCopy } from '../../daily-notes/copy'
import type { NoteTask } from '../../daily-notes/tasks'
import { stripDailyNoteAttachments } from '../../../../../kun/src/contracts/daily-notes-attachments'
import { stripDailyTodoIds } from '../../../../../kun/src/contracts/daily-notes-markdown'
import { modifierLabel } from './selection-menu/shortcut-label'
import { useWorkDailyNotebook, type DailyKind } from './work-daily-notebook'
import './work-daily-panel.css'

export { useWorkTodoCount } from './work-daily-notebook'

const notePlaceholder: Record<string, string> = {
  zh: '记下此刻的想法…', en: 'Jot down a thought…', ja: 'アイデアを書き留める…',
  ko: '떠오른 생각을 적어 보세요…', ru: 'Запишите мысль…', hi: 'अपने विचार लिखें…', th: 'จดความคิดของคุณ…'
}

function TodayTasks({ tasks, undo, busy, toggle, copy }: {
  tasks: NoteTask[]
  undo?: NoteTask
  busy: boolean
  toggle: (task: NoteTask) => void
  copy: ReturnType<typeof dailyNotesCopy>
}) {
  const { t } = useTranslation('common')
  const completedId = useId()
  const [expanded, setExpanded] = useState(true)
  const pending = tasks.filter(task => !task.done)
  const completed = tasks.filter(task => task.done)
  const title = (task: NoteTask) => task.text || task.link?.label || copy.task
  const row = (task: NoteTask) => (
    <li key={task.taskId ?? task.line} style={{ paddingInlineStart: Math.min(task.indent * 7, 56) }}>
      <label>
        <input type="checkbox" checked={task.done} disabled={busy} onChange={() => toggle(task)} />
        <span>{title(task)}</span>
      </label>
    </li>
  )
  if (!tasks.length) return <p className="work-daily-empty">{copy.compactEmptyToday}</p>
  const groupLabel = t('workTodoCompleted', { count: completed.length })
  return (
    <>
      {pending.length > 0 && <ul className="work-daily-tasks" aria-label={copy.todayTaskList}>{pending.map(row)}</ul>}
      {completed.length > 0 && <>
        <button type="button" className="work-daily-group" aria-expanded={expanded} aria-controls={completedId}
          onClick={() => setExpanded(!expanded)}>
          <ChevronDown size={14} aria-hidden />{groupLabel}
        </button>
        <ul className="work-daily-tasks" hidden={!expanded} id={completedId} aria-label={groupLabel}>
          {completed.map(row)}
        </ul>
      </>}
      {undo && <div className="work-daily-undo" role="status">
        <CircleCheck size={15} aria-hidden />
        <span className="truncate">{t('workTodoDoneNotice', { title: title(undo) })}</span>
        <button type="button" disabled={busy} onClick={() => toggle(undo)}>{t('workTodoUndo')}</button>
      </div>}
    </>
  )
}

export function WorkDailyPanel({ kind, active }: { kind: DailyKind; active: boolean }) {
  const { i18n, t } = useTranslation('common')
  const locale = (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0]
  const copy = dailyNotesCopy(locale)
  const notebook = useWorkDailyNotebook(active)
  const page = notebook?.page
  const todos = kind === 'todos'
  const input = useRef<HTMLInputElement>(null)
  const hintId = useId()
  const notes = useMemo(() => {
    if (todos || !page) return ''
    // Only filter the preview. Save against the complete source, including IDs and attachments.
    const taskLines = new Set(page.tasks.map(task => task.line))
    const text = page.markdown.split('\n').filter((_, line) => !taskLines.has(line)).join('\n')
    return stripDailyTodoIds(stripDailyNoteAttachments(text)).trim()
  }, [page, todos])

  if (!active) return null
  if (!notebook) return <div className="work-daily-panel" role="alert">{copy.openFailed}</div>
  const { day, notice, drafts, setDraft, saving, save, refresh } = notebook
  const draft = drafts[kind]
  const label = todos ? copy.addTask : notePlaceholder[locale] ?? notePlaceholder.en
  const status = notebook.feedback[kind]
  const failed = status === 'saveFailed' || status === 'streamConflict'
  const submit = todos ? copy.addTask : t(failed ? 'workNoteRetry' : 'mobileSave')
  const total = page?.tasks.length ?? 0
  const done = total - (page?.remaining ?? 0)
  const progress = todos && total > 0 ? t('dailyNotes.progress', { done, total }) : null
  const noteStatus = draft ? t('writeUnsaved') : status === 'saved' ? t('writeSaved') : null
  const send = () => {
    if (saving || !draft.trim()) return
    // Return focus synchronously, not after the save when the user might have switched tools.
    input.current?.focus()
    void save(kind)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || (!todos && !event.metaKey && !event.ctrlKey)) return
    event.preventDefault()
    if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    send()
  }

  return (
    <div className="work-daily-panel ds-no-drag" data-work-daily={kind}>
      <div className="work-daily-meta">
        <CalendarDays size={14} aria-hidden />
        <time dateTime={day}>{copy.today} · {noteDate(day).toLocaleDateString(locale, {
          month: 'short', day: 'numeric', weekday: 'short'
        })}</time>
        <span role="status" data-warning={failed || undefined}>
          {page && (saving === kind ? copy.saving : todos ? progress : noteStatus)}
        </span>
      </div>
      {progress && <progress className="work-daily-progress" aria-label={copy.progressProperty} value={done} max={total} />}
      {notice && <div className="work-daily-notice" role="alert">
        {copy[notice]}<button type="button" onClick={() => void refresh()}>{copy.retry}</button>
      </div>}
      {!page && !notice && <p role="status">{copy.notebookOpening}</p>}
      {page && <>
        <form className="work-daily-form" data-warning={failed || undefined} onSubmit={event => {
          event.preventDefault()
          send()
        }}>
          {todos ? (
            <input ref={input} type="text" aria-label={label} aria-describedby={hintId}
              placeholder={copy.newTaskPlaceholder} value={draft} onKeyDown={onKeyDown}
              onChange={event => setDraft(kind, event.target.value)} />
          ) : (
            <textarea rows={4} aria-label={label} aria-describedby={hintId} aria-keyshortcuts="Meta+Enter Control+Enter"
              placeholder={label} value={draft} onKeyDown={onKeyDown}
              onChange={event => setDraft(kind, event.target.value)} />
          )}
          <div className="work-daily-actions">
            {!todos && <small id={hintId}><kbd>{modifierLabel()}Enter</kbd> {t('mobileSave')}</small>}
            <button type="submit" aria-label={submit} title={submit} disabled={!!saving || !draft.trim()}>
              {todos ? <Plus size={16} aria-hidden /> : submit}
            </button>
          </div>
        </form>
        {todos && <small className="work-daily-hint" id={hintId}>{t('workTodoEnterHint')}</small>}
        {failed && <div className="work-daily-notice" role="alert">
          <CircleAlert size={14} aria-hidden />
          {status === 'saveFailed' && !todos ? t('workNoteDraftSafe') : copy[status]}
        </div>}
        {todos ? (
          <TodayTasks key={day} tasks={page.tasks} undo={page.undo} busy={!!saving}
            toggle={task => void save('todos', task)} copy={copy} />
        ) : notes && <>
          <h3 className="work-daily-recorded">{t('workNotesRecorded')}</h3>
          <div className="work-daily-notes">{notes}</div>
        </>}
      </>}
    </div>
  )
}
