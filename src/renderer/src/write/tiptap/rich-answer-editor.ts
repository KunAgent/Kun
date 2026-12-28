import type { Editor } from '@tiptap/core'
import { closeHistory, undo } from '@tiptap/pm/history'
import { parseWorkDocument, type WorkDocContext } from '../markdown/document-codec'
import { sanitizeWorkDocContent } from '../markdown/schema-check'
import { revealSourceElement, type AnswerUndo, type TextLocation } from '../work-answer-editor'
import { blockStartLines } from './rich-selection-state'
import { flashQuote } from '../../lib/work-quote-highlight'

export function revealRichCitation(editor: Editor, ctx: WorkDocContext, location: TextLocation): void {
  if (editor.isDestroyed) return
  const doc = editor.state.doc
  const lines = blockStartLines(doc, ctx)
  const end = lines.findIndex((line) => line > location.lineStart)
  const index = Math.max(0, (end < 0 ? lines.length : end) - 1)
  let pos = 0
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize
  const node = editor.view.nodeDOM(pos)
  if (!(node instanceof HTMLElement)) return
  const fold = node.querySelector<HTMLButtonElement>('.write-codeblock-fold[aria-expanded="false"]')
  fold?.click()
  // Rich mode highlights whole blocks; like the source editor, cap the
  // visible feedback and scroll only once, to the start of the range.
  const rest: HTMLElement[] = []
  for (let i = index + 1; i < lines.length && i < index + 100 && lines[i] <= location.lineEnd; i++) {
    pos += doc.child(i - 1).nodeSize
    const block = editor.view.nodeDOM(pos)
    if (block instanceof HTMLElement) rest.push(block)
  }
  revealSourceElement(node, rest)
  if (location.excerpt) flashQuote(node.querySelector('pre') ?? node, location.excerpt, true)
}

export function appendRichAnswer(editor: Editor, markdown: string): AnswerUndo | null {
  if (editor.isDestroyed || !editor.isEditable || !markdown.trim()) return null
  const parsed = parseWorkDocument(markdown)
  // Do not drop a response's YAML or apply it as the destination's metadata.
  if (parsed.ctx.frontmatter) return null
  const content = editor.schema.nodeFromJSON(sanitizeWorkDocContent(parsed.doc, parsed.ctx, editor.schema)).content
  const { state, view } = editor
  const tr = closeHistory(state.tr).insert(state.doc.content.size, content)
  view.dispatch(tr)
  const appended = editor.state.doc
  if (appended === state.doc) return null
  view.dispatch(closeHistory(editor.state.tr))
  const last = view.dom.lastElementChild
  if (last instanceof HTMLElement) revealSourceElement(last)
  return () => !editor.isDestroyed && editor.isEditable && editor.state.doc === appended &&
    undo(editor.state, view.dispatch)
}
