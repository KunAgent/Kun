import { randomUUID } from 'node:crypto'
import { orderedTodoItems, validateTodoFields, type LocalTodoItem, type TodoFields } from '@kun/remote-protocol'
import { dailyNoteAttachmentLine } from '../../../kun/src/contracts/daily-notes-attachments'
import {
  parseDailyNoteTasks,
  formatTaskMeta,
  protectedTodoTitle,
  protectedTodoNote,
  type DailyNoteTask
} from '../../../kun/src/contracts/daily-notes-markdown'

export type Rows = Record<string, LocalTodoItem>
export type PageText = Record<string, string>
interface Block {
  day: string
  task: DailyNoteTask
  fields: LocalTodoItem
  end: number
  raw: string
}
export interface Projection {
  pages: PageText
  rows: Rows
  blocks: Map<string, Block>
  privateIds: Set<string>
  omitted: number
}
const reserved = /(?:kun:\/\/|<!--kun:todo=|!\[[^\]]*\]\(|`{3,}|~{3,})/i

function fencedLines(text: string) {
  const fenced = new Set<number>()
  let open = ''
  for (const [line, s] of text.split(/\r?\n/).entries()) {
    const match = /^\s*(`{3,}|~{3,})/.exec(s)
    if (open || match) fenced.add(line)
    if (!match) continue
    if (!open) open = match[1]
    else if (match[1][0] === open[0] && match[1].length >= open.length && !s.slice(match[0].length).trim())
      open = ''
  }
  return fenced
}
function allowed(task: DailyNoteTask, markdown: string, unsafe: Set<number>) {
  if (
    unsafe.has(task.line) ||
    !task.text ||
    reserved.test(task.text) ||
    task.notes.some((n) => reserved.test(n))
  )
    return false
  const continuations = markdown.slice(task.end, task.blockEnd).split(/\r?\n/).slice(1)
  return continuations.every(
    (line) => /^ */.exec(line)![0].length === task.indent + 2 && !/^\s*(?:[-+*]\s+\[|\t)/.test(line)
  )
}

export function projectMarkdown(input: PageText, previous: Rows = {}, uuid = randomUUID): Projection {
  const pages = { ...input },
    rows: Rows = {},
    blocks = new Map<string, Block>(),
    privateIds = new Set<string>()
  let omitted = 0
  const allIds = new Set<string>()
  for (const [day, original] of Object.entries(input)) {
    let text = original
    const unsafe = fencedLines(text)
    for (const task of parseDailyNoteTasks(text).reverse()) {
      if (task.taskId || !allowed(task, text, unsafe)) continue
      const point = task.bodyFrom
      text = text.slice(0, point) + ' <!--kun:todo=' + uuid() + '-->' + text.slice(point)
    }
    pages[day] = text
    const ids = new Map<number, string>()
    const siblings = new Map<string, LocalTodoItem[]>()
    for (const task of parseDailyNoteTasks(text)) {
      if (task.taskId) {
        if (allIds.has(task.taskId)) throw Error('duplicate_todo_id')
        allIds.add(task.taskId)
      }
      const parent = task.parentLine === null ? null : ids.get(task.parentLine)
      if (!task.taskId || parent === undefined || !allowed(task, text, unsafe)) {
        if (task.taskId) privateIds.add(task.taskId)
        omitted++
        continue
      }
      const id = task.taskId
      const attachmentIds = task.attachmentIds ? [...new Set(task.attachmentIds)] : []
      const previousAttachments = previous[id]?.attachments
      const item: LocalTodoItem = {
        taskId: id,
        title: task.text,
        done: task.done,
        notes: task.notes,
        day,
        parentId: parent,
        quadrant: task.quadrant,
        orderKey: previous[id]?.orderKey ?? '1024',
        ...(attachmentIds.length || previousAttachments?.length ? { attachments: attachmentIds } : {})
      }
      const { taskId: unused, ...fields } = item
      try {
        validateTodoFields(fields, true)
      } catch {
        privateIds.add(id)
        omitted++
        continue
      }
      ids.set(task.line, id)
      const group = siblings.get(parent ?? '') || []
      group.push(item)
      siblings.set(parent ?? '', group)
      rows[id] = item
      const eol = text.slice(task.blockEnd).match(/^\r?\n/)?.[0] ?? ''
      const end = task.blockEnd + eol.length
      blocks.set(id, { day, task, fields: item, end, raw: text.slice(task.lineFrom, end) })
    }
    for (const group of siblings.values()) {
      let last = 0n,
        priorId = ''
      for (const [n, item] of group.entries()) {
        const old = previous[item.taskId]
        if (
          old?.day === day &&
          old.parentId === item.parentId &&
          (BigInt(old.orderKey) > last || (BigInt(old.orderKey) === last && priorId < item.taskId))
        ) {
          last = BigInt(old.orderKey)
          priorId = item.taskId
          continue
        }
        const next = group
          .slice(n + 1)
          .map((i) => previous[i.taskId])
          .find((i) => i?.day === day && i.parentId === item.parentId && BigInt(i.orderKey) > last + 1n)
        last = next ? (last + BigInt(next.orderKey)) / 2n : last + 1024n
        if (last > 9223372036854775807n) {
          group.forEach((v, i) => {
            v.orderKey = String((i + 1) * 1024)
          })
          break
        }
        item.orderKey = String(last)
        priorId = item.taskId
      }
    }
  }
  return { pages, rows, blocks, privateIds, omitted }
}

function renderBlock(item: LocalTodoItem, depth: number, original: Block | undefined, eol: string) {
  const old = original?.fields,
    indent = depth * 2
  const resolvedAttachments = item.attachments !== undefined ? item.attachments : (original?.task.attachmentIds ?? [])
  if (
    original &&
    old &&
    original.task.indent === indent &&
    old.title === item.title &&
    old.done === item.done &&
    old.quadrant === item.quadrant &&
    JSON.stringify(old.notes) === JSON.stringify(item.notes) &&
    JSON.stringify(old.attachments ?? []) === JSON.stringify(resolvedAttachments)
  )
    return original.raw
  const link = original?.task.link
  const title = protectedTodoTitle(item.title)
  const prefix = original?.raw.match(/^\s*([-+*])\s+\[/)?.[1] ?? '-'
  const line =
    ' '.repeat(indent) +
    prefix +
    ' [' +
    (item.done ? 'x' : ' ') +
    '] <!--kun:todo=' +
    item.taskId +
    '--> ' +
    title +
    formatTaskMeta(link ? { label: link.label, url: link.url } : null, item.quadrant)
  const ending = original ? (original.raw.match(/\r?\n$/)?.[0] ?? '') : eol
  const pad = ' '.repeat(indent + 2)
  const attachmentLines = resolvedAttachments.map(id => pad + dailyNoteAttachmentLine(id))
  return [line, ...item.notes.map(n => pad + protectedTodoNote(n)), ...attachmentLines].join(eol) + ending
}

export function renderMarkdown(projection: Projection, desired: Rows): PageText {
  const result: PageText = {}
  const days = new Set([...Object.keys(projection.pages), ...Object.values(desired).map((t) => t.day)])
  for (const day of days) {
    const source = projection.pages[day] ?? '',
      eol = source.includes('\r\n') ? '\r\n' : '\n'
    const todo = orderedTodoItems(desired, day).filter((r) => !projection.privateIds.has(r.item.taskId))
    const blocks = [...projection.blocks.values()]
      .filter((b) => b.day === day)
      .sort((a, b) => a.task.lineFrom - b.task.lineFrom)
    let out = '',
      pos = 0,
      n = 0
    const add = () => {
      const { item, depth } = todo[n++]
      if (out && !out.endsWith('\n')) out += eol
      out += renderBlock(item, depth, projection.blocks.get(item.taskId), eol)
    }
    for (const block of blocks) {
      out += source.slice(pos, block.task.lineFrom)
      const slot = todo.findIndex((r, i) => i >= n && r.item.taskId === block.fields.taskId)
      if (slot >= n) while (n <= slot) add()
      pos = block.end
    }
    out += source.slice(pos)
    while (n < todo.length) add()
    result[day] = out
  }
  return result
}
export function patchBetween(old: LocalTodoItem, next: LocalTodoItem): Partial<TodoFields> {
  const patch: Record<string, unknown> = {}
  for (const key of ['title', 'done', 'day', 'notes', 'quadrant', 'parentId', 'orderKey'] as const)
    if (JSON.stringify(old[key]) !== JSON.stringify(next[key])) patch[key] = next[key]
  const oldAttachments = old.attachments ?? []
  const nextAttachments = next.attachments ?? []
  if (JSON.stringify(oldAttachments) !== JSON.stringify(nextAttachments)) patch.attachments = nextAttachments
  return patch
}
