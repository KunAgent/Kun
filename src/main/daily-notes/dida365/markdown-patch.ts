import { randomUUID } from 'node:crypto'
import { appendDailyNoteBlock } from '../../../../kun/src/contracts/daily-note-outline'
import { readDailyNoteAttachmentId } from '../../../../kun/src/contracts/daily-notes-attachments'
import {
  formatTaskMeta,
  parseDailyNoteTasks,
  protectedTodoNote,
  protectedTodoTitle,
  type DailyNoteQuadrant,
  type DailyNoteTask
} from '../../../../kun/src/contracts/daily-notes-markdown'
import {
  dailyNoteTaskIdChange,
  resolveDailyNotesTaskListId,
  resolveDailyNotesTaskTagIds,
  type DailyNotesOrganizationSnapshot
} from '../../../shared/daily-notes-organization'

const RESERVED = /(?:kun:\/\/|<!--kun:todo=|!\[[^\]]*\]\(|`{3,}|~{3,})/i

export type LocalSubtaskRecord = {
  taskId: string | null
  line: number
  title: string
  done: boolean
  raw: string
  extraSubtree: string
}

export type LocalRootTaskRecord = {
  day: string
  line: number
  taskId: string | null
  title: string
  done: boolean
  quadrant: DailyNoteQuadrant | null
  notes: string[]
  listId: string | null
  tagNames: string[]
  subtasks: LocalSubtaskRecord[]
  deepSubtaskCount: number
  hasKunLink: boolean
  rawTask: DailyNoteTask
}

function fencedLines(text: string): Set<number> {
  const fenced = new Set<number>()
  let open = ''
  for (const [line, source] of text.split(/\r?\n/).entries()) {
    const match = /^\s*(`{3,}|~{3,})/.exec(source)
    if (open || match) fenced.add(line)
    if (!match) continue
    if (!open) open = match[1]!
    else if (
      match[1]![0] === open[0] &&
      match[1]!.length >= open.length &&
      !source.slice(match[0].length).trim()
    ) {
      open = ''
    }
  }
  return fenced
}

export function isTaskEligibleForDidaSync(
  task: DailyNoteTask,
  markdown: string,
  unsafe: ReadonlySet<number>
): boolean {
  if (unsafe.has(task.line) || !task.text.trim() || RESERVED.test(task.text)) return false
  if (task.notes.some(line => RESERVED.test(line))) return false
  const continuations = markdown.slice(task.end, task.blockEnd).split(/\r?\n/).slice(1)
  return continuations.every(line => !/^\t/.test(line))
}

export function extractLocalTasksFromPages(
  pages: Readonly<Record<string, string>>,
  organization: DailyNotesOrganizationSnapshot
): { tasks: LocalRootTaskRecord[]; omittedCount: number } {
  const tagNameById = new Map(organization.tags.map(tag => [tag.id, tag.name]))
  const tasks: LocalRootTaskRecord[] = []
  let omittedCount = 0

  for (const [day, markdown] of Object.entries(pages)) {
    if (!markdown.trim()) continue
    const unsafe = fencedLines(markdown)
    const parsed = parseDailyNoteTasks(markdown)
    const byParent = new Map<number, DailyNoteTask[]>()
    for (const item of parsed) {
      if (item.parentLine === null) continue
      const list = byParent.get(item.parentLine) ?? []
      list.push(item)
      byParent.set(item.parentLine, list)
    }

    for (const root of parsed) {
      if (root.parentLine !== null) continue
      if (!isTaskEligibleForDidaSync(root, markdown, unsafe)) {
        omittedCount += 1
        continue
      }
      const directChildren = byParent.get(root.line) ?? []
      let deepSubtaskCount = 0
      const countDescendants = (line: number): number => {
        const kids = byParent.get(line) ?? []
        let total = kids.length
        for (const kid of kids) total += countDescendants(kid.line)
        return total
      }

      const subtasks: LocalSubtaskRecord[] = directChildren
        .filter(child => !unsafe.has(child.line) && child.text.trim().length > 0)
        .map(child => {
          deepSubtaskCount += countDescendants(child.line)
          const extraSubtree = child.subtreeEnd > child.end
            ? markdown.slice(child.end, child.subtreeEnd)
            : ''
          return {
            taskId: child.taskId ?? null,
            line: child.line,
            title: child.text,
            done: child.done,
            raw: markdown.slice(child.lineFrom, child.subtreeEnd),
            extraSubtree
          }
        })
      omittedCount += deepSubtaskCount

      const resolvedListId = root.taskId
        ? resolveDailyNotesTaskListId(organization, root.taskId)
        : 'inbox'
      const listId = resolvedListId === 'inbox' ? null : resolvedListId
      const tagIds = root.taskId ? resolveDailyNotesTaskTagIds(organization, root.taskId) : []
      const tagNames = tagIds
        .map(id => tagNameById.get(id))
        .filter((name): name is string => Boolean(name))

      tasks.push({
        day,
        line: root.line,
        taskId: root.taskId ?? null,
        title: root.text,
        done: root.done,
        quadrant: root.quadrant,
        notes: root.notes,
        listId,
        tagNames,
        subtasks,
        deepSubtaskCount,
        hasKunLink: Boolean(root.link),
        rawTask: root
      })
    }
  }

  return { tasks, omittedCount }
}

/**
 * Assigns stable `<!--kun:todo=uuid-->` IDs to eligible root tasks (and their
 * first-level subtasks) that do not yet have one, without altering surrounding prose.
 */
export function ensureTaskIdsInMarkdown(
  markdown: string,
  targetLines: ReadonlySet<number>,
  createId: () => string = randomUUID
): { markdown: string; assignedByLine: Map<number, string> } {
  const parsed = parseDailyNoteTasks(markdown)
  const assignedByLine = new Map<number, string>()
  const sorted = parsed
    .filter(task => targetLines.has(task.line) && !task.taskId)
    .sort((a, b) => b.lineFrom - a.lineFrom)

  let next = markdown
  for (const task of sorted) {
    const id = createId()
    const change = dailyNoteTaskIdChange(
      next,
      { lineFrom: task.lineFrom, end: task.end, bodyFrom: task.bodyFrom },
      id
    )
    if (!change) continue
    next = next.slice(0, change.from) + change.insert + next.slice(change.to)
    assignedByLine.set(task.line, id)
  }
  return { markdown: next, assignedByLine }
}

export type TaskBlockRenderInput = {
  taskId: string
  title: string
  done: boolean
  quadrant: DailyNoteQuadrant | null
  notes: string[]
  subtasks: Array<{ taskId: string; title: string; done: boolean }>
  preserveSubtasks?: boolean
}

function collectPreservedAttachmentLines(markdown: string, task: DailyNoteTask): string[] {
  if (task.blockEnd <= task.end) return []
  return markdown
    .slice(task.end, task.blockEnd)
    .split(/\r?\n/)
    .slice(1)
    .filter(line => readDailyNoteAttachmentId(line) !== null)
}

function renderTaskBlock(
  input: TaskBlockRenderInput,
  existing: { markdown: string; task: DailyNoteTask } | null,
  eol: string
): string {
  const indent = existing?.task.indent ?? 0
  const prefix = existing
    ? (existing.markdown.slice(existing.task.lineFrom, existing.task.end).match(/^\s*([-+*])\s+\[/)?.[1] ?? '-')
    : '-'
  const link = existing?.task.link
    ? { label: existing.task.link.label, url: existing.task.link.url }
    : null
  const header =
    `${' '.repeat(indent)}${prefix} [${input.done ? 'x' : ' '}] ` +
    `<!--kun:todo=${input.taskId}--> ${protectedTodoTitle(input.title)}` +
    formatTaskMeta(link, input.quadrant)

  const pad = ' '.repeat(indent + 2)
  const noteLines = input.notes.map(line => pad + protectedTodoNote(line))
  const attachmentLines = existing ? collectPreservedAttachmentLines(existing.markdown, existing.task) : []

  let childLines: string[] = []
  if (input.preserveSubtasks && existing && existing.task.subtreeEnd > existing.task.blockEnd) {
    const fullAfterBlock = existing.markdown.slice(existing.task.blockEnd, existing.task.subtreeEnd)
    childLines = fullAfterBlock ? fullAfterBlock.replace(/^\r?\n/, '').split(/\r?\n/) : []
  } else {
    const existingChildrenById = new Map<string, DailyNoteTask>()
    const existingChildrenByTitle = new Map<string, DailyNoteTask>()
    if (existing) {
      for (const candidate of parseDailyNoteTasks(existing.markdown)) {
        if (candidate.parentLine !== existing.task.line) continue
        if (candidate.taskId) existingChildrenById.set(candidate.taskId, candidate)
        const key = candidate.text.trim().toLocaleLowerCase()
        if (!existingChildrenByTitle.has(key)) existingChildrenByTitle.set(key, candidate)
      }
    }
    for (const sub of input.subtasks) {
      const prior = existingChildrenById.get(sub.taskId) ?? existingChildrenByTitle.get(sub.title.trim().toLocaleLowerCase())
      const subLink = prior?.link ? { label: prior.link.label, url: prior.link.url } : null
      const subQuadrant = prior?.quadrant ?? null
      const subHeader =
        `${pad}- [${sub.done ? 'x' : ' '}] <!--kun:todo=${sub.taskId}--> ` +
        `${protectedTodoTitle(sub.title)}${formatTaskMeta(subLink, subQuadrant)}`
      childLines.push(subHeader)
      if (prior && prior.subtreeEnd > prior.end && existing) {
        const extra = existing.markdown.slice(prior.end, prior.subtreeEnd).replace(/^\r?\n/, '')
        if (extra) childLines.push(...extra.split(/\r?\n/))
      }
    }
  }

  return [header, ...noteLines, ...attachmentLines, ...childLines].join(eol)
}

/**
 * Surgically updates an existing root task block by `taskId`, or appends a new
 * block cleanly outside code fences. Preserves surrounding prose, `kun://` links,
 * attachment lines, and any nested 2nd-level descendants.
 */
export function upsertTaskBlockInMarkdown(
  markdown: string,
  input: TaskBlockRenderInput,
  preservedFromOtherDay?: { markdown: string; task: DailyNoteTask } | null
): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const tasks = parseDailyNoteTasks(markdown)
  const existingTask = tasks.find(task => task.parentLine === null && task.taskId === input.taskId)
  if (existingTask) {
    const block = renderTaskBlock(input, { markdown, task: existingTask }, eol)
    return markdown.slice(0, existingTask.lineFrom) + block + markdown.slice(existingTask.subtreeEnd)
  }
  const block = renderTaskBlock(input, preservedFromOtherDay ?? null, eol)
  return appendDailyNoteBlock(markdown, block)
}

export function removeTaskBlockFromMarkdown(
  markdown: string,
  taskId: string
): { markdown: string; removedBlock: string | null; removedTask: DailyNoteTask | null } {
  const tasks = parseDailyNoteTasks(markdown)
  const target = tasks.find(task => task.parentLine === null && task.taskId === taskId)
  if (!target) return { markdown, removedBlock: null, removedTask: null }
  const removedBlock = markdown.slice(target.lineFrom, target.subtreeEnd)
  let start = target.lineFrom
  let end = target.subtreeEnd
  if (markdown.startsWith('\r\n', end)) end += 2
  else if (markdown[end] === '\n') end += 1
  else if (start > 0 && markdown[start - 1] === '\n') {
    start -= markdown[start - 2] === '\r' ? 2 : 1
  }
  return {
    markdown: markdown.slice(0, start) + markdown.slice(end),
    removedBlock,
    removedTask: target
  }
}
