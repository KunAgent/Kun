import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { isNoteDay, type DailyNoteSnapshot, type DailyNotesApi } from '@shared/daily-notes'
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
  compactList?: boolean
  disabled: boolean
  externalTick: number
  onRollover?: (day: string) => void
  onOpenDay: (day: string) => void
  onOpenTask: (day: string, task: NoteTask, trigger: HTMLButtonElement) => void
}

const INITIAL_LIMIT = 4

export function EarlierDayStream({ api, locale, today, selected, days, copy, compactList, disabled, externalTick, onRollover, onOpenDay, onOpenTask }: Props) {
  const headingId = useId()
  const [limit, setLimit] = useState(INITIAL_LIMIT)
  const [contents, setContents] = useState<Record<string, DailyNoteSnapshot>>({})
  const [savingDays, setSavingDays] = useState<Record<string, boolean>>({})
  const [issues, setIssues] = useState<Record<string, 'conflict' | 'error' | undefined>>({})

  const compareAnchor = isNoteDay(selected) ? selected : today
  const candidateDays = days.filter(day => isNoteDay(day) && day < compareAnchor)
  const visibleCandidates = candidateDays.slice(0, limit)
  const scanEarlier = compactList && selected === today
  const candidatesKey = (scanEarlier ? candidateDays : visibleCandidates).join(',')
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const [retrying, setRetrying] = useState<string>()
  const readGeneration = useRef(0)
  const [touchedDays, setTouchedDays] = useState<Record<string, boolean>>({})

  useEffect(() => { setLimit(INITIAL_LIMIT) }, [selected])

  useEffect(() => {
    const generation = ++readGeneration.current
    setRetrying(undefined)
    if (!candidatesKey) return
    const cancelled = () => generation !== readGeneration.current
    const list = candidatesKey.split(',')
    void (async () => {
      for (let index = 0; index < list.length && !cancelled(); index += 6) {
        const entries = await Promise.all(list.slice(index, index + 6).map(async day =>
          [day, await api.read(day).catch(() => undefined)] as const))
        if (cancelled()) return
        setContents(prev => {
          const next = { ...prev }
          for (const [day, note] of entries) if (note) next[day] = note
          return next
        })
        setFailed(prev => ({ ...prev, ...Object.fromEntries(entries.map(([day, note]) => [day, !note])) }))
      }
    })()
    return () => { readGeneration.current++ }
  }, [api, candidatesKey, externalTick])

  const retryRead = async (day: string) => {
    const generation = readGeneration.current
    setRetrying(day)
    try {
      const note = await api.read(day)
      if (generation !== readGeneration.current) return
      setContents(prev => ({ ...prev, [day]: note }))
      setFailed(prev => ({ ...prev, [day]: false }))
    } catch {
      // Keep the dated error visible so the read can be retried again.
    } finally {
      if (generation === readGeneration.current) setRetrying(undefined)
    }
  }

  const yesterday = shiftDay(today, -1)
  const tasksByDay = useMemo(() => Object.fromEntries(Object.entries(contents).map(([day, note]) =>
    [day, parseTasks(note.markdown).filter(task => task.parentLine === null)])), [contents])
  const earlier = scanEarlier ? candidateDays.filter(day => failed[day] || tasksByDay[day]?.some(task => !task.done)) : []
  const streamDays = (scanEarlier ? candidateDays.filter((day, index) => index < limit || touchedDays[day]) : visibleCandidates).filter(day => (!scanEarlier && failed[day]) || issues[day] ||
    (scanEarlier ? tasksByDay[day]?.some(task => task.done) : contents[day]?.markdown.trim()))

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
      if (result.status === 'saved') setTouchedDays(prev => ({ ...prev, [day]: true }))
      if (result.status === 'conflict') setIssues(prev => ({ ...prev, [day]: 'conflict' }))
    } catch {
      setIssues(prev => ({ ...prev, [day]: 'error' }))
    } finally {
      setSavingDays(prev => ({ ...prev, [day]: false }))
    }
  }

  const renderDays = (dateKeys: string[], lane: 'all' | 'open' | 'done') => dateKeys.map(day => {
        const date = noteDate(day)
        const sameYear = day.slice(0, 4) === today.slice(0, 4)
        const datePart = date.toLocaleDateString(locale, sameYear ? { month: 'long', day: 'numeric' } : { dateStyle: 'medium' })
        const weekday = date.toLocaleDateString(locale, { weekday: 'short' })
        const tasks = (tasksByDay[day] ?? []).filter(task => lane === 'all' || task.done === (lane === 'done'))
        return (
          <article key={day} className="note-stream-day" data-stream-day={day}>
            <header className="note-stream-head">
              <button type="button" className="note-stream-date-btn" disabled={disabled} onClick={() => onOpenDay(day)}>
                <strong><time dateTime={day}>{datePart}{compactList ? ' · ' : ' '}{weekday}</time></strong>
                {day === yesterday && <span className="note-stream-tag">{copy.yesterday}</span>}
              </button>
              {lane === 'open' && !failed[day] && onRollover && <button type="button" className="note-quiet-button"
                disabled={disabled || Boolean(savingDays[day])} onClick={() => onRollover(day)}>{copy.rolloverAction}</button>}
            </header>
            {failed[day] && lane !== 'done' && <div className="note-stream-issue">
              <span role="alert">{copy.earlierReadFailed}</span>{' '}
              <button type="button" className="note-quiet-button" disabled={disabled || Boolean(retrying)}
                onClick={() => void retryRead(day)}>{copy.retry}</button>
            </div>}
            {issues[day] && (lane !== 'done' || !earlier.includes(day)) && (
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
      })

  return <>
    {earlier.length > 0 && <section className="note-day-stream" aria-label={copy.earlierUnfinished}>
      <h2 className="note-stream-title">{copy.earlierUnfinished}</h2>
      {renderDays(earlier, 'open')}
    </section>}
    {(streamDays.length > 0 || candidateDays.length > limit) && <section className="note-day-stream"
      aria-labelledby={compactList ? headingId : undefined} aria-label={compactList ? undefined : copy.loadMoreDays}>
      {compactList && <h2 id={headingId} className="note-stream-title">{scanEarlier ? copy.completedHistory : copy.compactHistory}</h2>}
      {renderDays(streamDays, scanEarlier ? 'done' : 'all')}
      {candidateDays.length > limit && (
        <button type="button" className="note-stream-more" disabled={disabled} onClick={() => setLimit(current => current + 6)}>
          {copy.loadMoreDays}
        </button>
      )}
    </section>}
  </>
}
