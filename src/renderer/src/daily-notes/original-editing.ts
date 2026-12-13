import { ensureSyntaxTree } from '@codemirror/language'
import { EditorSelection, StateEffect, StateField, type EditorState, type TransactionSpec } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { readDailyNoteAttachmentId } from '../../../../kun/src/contracts/daily-notes-attachments'
import { parseTasks, type NoteTask } from './tasks'

const BULLET = /^([ \t]*[-+*])([ \t]+)(\S.*)$/
const RESERVED = /<!--\s*kun:/i
const BLOCK = /^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock|Blockquote|Table.*|LinkReference|HorizontalRule|SetextHeading.*)$/
const HEADING = /^(#{1,6})(?:[ \t]+|$)/

function protectedBlock(state: EditorState, from: number, to: number, allowHeading = false, allowContinuation = false): boolean {
  const tree = ensureSyntaxTree(state, to, 30)
  if (!tree) return true
  let blocked = false
  tree.iterate({ from, to, enter(node) {
    if (node.from >= to || node.to <= from) return
    if (BLOCK.test(node.name) || (!allowHeading && /^ATXHeading/.test(node.name)) ||
      (node.name === 'Paragraph' && (node.from < from || (!allowContinuation && node.to > to)))) blocked = true
  } })
  return blocked
}

export function taskConversionLine(state: EditorState) {
  const { doc, selection } = state
  if (selection.ranges.length !== 1) return null
  const { from, to } = selection.main
  const line = doc.lineAt(from)
  if (to > line.to || !line.text.trim() || RESERVED.test(line.text) || readDailyNoteAttachmentId(line.text)) return null
  const trimmed = line.text.trimStart()
  if (/^(?:#{1,6}(?:\s|$)|>|\d{1,9}[.)](?:\s|$)|[-+*](?:\s*\[[ xX]\]|\s*$))/.test(trimmed)) return null
  // Adding a checkbox to an existing bullet preserves its continuation.
  if (protectedBlock(state, line.from, line.to, false, BULLET.test(line.text))) return null
  return line
}

type Conversion = { from: number; original: string; converted: string; subtree: string }
const recordConversion = StateEffect.define<Conversion | null>()

export const originalConversion = StateField.define<Conversion | null>({
  create: () => null,
  update(previous, transaction) {
    for (const effect of transaction.effects) if (effect.is(recordConversion)) return effect.value
    if (!previous || !transaction.docChanged) return previous
    const from = transaction.changes.mapPos(previous.from, 1)
    const line = transaction.newDoc.lineAt(from)
    // Completion is safe to undo with conversion; title edits or new children and attachments are not.
    const normalized = line.text.replace(/^([ \t]*[-+*][ \t]+\[)[xX](\])/, '$1 $2')
    if (line.from !== from || normalized !== previous.converted) return null
    const task = parseTasks(transaction.newDoc.toString()).find(item => item.lineFrom === from)
    if (!task || transaction.newDoc.sliceString(line.to, task.subtreeEnd) !== previous.subtree) return null
    return { ...previous, from }
  }
})

export function convertSelectedNoteLine(view: EditorView, id: () => string = () => crypto.randomUUID()): boolean {
  if (view.composing) return false
  const line = taskConversionLine(view.state)
  if (!line) return false
  const bullet = BULLET.exec(line.text)
  const indent = /^[ \t]*/.exec(line.text)![0]
  const marker = bullet ? bullet[1] + bullet[2] : indent + '- '
  const body = bullet ? bullet[3] : line.text.slice(indent.length)
  const provisional = `${marker}[ ] ${body}`
  const parsed = parseTasks(provisional)[0]
  if (!parsed) return false
  // Store a stable identity up front so account saves don't rewrite the converted row.
  // Suffixes that look like task metadata are literal text in the original note.
  const literal = parsed.quadrant || parsed.link ? ' <!--kun:literal-->' : ''
  const converted = `${marker}[ ] <!--kun:todo=${id()}--> ${body.trimEnd()}${literal}${body.slice(body.trimEnd().length)}`
  const anchor = line.from + converted.trimEnd().length - literal.length
  const nextDoc = view.state.doc.replace(line.from, line.to, view.state.toText(converted))
  const task = parseTasks(nextDoc.toString()).find(item => item.lineFrom === line.from)
  if (!task) return false
  const subtree = nextDoc.sliceString(line.from + converted.length, task.subtreeEnd)
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: converted },
    selection: { anchor }, scrollIntoView: true, userEvent: 'input.task.convert',
    effects: recordConversion.of({ from: line.from, original: line.text, converted, subtree }),
    annotations: isolateHistory.of('full')
  })
  view.focus()
  return true
}

export function undoNoteConversion(view: EditorView): boolean {
  const conversion = view.state.field(originalConversion, false)
  if (!conversion) return false
  const line = view.state.doc.lineAt(conversion.from)
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: conversion.original },
    selection: { anchor: line.from + conversion.original.length }, scrollIntoView: true,
    effects: recordConversion.of(null), userEvent: 'input.task.restore', annotations: isolateHistory.of('full')
  })
  view.focus()
  return true
}

export type NoteFormat = 'bold' | 'italic' | 'link' | 'bullet' | 'quote' | 'paragraph' | 'h1' | 'h2' | 'h3'

export function noteFormatChange(state: EditorState, format: NoteFormat, url = ''): TransactionSpec | null {
  if (state.selection.ranges.length !== 1) return null
  const { from, to } = state.selection.main
  const line = state.doc.lineAt(from)
  if (to > line.to || readDailyNoteAttachmentId(line.text)) return null
  const task = parseTasks(line.text)[0]
  if (line.length && protectedBlock(state, line.from, line.to, true, Boolean(task) || BULLET.test(line.text))) return null
  const heading = HEADING.exec(line.text.trimStart())
  const bullet = BULLET.exec(line.text)
  const indent = /^[ \t]*/.exec(line.text)![0].length
  if (format === 'bold' || format === 'italic' || format === 'link') {
    if (!task && RESERVED.test(line.text)) return null
    const floor = line.from + (task ? task.bodyFrom + (/^[ \t]*/.exec(line.text.slice(task.bodyFrom))?.[0].length ?? 0) : heading ? indent + heading[0].length : bullet ? bullet[1].length + bullet[2].length : indent)
    const literal = task?.taskId && line.text.slice(task.bodyFrom, task.metaFrom).endsWith(' <!--kun:literal-->')
    const ceiling = task ? line.from + task.metaFrom - (literal ? ' <!--kun:literal-->'.length : 0) : line.to
    if (from < floor || to > ceiling) return null
    const selected = state.sliceDoc(from, to)
    let before = format === 'bold' ? '**' : '*'
    let after = before
    if (format === 'link') {
      // Only ordinary web links are accepted by this UI; Markdown delimiters stay encoded.
      try {
        const parsed = new URL(url.trim())
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
        before = '['
        after = `](${parsed.href.replace(/[()]/g, char => char === '(' ? '%28' : '%29')})`
      } catch { return null }
    }
    const insert = before + (format === 'link' ? selected.replace(/[\\[\]]/g, '\\$&') : selected) + after
    return { changes: { from, to, insert }, selection: EditorSelection.range(from + before.length, from + insert.length - after.length) }
  }
  if (task || RESERVED.test(line.text) || /^\d{1,9}[.)]\s/.test(line.text.trimStart())) return null
  if ((bullet && format !== 'bullet') || (heading && (format === 'bullet' || format === 'quote'))) return null
  const prefix = format === 'bullet' ? (bullet ? '' : '- ') : format === 'quote' ? '> ' : format === 'paragraph' ? '' : '#'.repeat(Number(format[1])) + ' '
  const start = line.from + indent
  const end = start + (heading ? heading[0].length : bullet ? bullet[1].length + bullet[2].length - indent : 0)
  return { changes: { from: start, to: end, insert: prefix } }
}

export function literalTitleStart(task: NoteTask, text: string): number | null {
  const token = ' <!--kun:literal-->'
  return task.taskId && text.slice(task.bodyFrom - task.lineFrom, task.metaFrom - task.lineFrom).endsWith(token)
    ? task.metaFrom - token.length : null
}
