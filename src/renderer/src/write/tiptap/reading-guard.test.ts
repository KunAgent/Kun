// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { undoDepth } from '@tiptap/pm/history'
import { afterEach, expect, it, vi } from 'vitest'
import { parseWorkDocument } from '../markdown/document-codec'
import { buildWriteRichExtensions } from './markdown-manager'
import { applyExternalMarkdownToEditor } from './markdown-sync'
import { readingGuard } from './reading-guard'
import { appendRichAnswer, revealRichCitation } from './rich-answer-editor'
import { selectionStateFromEditor } from './rich-selection-state'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy())
  vi.unstubAllGlobals()
})

function mount(source: string, reading = true) {
  const { doc, ctx } = parseWorkDocument(source)
  const editor = new Editor({
    editable: !reading,
    extensions: buildWriteRichExtensions({ extra: [readingGuard(() => reading)] }),
    content: doc
  })
  editors.push(editor)
  return { editor, ctx, setReading(value: boolean) { reading = value; editor.setEditable(!reading, false) } }
}

it('guards node controls, late commands and edits while retaining selection, fold and sync', () => {
  const { editor, setReading } = mount('```python\nprint(1)\n```\n\n> [!note] title\n> hello', false)
  const before = editor.state.doc
  const late = editor.state.tr.insertText('oops', 1)
  const dom = editor.view.dom
  const select = dom.querySelector<HTMLSelectElement>('.write-codeblock-lang')!
  const fold = dom.querySelector<HTMLButtonElement>('.write-codeblock-fold')!
  const title = dom.querySelector<HTMLInputElement>('.write-callout-title')!
  expect(select.disabled).toBe(false)
  setReading(true)
  expect(select.disabled).toBe(true)
  expect(title.readOnly).toBe(true)
  select.value = 'javascript'
  select.dispatchEvent(new Event('change'))
  title.value = 'new'
  title.dispatchEvent(new Event('input'))
  expect(title.value).toBe('title')
  fold.click()
  expect(fold.getAttribute('aria-expanded')).toBe('false')
  editor.view.dispatch(late)
  editor.commands.setTextSelection({ from: 1, to: 6 })
  expect(editor.state.selection.empty).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(undoDepth(editor.state)).toBe(0)
  expect(appendRichAnswer(editor, 'no')).toBeNull()
  setReading(false)
  expect(select.disabled).toBe(false)
  expect(fold.hidden).toBe(true)
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  select.value = 'javascript'
  select.dispatchEvent(new Event('change'))
  expect(editor.state.doc.firstChild?.attrs.language).toBe('javascript')
  setReading(true)
  editor.commands.undo()
  expect(editor.state.doc.firstChild?.attrs.language).toBe('javascript')
  expect(applyExternalMarkdownToEditor(editor, 'disk snapshot')).toBe(true)
  expect(editor.state.doc.textContent).toBe('disk snapshot')
})

it.each([
  ['```py\nprint(1)\n```', 2],
  ['---\ntitle: sample\n---\n\n# heading\n\n~~~py\nprint(1)\n~~~', 8],
  ['    print(1)', 1],
  ['```py\na = 1\nprint(1)\n```', 3]
] as const)('returns the real source line and jumps back into %s', (source, line) => {
  const { editor, ctx } = mount(source)
  let from = 0
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text?.includes('print')) from = pos + node.text.indexOf('print')
  })
  editor.commands.setTextSelection({ from, to: from + 8 })
  expect(selectionStateFromEditor(editor, ctx).ranges[0]).toMatchObject({ text: 'print(1)', startLine: line, endLine: line })
  revealRichCitation(editor, ctx, { kind: 'text', lineStart: line, lineEnd: line })
  expect(editor.view.dom.querySelector('.write-outline-flash')?.textContent).toContain('print(1)')
})

it('reveals the blocks covered by a source range while scrolling only to its start', () => {
  const { editor, ctx } = mount('# Before\n\n## First\nSecond\n\n> Third\n\n# After')
  const jump = vi.fn()
  editor.view.dom.addEventListener('work-source-jump', jump)
  revealRichCitation(editor, ctx, { kind: 'text', lineStart: 3, lineEnd: 6 })
  const blocks = [...editor.view.dom.querySelectorAll('.write-outline-flash')]
  expect(blocks.map((node) => node.textContent)).toEqual(['First', 'Second', 'Third'])
  expect(jump).toHaveBeenCalledOnce()
})

it('isolates the append from preceding edits, selection, and later edits', () => {
  const { editor } = mount('Draft', false)
  editor.view.dispatch(editor.state.tr.insertText('!', 6))
  editor.commands.setTextSelection({ from: 1, to: 4 })
  const before = editor.state.doc
  const undo = appendRichAnswer(editor, '**Conclusion**\n\nSource: `draft.md · L2`')
  expect(editor.state.doc.textContent).toBe('Draft!ConclusionSource: draft.md · L2')
  expect(undo?.()).toBe(true)
  expect(editor.state.doc.eq(before)).toBe(true)
  expect(undo?.()).toBe(false)
  const stale = appendRichAnswer(editor, 'Next')
  editor.view.dispatch(editor.state.tr.insertText('Later ', 1))
  expect(stale?.()).toBe(false)
  expect(editor.state.doc.textContent).toBe('Later Draft!Next')
})

it('preserves the focused callout title and caret when editing resumes', () => {
  const { editor, setReading } = mount('> [!note] title\n> body')
  const dom = editor.view.dom
  document.body.append(dom)
  try {
    setReading(false)
    const title = dom.querySelector<HTMLInputElement>('.write-callout-title')!
    title.focus()
    title.value = 'new title'
    title.setSelectionRange(3, 3)
    title.dispatchEvent(new Event('input'))
    expect(title.value).toBe('new title')
    expect(title.selectionStart).toBe(3)
    expect(editor.state.doc.firstChild?.attrs.title).toBe('new title')
    setReading(true)
    expect(title.readOnly).toBe(true)
    expect(title.value).toBe('new title')
  } finally { dom.remove() }
})
