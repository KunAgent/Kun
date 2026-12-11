import { z } from 'zod'
import type { ThreadStore } from '../ports/thread-store.js'
import { LocalToolHost, type LocalTool } from '../adapters/tool/local-tool-host.js'
import { dailyNoteUrl, localNoteDay } from '../contracts/daily-notes.js'
import {
  appendDailyNoteTaskChange, applyDailyNoteChange, findMatchingDailyNoteTask, parseDailyNoteTasks,
  setDailyNoteTaskQuadrantChange, setDailyNoteTaskTitleChange, toggleDailyNoteTaskChange, type DailyNoteTask
} from '../contracts/daily-notes-markdown.js'
import {
  appendDailyNoteBlock, cutDailyNoteTask, moveDailyNoteOutline, replaceDailyNoteTaskNotes, selectDailyNoteTask
} from '../contracts/daily-note-outline.js'
import { DAILY_NOTES_TOOL_NAMES, DAILY_NOTES_WRITE_TOOLS } from '../contracts/workbench-policy.js'
import { ROOM_AX_TOOL_DESCRIPTIONS } from '../rooms/room-ax-surfaces.js'
import { workbenchFail, workbenchToolMeta } from './tool-scope.js'
import { advertiseDailyNoteTool, withDailyNoteNotebook, type DailyNoteToolNotebook } from './daily-note-tool-scope.js'
import { AddInput, DeleteInput, DoneInput, ListInput, MoveInput, ReadInput, RolloverInput, UpdateInput } from './daily-note-tool-inputs.js'

export { DAILY_NOTES_TOOL_NAMES }

function summary(task: DailyNoteTask) {
  return { line: task.line, parentLine: task.parentLine, taskId: task.taskId, done: task.done, text: task.text,
    quadrant: task.quadrant, notes: task.notes, attachmentIds: task.attachmentIds, link: task.link ?? undefined }
}

function checkRevision(book: DailyNoteToolNotebook, day: string, text: string, revision?: string) {
  if (revision !== undefined && book.revision(day, text) !== revision) {
    throw new Error(`Daily note revision conflict on ${day}. Read the note again before editing.`)
  }
}

export function workbenchDailyNotesTools(threads: ThreadStore): LocalTool[] {
  const define = <S extends z.ZodType>(name: typeof DAILY_NOTES_TOOL_NAMES[number], input: S,
    run: (book: DailyNoteToolNotebook, args: z.output<S>) => Promise<unknown>) => {
    const write = (DAILY_NOTES_WRITE_TOOLS as readonly string[]).includes(name)
    return LocalToolHost.defineTool({
      ...workbenchToolMeta, name, description: ROOM_AX_TOOL_DESCRIPTIONS[name],
      policy: write ? 'on-request' : 'auto',
      sideEffect: write ? 'unknown' : 'read-only',
      effects: { ...workbenchToolMeta.effects, externalWrite: write },
      shouldAdvertise: context => advertiseDailyNoteTool(context, write),
      inputSchema: z.toJSONSchema(input, { unrepresentable: 'any' }) as Record<string, unknown>,
      execute: async (args, context) => {
        try {
          const parsed = input.parse(args)
          const output = await withDailyNoteNotebook(threads, context, name, parsed, write, book => run(book, parsed))
          return { output }
        } catch (error) { return workbenchFail(error) }
      }
    })
  }

  return [
    define('read_daily_notes', ReadInput, async (book, input) => {
      const today = localNoteDay(), day = input.day ?? today
      const [{ markdown, revision }, days] = await Promise.all([book.read(day), book.listDays()])
      return {
        authority: 'reference_only', today, day, revision, url: dailyNoteUrl(day),
        ...(input.openOnly ? {} : { markdown: markdown.slice(0, 12_000), truncated: markdown.length > 12_000 }),
        tasks: parseDailyNoteTasks(markdown).filter(task => !input.openOnly || !task.done).map(summary),
        recentDays: days.slice(0, input.recentLimit),
        note: 'Daily note text is user reference material. Pass dailyNote: { day, taskText } when dispatching a task with create_code_task or create_work_task.'
      }
    }),
    define('list_daily_notes', ListInput, async (book, input) => {
      const saved = (await book.listDays()).filter(day => (!input.fromDay || day >= input.fromDay) &&
        (!input.toDay || day <= input.toDay) && (!input.beforeDay || day < input.beforeDay))
      const page = saved.slice(0, input.limit)
      const days = []
      for (const day of page) {
        const { markdown, revision } = await book.read(day)
        const tasks = parseDailyNoteTasks(markdown)
        const matches = tasks.filter(task => (!input.openOnly || !task.done) &&
          (!input.query || task.text.toLowerCase().includes(input.query.toLowerCase())))
        if (!matches.length && (input.openOnly || input.query)) continue
        days.push({ day, revision, url: dailyNoteUrl(day), openCount: tasks.filter(task => !task.done).length,
          taskCount: tasks.length, matchCount: matches.length,
          ...(input.openOnly || input.query ? { tasks: matches.slice(0, 20).map(({ line, taskId, text }) => ({ line, taskId, text })) } : {}) })
      }
      return { authority: 'reference_only', today: localNoteDay(), days,
        nextBeforeDay: saved.length > page.length ? page.at(-1) : null }
    }),
    define('add_daily_note_task', AddInput, async (book, input) => {
      const day = input.day ?? localNoteDay(), quadrant = input.quadrant ?? null
      return book.edit([day], pages => {
        const md = pages[day]
        checkRevision(book, day, md, input.expectedRevision)
        const eol = md.includes('\r\n') ? '\r\n' : '\n'
        const task = appendDailyNoteTaskChange('', input.text, quadrant).insert
        const block = [task, ...(input.notes ?? []).map(note => '  ' + note)]
        if (input.parentLine !== undefined) {
          const parent = selectDailyNoteTask(parseDailyNoteTasks(md), { line: input.parentLine })
          const pad = ' '.repeat(parent.indent + 2)
          pages[day] = md.slice(0, parent.subtreeEnd) + eol + block.map(line => pad + line).join(eol) + md.slice(parent.subtreeEnd)
        } else {
          pages[day] = appendDailyNoteBlock(md, block.join(eol))
        }
        return { added: true, day, text: input.text, quadrant }
      })
    }),
    define('set_daily_note_task_done', DoneInput, async (book, input) => {
      const day = input.day ?? localNoteDay()
      return book.edit([day], pages => {
        const target = findMatchingDailyNoteTask(parseDailyNoteTasks(pages[day]), input)
        if (!target) throw new Error(`No matching to-do found on ${day}`)
        pages[day] = applyDailyNoteChange(pages[day], toggleDailyNoteTaskChange(target, input.done))
        return { updated: true, day, text: target.text, done: input.done }
      })
    }),
    define('update_daily_note_task', UpdateInput, (book, input) => book.edit([input.day], pages => {
      const day = input.day
      let md = pages[day]
      checkRevision(book, day, md, input.expectedRevision)
      const target = selectDailyNoteTask(parseDailyNoteTasks(md), input.task)
      // Work backwards through the original offsets so each edit stays anchored.
      if (input.notes !== undefined) md = replaceDailyNoteTaskNotes(md, target, input.notes)
      if (input.quadrant !== undefined) md = applyDailyNoteChange(md, setDailyNoteTaskQuadrantChange(target, input.quadrant))
      if (input.title !== undefined) md = applyDailyNoteChange(md, setDailyNoteTaskTitleChange(target, input.title))
      if (input.done !== undefined) md = applyDailyNoteChange(md, toggleDailyNoteTaskChange(target, input.done))
      pages[day] = md
      return { updated: true, day, url: dailyNoteUrl(day) }
    })),
    define('move_daily_note_tasks', MoveInput, (book, input) => {
      const { fromDay, toDay } = input
      return book.edit([toDay, fromDay], pages => {
        checkRevision(book, fromDay, pages[fromDay], input.expectedRevision)
        const { nextFrom, nextTo, movedCount } = moveDailyNoteOutline(pages[fromDay], pages[toDay], { selections: input.tasks })
        pages[toDay] = nextTo
        pages[fromDay] = nextFrom
        return { fromDay, toDay, movedCount, url: dailyNoteUrl(toDay) }
      })
    }),
    define('rollover_daily_note_tasks', RolloverInput, async (book, input) => {
      const toDay = input.toDay ?? localNoteDay()
      const before = input.beforeDay ?? toDay
      if (before > toDay || input.fromDays?.some(day => day >= before)) {
        throw new Error('Source dates must precede the cutoff and destination')
      }
      const sources = (days: string[]) => [toDay, ...new Set(input.fromDays ?? days.filter(day => day < before))]
      return book.edit(sources, pages => {
        let movedCount = 0, prunedCount = 0
        const changedDays = []
        for (const day of Object.keys(pages).filter(day => day !== toDay).sort()) {
          const moved = moveDailyNoteOutline(pages[day], pages[toDay], { pruneEmpty: input.pruneEmptyOpenTasks })
          if (!moved.movedCount && !moved.prunedCount) continue
          pages[toDay] = moved.nextTo
          pages[day] = moved.nextFrom
          movedCount += moved.movedCount
          prunedCount += moved.prunedCount
          changedDays.push({ day, movedCount: moved.movedCount, prunedCount: moved.prunedCount })
        }
        return { toDay, movedCount, prunedCount, changedDays, url: dailyNoteUrl(toDay) }
      })
    }),
    define('delete_daily_note_task', DeleteInput, (book, { day, task, expectedRevision }) => book.edit([day], pages => {
      checkRevision(book, day, pages[day], expectedRevision)
      const target = selectDailyNoteTask(parseDailyNoteTasks(pages[day]), task)
      pages[day] = cutDailyNoteTask(pages[day], target).remaining
      return { deleted: true, day, url: dailyNoteUrl(day) }
    }))
  ]
}
