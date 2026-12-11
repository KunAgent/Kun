import { parseDailyNoteTasks, type DailyNoteTask } from './daily-notes-markdown.js'
import { readDailyNoteAttachmentId } from './daily-notes-attachments.js'

type Side = 'source' | 'destination'
type OutlineLine = {
  raw: string
  text: string
  parent?: OutlineLine
  indent: number
  task?: DailyNoteTask
  rootIndent: number
  side: Side
  source: boolean
  destination: boolean
}

export type DailyNoteSelection = { taskId?: string; linkId?: string; line?: number }

export function selectDailyNoteTask(tasks: DailyNoteTask[], selection: DailyNoteSelection): DailyNoteTask {
  const matches = tasks.filter(task =>
    (selection.taskId === undefined || task.taskId === selection.taskId) &&
    (selection.line === undefined || task.line === selection.line) &&
    (selection.linkId === undefined || (task.link?.kind === 'dispatch' && task.link.linkId === selection.linkId)))
  if (matches.length !== 1) throw new Error('Task not uniquely identified. Read the note again and select its line or taskId.')
  return matches[0]
}

/** Partition the outline in document order. A shared ancestor is a plain label
 * on the other day, so its checkbox, stable identity and attachments exist once. */
export function moveDailyNoteOutline(
  markdown: string,
  destination: string,
  options: { selections?: DailyNoteSelection[]; pruneEmpty?: boolean }
) {
  const tasks = parseDailyNoteTasks(markdown)
  const byLine = new Map(tasks.map(task => [task.line, task]))
  const selected = options.selections && new Set(options.selections.map(key => selectDailyNoteTask(tasks, key).line))
  const lines: OutlineLine[] = []
  const lists: OutlineLine[] = []
  const headings: { level: number; line: OutlineLine; container?: OutlineLine }[] = []
  let fence: { marker: string; parent?: OutlineLine } | undefined
  let movedCount = 0
  let prunedCount = 0

  const rows = (markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(raw => {
    const text = raw.replace(/\r?\n$/, '')
    return { raw, text, indent: /^\s*/.exec(text)![0].length }
  })
  for (const [index, { raw, text, indent }] of rows.entries()) {
    let next = index + 1
    if (text.trim()) while (next < rows.length && !rows[next].text.trim()) next++
    const hasChildren = Boolean(text.trim() && next < rows.length && rows[next].indent > indent)
    const marker = /^\s*(`{3,}|~{3,})/.exec(text)?.[1]
    const inCode = Boolean(fence || marker)
    const task = inCode ? undefined : byLine.get(lines.length)
    const heading = !inCode && /^ {0,3}(#{1,6})(?:\s|$)/.exec(text)
    if (!fence && text.trim()) {
      while (lists.length && lists[lists.length - 1].indent >= indent) lists.pop()
      while (headings.length) {
        const section = headings[headings.length - 1]
        const outsideList = section.container && !lists.includes(section.container)
        const nextSection = heading && section.container === lists.at(-1) && section.level >= heading[1].length
        if (!outsideList && !nextSection) break
        headings.pop()
      }
    }
    const container = lists.at(-1), section = headings.at(-1)
    const outlineParent = section && section.container === container ? section.line : container
    const parent = fence ? fence.parent : outlineParent
    let side: Side = parent?.side ?? 'source'
    let prune = false
    if (task) {
      const bare = !task.done && /^\s*[-+*]\s+\[ \]\s*$/.test(text) && !hasChildren
      prune = !selected && Boolean(options.pruneEmpty) && bare
      const move = selected ? selected.has(task.line) || side === 'destination' : !bare && !task.done
      side = move ? 'destination' : 'source'
      if (move) movedCount++
      if (prune) prunedCount++
    }
    const line: OutlineLine = { raw, text, parent, indent, task, side, rootIndent: parent?.rootIndent ?? indent,
      source: !prune && side === 'source', destination: !prune && side === 'destination' }
    lines.push(line)
    if (fence) {
      if (marker && marker[0] === fence.marker[0] && marker.length >= fence.marker.length && text.trim() === marker) fence = undefined
    } else if (marker) {
      fence = { marker, parent }
    } else if (heading) {
      headings.push({ level: heading[1].length, line, container })
    } else if (hasChildren || /^\s*(?:[-*+]|\d+[.)])\s+/.test(text)) {
      lists.push(line)
    }
  }
  if (movedCount === 0 && prunedCount === 0) {
    return { nextFrom: markdown, nextTo: destination, movedCount, prunedCount }
  }
  for (let index = lines.length - 1; index >= 0; index--) {
    const { parent, source, destination: moved } = lines[index]
    if (parent && lines[index].text.trim()) {
      parent.source ||= source
      parent.destination ||= moved
    }
  }
  function render(side: Side): string {
    return lines.filter(line => line[side]).map(line => {
      const strip = side === 'destination' ? Math.min(line.rootIndent, line.indent) : 0
      if (!line.task || line.side === side) return line.raw.slice(strip)
      const label = (line.task.text || line.task.link?.label || '').replace(/^\[/, '\\[')
      return line.text.slice(strip, line.indent) + '- ' + label + line.raw.slice(line.text.length)
    }).join('')
  }
  const addition = render('destination')
  if (addition.includes('<!--kun:todo=')) {
    const ids = new Set(parseDailyNoteTasks(destination).map(task => task.taskId).filter(Boolean))
    for (const { taskId } of parseDailyNoteTasks(addition)) {
      if (!taskId) continue
      if (ids.has(taskId)) throw new Error('Duplicate daily note task ID. Review both dates before moving these tasks.')
      ids.add(taskId)
    }
  }
  const nextTo = appendDailyNoteBlock(destination, addition)
  return { nextFrom: render('source'), nextTo, movedCount, prunedCount }
}

/** Keep appended tasks outside an unterminated Markdown code fence. */
export function appendDailyNoteBlock(markdown: string, block: string): string {
  if (!block) return markdown
  let fence: { marker: string; at: number } | undefined
  for (const match of markdown.matchAll(/^[ \t]*(`{3,}|~{3,})([^\r\n]*)/gm)) {
    if (!fence) fence = { marker: match[1], at: match.index! }
    else if (match[1][0] === fence.marker[0] && match[1].length >= fence.marker.length && !match[2].trim()) fence = undefined
  }
  const at = fence?.at ?? markdown.length
  const prefix = markdown.slice(0, at)
  const eol = (markdown || block).includes('\r\n') ? '\r\n' : '\n'
  return prefix + (prefix && !prefix.endsWith('\n') ? eol : '') + block +
    (fence && !block.endsWith('\n') ? eol : '') + markdown.slice(at)
}

export function cutDailyNoteTask(markdown: string, task: DailyNoteTask): { remaining: string; block: string } {
  const block = markdown.slice(task.lineFrom, task.subtreeEnd)
  let start = task.lineFrom
  let end = task.subtreeEnd
  if (markdown.startsWith('\r\n', end)) end += 2
  else if (markdown[end] === '\n') end++
  else if (start && markdown[start - 1] === '\n') start -= markdown[start - 2] === '\r' ? 2 : 1
  return { remaining: markdown.slice(0, start) + markdown.slice(end), block }
}

/** Replace direct notes in place. Attachment markers and nested outlines
 * keep their position relative to the surrounding notes. */
export function replaceDailyNoteTaskNotes(markdown: string, task: DailyNoteTask, notes: string[]): string {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const pad = ' '.repeat(task.indent + 2)
  const old = markdown.slice(task.end, task.blockEnd).split(/\r?\n/).slice(1)
  const nextLine = markdown.slice(task.blockEnd).match(/^\r?\n([^\r\n]*)/)?.[1] ?? ''
  const result: string[] = []
  let index = 0
  let insertAt = 0
  let groupIndent: number | undefined
  let fence: string | undefined
  for (const [n, line] of old.entries()) {
    const indent = /^\s*/.exec(line)![0].length
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence || marker) {
      result.push(line)
      if (!fence) fence = marker
      else if (marker && line.trim() === marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined
      continue
    }
    if (groupIndent !== undefined && indent <= groupIndent) groupIndent = undefined
    const following = old[n + 1] ?? nextLine
    if (groupIndent === undefined && /^\s*/.exec(following)![0].length > indent) groupIndent = indent
    if (groupIndent !== undefined || readDailyNoteAttachmentId(line)) result.push(line)
    else {
      if (index < notes.length) result.push(pad + notes[index++])
      insertAt = result.length
    }
  }
  result.splice(insertAt, 0, ...notes.slice(index).map(note => pad + note))
  return markdown.slice(0, task.end) + (result.length ? eol + result.join(eol) : '') + markdown.slice(task.blockEnd)
}
