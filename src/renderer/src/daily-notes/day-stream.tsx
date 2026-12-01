import { useEffect, useState } from 'react'
import type { DailyNoteSnapshot, DailyNotesApi } from '@shared/daily-notes'
import { noteDate, shiftDay } from './calendar'
import type { DailyNotesCopy } from './copy'
import { TaskTitleRow } from './task-list'
import { applyNoteChange, parseTasks, toggleChange, type NoteTask } from './tasks'

type Props = {
  api: DailyNotesApi
  locale: string
  today: string
  selected: string
  days: readonly string[]
  copy: DailyNotesCopy
  disabled: boolean
  externalTick: number
  onOpenDay: (day: string) => void
  onOpenTask: (day: string, task: NoteTask, trigger: HTMLButtonElement) => void
}

const INITIAL_LIMIT = 4

export function EarlierDayStream({ api, locale, today, selected, days, copy, disabled, externalTick, onOpenDay, onOpenTask }: Props) {
  const [limit, setLimit] = useState(INITIAL_LIMIT)
  const [contents, setContents] = useState<Record<string, DailyNoteSnapshot>>({})
  const [savingDays, setSavingDays] = useState<Record<string, boolean>>({})
  const [issues, setIssues] = useState<Record<string, 'conflict' | 'error' | undefined>>({})

  const candidateDays = days.filter(day => day < selected)
  const visibleCandidates = candidateDays.slice(0, limit)
  const candidatesKey = visibleCandidates.join(',')

  useEffect(() => { setLimit(INITIAL_LIMIT) }, [selected])

  useEffect(() => {
    if (!candidatesKey) return
    let cancelled = false
    const list = candidatesKey.split(',')
    void Promise.all(list.map(async day => [day, await api.read(day).catch(() => undefined)] as const)).then(entries => {
      if (cancelled) return
      setContents(prev => {
        const next = { ...prev }
        for (const [day, note] of entries) if (note) next[day] = note
        return next
      })
    })
    return () => { cancelled = true }
  }, [api, candidatesKey, externalTick])

  const yesterday = shiftDay(today, -1)
  const streamDays = visibleCandidates.filter(day => contents[day]?.markdown.trim() || issues[day])
  if (streamDays.length === 0 && candidateDays.length <= limit) return null

  const toggleStreamTask = async (day: string, task: NoteTask, done: boolean): Promise<void> => {
    const current = contents[day]
    if (!current || disabled || savingDays[day]) return
    const markdown = applyNoteChange(current.markdown, toggleChange(task, done))
    setSavingDays(prev => ({ ...prev, [day]: true }))
    setIssues(prev => ({ ...prev, [day]: undefined }))
    try {
      const result = await api.save(day, markdown, current.revision)
      const next = result.status === 'saved' ? { markdown: result.markdown ?? markdown, revision: result.revision } : result.current
      setContents(prev => prev[day]?.revision === current.revision ? { ...prev, [day]: next } : prev)
      if (result.status === 'conflict') setIssues(prev => ({ ...prev, [day]: 'conflict' }))
    } catch {
      setIssues(prev => ({ ...prev, [day]: 'error' }))
    } finally {
      setSavingDays(prev => ({ ...prev, [day]: false }))
    }
  }

  return (
    <section className="note-day-stream" aria-label={copy.loadMoreDays}>
      {streamDays.map(day => {
        const date = noteDate(day)
        const sameYear = day.slice(0, 4) === today.slice(0, 4)
        const datePart = date.toLocaleDateString(locale, sameYear ? { month: 'long', day: 'numeric' } : { dateStyle: 'medium' })
        const weekday = date.toLocaleDateString(locale, { weekday: 'short' })
        const tasks = parseTasks(contents[day]?.markdown ?? '').filter(task => task.parentLine === null)
        return (
          <article key={day} className="note-stream-day" data-stream-day={day}>
            <header className="note-stream-head">
              <button type="button" className="note-stream-date-btn" disabled={disabled} onClick={() => onOpenDay(day)}>
                <strong>{datePart} {weekday}</strong>
                {day === yesterday && <span className="note-stream-tag">{copy.yesterday}</span>}
              </button>
            </header>
            {issues[day] && (
              <div className="note-stream-issue" role="alert">
                {issues[day] === 'conflict' ? copy.streamConflict : copy.saveFailed}
              </div>
            )}
            {tasks.map(task => (
              <TaskTitleRow key={task.taskId ?? task.line} task={task} copy={copy} disabled={disabled} showQuadrant
                toggleDisabled={Boolean(savingDays[day])} onOpen={(task, trigger) => onOpenTask(day, task, trigger)}
                onToggle={done => void toggleStreamTask(day, task, done)} />
            ))}
          </article>
        )
      })}
      {candidateDays.length > limit && (
        <button type="button" className="note-stream-more" disabled={disabled} onClick={() => setLimit(current => current + 6)}>
          {copy.loadMoreDays}
        </button>
      )}
    </section>
  )
}
