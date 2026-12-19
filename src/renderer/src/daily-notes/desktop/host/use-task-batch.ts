import { useEffect, useRef, useState } from 'react'
import { UNDATED_NOTE_DAY } from '@shared/daily-notes'
import { batchDays, collectTaskBatch, type NoteBatchTask, type ParsedNoteTaskLike } from './task-batch'

export type DesktopTaskBatchState = { tasks: NoteBatchTask[]; failedDays: string[] }

/**
 * Collects the real task batch for the desktop shell.
 *
 * Reads are cached per day so typing in the open draft does not re-read the
 * notebook; the open day always comes from the draft. Results belonging to a
 * replaced notebook or an outdated draft are dropped.
 */
export function useDesktopTaskBatch(input: {
  today: string
  days: readonly string[]
  draftDay: string
  draftMarkdown: string
  readDay: (day: string) => Promise<string>
  parseTasks: (markdown: string) => readonly ParsedNoteTaskLike[]
  /** Clears cached reads after an external notebook change. */
  notebookRevision?: number
  /** Bumped by the host after it wrote a day, so the saved text is re-read. */
  reloadToken?: number
}): DesktopTaskBatchState {
  const [state, setState] = useState<DesktopTaskBatchState>({ tasks: [], failedDays: [] })
  const cache = useRef(new Map<string, string>())
  const readRef = useRef(input.readDay)
  readRef.current = input.readDay
  const parseRef = useRef(input.parseTasks)
  parseRef.current = input.parseTasks
  const revisionRef = useRef(input.notebookRevision)
  revisionRef.current = input.notebookRevision

  const datedDays = batchDays(input.today, [...input.days, input.draftDay])
  const days = [UNDATED_NOTE_DAY, ...datedDays]
  const dayKey = days.join(',')

  useEffect(() => {
    cache.current.clear()
  }, [input.notebookRevision, input.reloadToken, input.today])

  useEffect(() => {
    let live = true
    const read = (day: string): Promise<string> => {
      const cached = cache.current.get(day)
      if (cached !== undefined) return Promise.resolve(cached)
      return readRef.current(day).then(markdown => {
        if (live) cache.current.set(day, markdown)
        return markdown
      })
    }
    void collectTaskBatch({
      today: input.today,
      days,
      draftDay: input.draftDay,
      draftMarkdown: input.draftMarkdown,
      read,
      parse: markdown => parseRef.current(markdown),
      isCurrent: () => live
    })
      .then(result => {
        if (!live || result.stale) return
        setState({ tasks: result.tasks, failedDays: result.failedDays })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
    // `days` is derived from `dayKey`; using the key keeps the effect stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey, input.today, input.draftDay, input.draftMarkdown, input.notebookRevision, input.reloadToken])

  return state
}
