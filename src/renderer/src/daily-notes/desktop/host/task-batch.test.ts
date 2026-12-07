import { describe, expect, it, vi } from 'vitest'
import {
  NOTE_WEEK_HORIZON_DAYS,
  addDays,
  batchDays,
  collectTaskBatch,
  legacyTaskId,
  toBatchTask,
  type ParsedNoteTaskLike
} from './task-batch'

/** Reads the notebook task syntax the note parser already produces. */
function parse(markdown: string): ParsedNoteTaskLike[] {
  const tasks: ParsedNoteTaskLike[] = []
  let lastTopLevel: number | null = null
  markdown.split('\n').forEach((line, index) => {
    const match = /^(\s*)- \[( |x)\] (.*)$/.exec(line)
    if (!match) return
    const nested = match[1].length > 0 && lastTopLevel !== null
    if (!nested) lastTopLevel = index
    tasks.push({
      line: index,
      parentLine: nested ? lastTopLevel : null,
      indent: match[1].length,
      text: match[3],
      done: match[2] === 'x',
      quadrant: null
    })
  })
  return tasks
}

const today = '2026-12-01'

describe('task batch days', () => {
  it('covers today plus the next six days and every listed day once', () => {
    const days = batchDays(today, ['2026-11-20', '2026-12-03', 'not-a-day'])
    expect(days.filter(day => day >= today).slice(0, NOTE_WEEK_HORIZON_DAYS)).toEqual([
      '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'
    ])
    expect(days).toContain('2026-11-20')
    expect(days.filter(day => day === '2026-12-03')).toHaveLength(1)
    expect(days).not.toContain('not-a-day')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('real notebook batch', () => {
  it('uses the open draft for today and real reads for the other days', async () => {
    const read = vi.fn(async (day: string) => day === '2026-12-02' ? '- [ ] Tomorrow\n  - [ ] Child' : '')
    const result = await collectTaskBatch({
      today,
      days: ['2026-12-01', '2026-12-02'],
      draftDay: today,
      draftMarkdown: '- [x] Today task',
      read,
      parse
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith('2026-12-02')
    expect(result.stale).toBe(false)
    expect(result.tasks.map(task => [task.day, task.text, task.done])).toEqual([
      ['2026-12-01', 'Today task', true],
      ['2026-12-02', 'Tomorrow', false],
      ['2026-12-02', 'Child', false]
    ])
    // Sub-tasks keep their parent so the shell can keep them under it.
    expect(result.tasks[2].parentLine).toBe(0)
    expect(result.tasks[0].taskId).toBeNull()
    expect(result.tasks[0].id).toBe(legacyTaskId(today, 0))
  })

  it('does not write ids into legacy notes and keeps real ids when present', () => {
    const taskId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const batch = toBatchTask(today, { line: 2, parentLine: null, indent: 0, text: 'Has id', done: false, quadrant: 2, taskId })
    expect(batch.id).toBe(taskId)
    expect(batch.taskId).toBe(taskId)
    expect(batch.quadrant).toBe(2)
  })

  it('keeps reading the rest when one day fails', async () => {
    const read = async (day: string): Promise<string> => {
      if (day === '2026-12-02') throw new Error('unreadable')
      return day === '2026-12-03' ? '- [ ] Third' : ''
    }
    const result = await collectTaskBatch({
      today,
      days: ['2026-12-01', '2026-12-02', '2026-12-03'],
      draftDay: today,
      draftMarkdown: '- [ ] First',
      read,
      parse
    })
    expect(result.failedDays).toEqual(['2026-12-02'])
    expect(result.tasks.map(task => task.text)).toEqual(['First', 'Third'])
  })

  it('drops the batch when the notebook scope already moved on', async () => {
    let current = true
    const result = await collectTaskBatch({
      today,
      days: ['2026-12-01', '2026-12-02'],
      draftDay: today,
      draftMarkdown: '- [ ] First',
      read: async () => {
        current = false
        return '- [ ] Second'
      },
      parse,
      isCurrent: () => current
    })
    expect(result.stale).toBe(true)
    expect(result.tasks).toEqual([])
  })

  it('lists one row per real task even when a day is requested twice', async () => {
    const result = await collectTaskBatch({
      today,
      days: ['2026-12-01', '2026-12-01'],
      draftDay: today,
      draftMarkdown: '- [ ] Only',
      read: async () => '',
      parse
    })
    expect(result.tasks).toHaveLength(1)
  })
})
