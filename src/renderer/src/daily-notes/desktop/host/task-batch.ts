/**
 * Real notebook task batch for the desktop shell.
 *
 * Every task comes from markdown the notebook layer already wrote: the current
 * draft for the open day, and `api.read` for the other days. Nothing here
 * creates a second task model, assigns ids to historical notes, or reorders
 * note files; ordering and filtering stay presentation only.
 */
import { compareNotePageKeys, isUndatedNoteDay } from '@shared/daily-notes'
import type { Quadrant } from '../../tasks'

export type ParsedNoteTaskLike = {
  line: number
  parentLine: number | null
  indent: number
  text: string
  done: boolean
  quadrant: Quadrant | null
  taskId?: string
  attachmentIds?: string[]
}

export type NoteBatchTask = {
  /** Stable display key: the real note task id, or a day/line key for legacy tasks. */
  id: string
  day: string
  line: number
  parentLine: number | null
  indent: number
  text: string
  done: boolean
  quadrant: Quadrant | null
  attachmentIds?: string[]
  /** The Markdown task id, present only when the note already carries one. */
  taskId: string | null
}

/** Today plus the next six days: the approved "next 7 days, today included". */
export const NOTE_WEEK_HORIZON_DAYS = 7

function dayNumber(day: string): number {
  const [year, month, date] = day.split('-').map(Number)
  return Date.UTC(year, month - 1, date)
}

export function addDays(day: string, offset: number): string {
  const next = new Date(dayNumber(day) + offset * 86_400_000)
  return next.toISOString().slice(0, 10)
}

/**
 * Days the shell needs: the horizon around today plus every day the notebook
 * reports. Sorted ascending so the batch stays deterministic.
 */
export function batchDays(today: string, listedDays: readonly string[], horizon = NOTE_WEEK_HORIZON_DAYS): string[] {
  const days = new Set<string>()
  for (let index = 0; index < Math.max(1, horizon); index += 1) days.add(addDays(today, index))
  for (const day of listedDays) if (/^\d{4}-\d{2}-\d{2}$/.test(day)) days.add(day)
  return [...days].sort((a, b) => a.localeCompare(b))
}

/** Legacy notes keep their text identity; the key is never written back. */
export function legacyTaskId(day: string, line: number): string {
  return `legacy:${day}:${line}`
}

export function toBatchTask(day: string, task: ParsedNoteTaskLike): NoteBatchTask {
  const taskId = typeof task.taskId === 'string' && task.taskId.length > 0 ? task.taskId : null
  return {
    id: taskId ?? legacyTaskId(day, task.line),
    day,
    line: task.line,
    parentLine: task.parentLine,
    indent: task.indent,
    text: task.text,
    done: task.done,
    quadrant: task.quadrant,
    ...(task.attachmentIds?.length ? { attachmentIds: task.attachmentIds } : {}),
    taskId
  }
}

export type TaskBatchResult = {
  tasks: NoteBatchTask[]
  /** Days whose read failed; the batch stays usable and the failure is visible. */
  failedDays: string[]
  /** A newer notebook scope replaced this request, so the result must be dropped. */
  stale: boolean
}

export type TaskBatchInput = {
  today: string
  days: readonly string[]
  /** The open day comes from the editor draft, never from a second read. */
  draftDay: string
  draftMarkdown: string
  read: (day: string) => Promise<string>
  parse: (markdown: string, day: string) => readonly ParsedNoteTaskLike[]
  isCurrent?: () => boolean
  concurrency?: number
}

export async function collectTaskBatch(input: TaskBatchInput): Promise<TaskBatchResult> {
  const days = input.days.length > 0 ? [...input.days] : [input.draftDay]
  const stale = (): boolean => (input.isCurrent ? !input.isCurrent() : false)
  const tasks: NoteBatchTask[] = []
  const failedDays: string[] = []
  const limit = Math.max(1, input.concurrency ?? 4)
  let cursor = 0

  const consume = async (day: string): Promise<void> => {
    let markdown: string
    if (day === input.draftDay) {
      markdown = input.draftMarkdown
    } else {
      try {
        markdown = await input.read(day)
      } catch (error) {
        if (isUndatedNoteDay(day)) return
        throw error
      }
    }
    if (stale()) return
    for (const task of input.parse(markdown, day)) tasks.push(toBatchTask(day, task))
  }

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= days.length || stale()) return
      const day = days[index]
      try {
        await consume(day)
      } catch {
        if (stale()) return
        failedDays.push(day)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, days.length) }, worker))
  if (stale()) return { tasks: [], failedDays: [], stale: true }

  const seen = new Set<string>()
  const unique = tasks.filter(task => (seen.has(task.id) ? false : (seen.add(task.id), true)))
  unique.sort((a, b) => compareNotePageKeys(a.day, b.day, 'asc') || a.line - b.line)
  return { tasks: unique, failedDays: failedDays.sort((a, b) => compareNotePageKeys(a, b, 'asc')), stale: false }
}
