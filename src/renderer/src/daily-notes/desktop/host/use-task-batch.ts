import { useEffect, useRef, useState } from 'react'
import { UNDATED_NOTE_DAY } from '@shared/daily-notes'
import type { NoteTask } from '../../tasks'
import { batchDays, collectTaskBatch, type NoteBatchTask } from './task-batch'

type Page = { markdown: string; rows: readonly NoteTask[] }
export type DesktopTaskBatchState = {
  tasks: NoteBatchTask[]
  failedDays: string[]
  pages: ReadonlyMap<string, Page>
  ready: boolean
  reload: (day: string) => void
}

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
  parseTasks: (markdown: string) => readonly NoteTask[]
  /** Clears cached reads after an external notebook change. */
  notebookRevision?: number
  /** Bumped by the host after it wrote a day, so the saved text is re-read. */
  reloadToken?: number
}): DesktopTaskBatchState & { retry: () => void } {
  const [state, setState] = useState<Omit<DesktopTaskBatchState, 'reload'>>({ tasks: [], failedDays: [], pages: new Map(), ready: false })
  const [retry, setRetry] = useState(0)
  const cache = useRef(new Map<string, Page>())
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
    cache.current.delete(input.draftDay)
    const pages = new Map<string, Page>()
    const read = (day: string): Promise<string> => {
      const cached = cache.current.get(day)
      if (cached) return Promise.resolve(cached.markdown)
      return readRef.current(day)
    }
    void collectTaskBatch({
      today: input.today,
      days,
      draftDay: input.draftDay,
      draftMarkdown: input.draftMarkdown,
      read,
      parse: (markdown, day) => {
        const page = cache.current.get(day) ?? { markdown, rows: parseRef.current(markdown) }
        if (day !== input.draftDay) cache.current.set(day, page)
        pages.set(day, page)
        return page.rows
      },
      isCurrent: () => live
    })
      .then(result => {
        if (!live || result.stale) return
        setState({ tasks: result.tasks, failedDays: result.failedDays, pages, ready: true })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
    // `days` is derived from `dayKey`; using the key keeps the effect stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry, dayKey, input.today, input.draftDay, input.draftMarkdown, input.notebookRevision, input.reloadToken])

  const retryFailed = () => setRetry(value => value + 1)
  return { ...state, retry: retryFailed, reload: day => { cache.current.delete(day); retryFailed() } }
}
