// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { Slice } from '@tiptap/pm/model'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildWriteRichExtensions } from '../markdown-manager'
import { applyExternalMarkdownToEditor } from '../markdown-sync'
import { WritePasteMarkdown } from '../blocks/write-paste'
import { WritePasteImage } from '../paste-image'
import { parseWorkDocument, serializeWorkDocument, serializeWorkDocumentStandalone } from '../../markdown/document-codec'
import { resolveWorkLinkTarget } from '../../work-link'
import { headingLine } from '../../work-headings'
import { collectHeadings } from '../../../components/write/WriteOutlineRail'
import { blockLinkForNode } from '../blocks/block-target'
import { WriteWorkLinks } from './work-links'

let editor: Editor
const path = '/repo/docs/a.md'
const navigation = { getFilePath: () => path, getWorkspaceRoot: () => '/repo', openFile: vi.fn() }
beforeEach(() => {
  editor = new Editor({ extensions: buildWriteRichExtensions({ extra: [WriteWorkLinks.configure({ navigation })] }), content: '<p></p>' })
})
afterEach(() => { editor.destroy() })

it('keeps the label and target separate when typing Markdown', () => {
  editor.commands.insertContent('[引言](intro.md#start')
  const { view } = editor
  const pos = view.state.selection.from
  expect(view.someProp('handleTextInput', fn => fn(view, pos, pos, ')', () => view.state.tr))).toBe(true)
  expect(editor.getText()).toBe('引言')
  expect(editor.getHTML()).toContain('href="intro.md#start"')
})
function paste(text: string, html = '', items: Partial<DataTransferItem>[] = []) {
  const clipboardData = { getData: (type: string) => type === 'text/plain' ? text : type === 'text/html' ? html : '', files: [], items }
  return editor.view.someProp('handlePaste', fn => fn(editor.view, { clipboardData } as unknown as ClipboardEvent, Slice.empty))
}

function typeText(text: string): void {
  const { view } = editor
  for (const char of text) {
    const pos = view.state.selection.from
    if (!view.someProp('handleTextInput', fn => fn(view, pos, pos, char, () => view.state.tr))) {
      view.dispatch(view.state.tr.insertText(char))
    }
  }
}

for (const mode of ['type', 'paste']) {
  it.each([
    ['[page](foo(bar).md)', 'page', 'foo(bar).md'],
    ['[safe](https://example.org/Page_(band))', 'safe', 'https://example.org/Page_(band)'],
    ['[**标题**](chapter.md)', '标题', 'chapter.md'],
    ['[Part\\[1\\]](Part%5B1%5D.md)', 'Part[1]', 'Part%5B1%5D.md'],
    ['[one **two**](a(b(c)).md "note")', 'one two', 'a(b(c)).md'],
    ['[text](chapter\\).md)', 'text', 'chapter).md']
  ])(`${mode} and round-trip %s`, (markdown, label, href) => {
    if (mode === 'paste') expect(paste(markdown)).toBe(true)
    else typeText(markdown)
    expect(editor.getText()).toBe(label)
    const link = editor.view.dom.querySelector('a')
    expect(link?.getAttribute('href')).toBe(href)
    expect(link?.textContent).toBe(label)
    if (markdown.includes('**')) expect(link?.querySelector('strong')).not.toBeNull()
    const serialized = serializeWorkDocumentStandalone(editor.getJSON())
    if (markdown.includes('**')) expect(serialized.trim().replace(/\\([()])/g, '$1')).toBe(markdown)
    const reparsed = parseWorkDocument(serialized).doc.content![0].content!
    expect(reparsed.map((node) => node.text).join('')).toBe(label)
    expect(reparsed.every((node) => node.marks?.some((m) => m.type === 'link' && m.attrs?.href === href))).toBe(true)
    if (markdown.includes('**')) expect(reparsed.some((node) => node.marks?.some((m) => m.type === 'bold'))).toBe(true)
  })
}

it('waits for the outer parenthesis and respects escaped openers and unsafe destinations', () => {
  typeText('See [page](foo(bar)')
  expect(editor.view.dom.querySelector('a')).toBeNull()
  typeText('.md)')
  expect(editor.getText()).toBe('See page')
  expect(editor.view.dom.querySelector('a')?.getAttribute('href')).toBe('foo(bar).md')
  typeText(' \\[no](a.md) [no](javascript:alert(1))')
  expect(editor.view.dom.querySelectorAll('a')).toHaveLength(1)
  expect(paste('[no](javascript:alert(1))')).toBeFalsy()
})

it('uses the Work codec for project image references without copying files and respects other paste owners', () => {
  editor.destroy()
  const onError = vi.fn()
  editor = new Editor({ extensions: buildWriteRichExtensions({ extra: [
    WritePasteImage.configure({ onError }), WriteWorkLinks.configure({ navigation }), WritePasteMarkdown
  ] }), content: '<p></p>' })
  const source = '![cover](images/cover.png)'
  expect(paste(source)).toBe(true)
  expect(editor.getJSON().content?.[0].content?.[0]).toMatchObject({ type: 'image', attrs: { src: 'images/cover.png', alt: 'cover' } })
  expect(serializeWorkDocumentStandalone(editor.getJSON()).trim()).toBe(source)
  expect(onError).not.toHaveBeenCalled()
  expect(paste(source, '<p>rich text</p>')).toBeFalsy()
  expect(paste('![x](javascript:alert(1))')).toBeFalsy()
  expect(paste(source, '', [{ kind: 'file', type: 'image/png' }])).toBe(true)
  expect(onError).toHaveBeenCalledOnce()
  expect(editor.getJSON().content?.[0].content).toHaveLength(1)
  editor.commands.setContent('<pre><code>literal</code></pre>')
  editor.commands.setTextSelection(2)
  expect(paste(source)).toBeFalsy()
  expect(paste('[test](a.md)')).toBeFalsy()
  editor.setEditable(false)
  expect(paste(source)).toBeFalsy()
})

it.each(['', '---\ntitle: Original\n---\n\nBody'])('preserves pasted YAML as source without replacing the host properties: %s', (host) => {
  editor.destroy()
  const { doc, ctx } = parseWorkDocument(host)
  editor = new Editor({ extensions: buildWriteRichExtensions({ extra: [WritePasteMarkdown] }), content: doc })
  editor.commands.focus('end')
  const yaml = '---\ntitle: Sample\nmeta:\n  tags: [one, two] # keep\n---'
  const source = `${yaml}\n\n![cover](img.png)`
  expect(paste(source)).toBe(true)
  expect(editor.view.dom.querySelector('.write-raw-preview-plain')?.textContent).toBe(yaml)
  expect(editor.getJSON().content?.some((b) => b.content?.some((n) => n.type === 'image'))).toBe(true)
  const serialized = serializeWorkDocument(editor.getJSON(), ctx)
  expect(serialized).toContain(source)
  expect(serialized.startsWith(host)).toBe(true)
  expect(parseWorkDocument(serialized).ctx.frontmatter).toBe(host ? ctx.frontmatter : `${yaml}\n`)
})

it('only handles standalone Markdown links in editable text', () => {
  expect(paste('![picture](a.png)')).toBeFalsy()
  expect(paste('see [chapter](a.md)')).toBeFalsy()
  expect(paste('[chapter](a.md#L12)')).toBe(true)
  expect(editor.getText()).toBe('chapter')
  expect(editor.getHTML()).toContain('href="a.md#L12"')
  editor.setEditable(false)
  expect(paste('[more](b.md)')).toBeFalsy()
  expect(editor.getText()).toBe('chapter')
})
it('inserts a link at an empty cursor and guards a late bubble edit', () => {
  const enter = (href: string, readOnly: boolean) => {
    expect(editor.commands.openLinkBubble()).toBe(true)
    const input = editor.view.dom.parentElement!.querySelector<HTMLInputElement>('.write-link-input')!
    input.value = href
    if (readOnly) editor.setEditable(false)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  }
  enter('a.md', false)
  expect(editor.getText()).toBe('a.md')
  enter('b.md', true)
  expect(editor.getHTML()).toContain('href="a.md"')
  expect(editor.getHTML()).not.toContain('b.md')
})
it('distinguishes local line links from headings and rejects invalid locations', () => {
  expect(resolveWorkLinkTarget('#L12', path, '/repo')).toEqual({ kind: 'workspace-file', path, line: 12 })
  expect(resolveWorkLinkTarget('#L12', path, '/other').kind).toBe('invalid')
  expect(resolveWorkLinkTarget('#L0', path, '/repo').kind).toBe('invalid')
  expect(resolveWorkLinkTarget('#l12', path, '/repo')).toEqual({ kind: 'anchor', slug: 'l12' })
})

it('copies line links from the current draft for emoji and punctuation headings, counting YAML and fences', () => {
  const source = ['---', 'title: Sample', '---', '', '```', '# not a heading', '```', '',
    '> # 🎨', '', '# 🚀', '', '# !!!', '', '# L9'].join('\r\n')
  const { doc, ctx } = parseWorkDocument(source)
  expect(applyExternalMarkdownToEditor(editor, source, () => doc)).toBe(true)
  const headings = collectHeadings(editor, ctx)
  expect(headings.map((h) => h.slug)).toEqual(['L9', 'L11', 'L13', 'l9'])
  for (const { pos, slug } of headings.slice(0, 3)) {
    const copied = blockLinkForNode(editor.state.doc.nodeAt(pos)!, path, '/repo', slug)!
    const line = Number(slug.slice(1))
    expect(headingLine(source, slug)).toBe(line)
    expect(resolveWorkLinkTarget(copied, '/repo/other/b.md', '/repo')).toMatchObject({ kind: 'workspace-file', path, line })
  }
  expect(blockLinkForNode(editor.state.doc.nodeAt(headings[1].pos)!, path, '/repo')).toBeNull()
  editor.commands.insertContentAt(0, { type: 'paragraph', content: [{ type: 'text', text: 'Preface' }] })
  expect(collectHeadings(editor, ctx).map((h) => h.slug)).toEqual(['L11', 'L13', 'L15', 'l9'])
  for (const value of ['#', 'a.md#', 'a.md#%20', 'a.md#!!!']) {
    expect(resolveWorkLinkTarget(value, path, '/repo')).toEqual({ kind: 'invalid', reason: 'empty-anchor' })
  }
})

it('uses document order for copied and opened headings inside and after quotes and lists', () => {
  const source = '> # **Title**\n\n# Title\n\n- ## Title\n\n# Title-1\n\n# Title'
  expect(applyExternalMarkdownToEditor(editor, source)).toBe(true)
  const headings = collectHeadings(editor)
  expect(headings.map((h) => h.slug)).toEqual(['title', 'title-1', 'title-2', 'title-1-1', 'title-3'])
  for (const [index, { pos, slug }] of headings.entries()) {
    const copied = blockLinkForNode(editor.state.doc.nodeAt(pos)!, path, '/repo', slug)!
    expect(resolveWorkLinkTarget(copied, '/repo/other/b.md', '/repo')).toMatchObject({ kind: 'workspace-file', path, slug })
    expect(headingLine(source, slug)).toBe(index * 2 + 1)
    editor.commands.openLinkBubble()
    const box = editor.view.dom.parentElement!.querySelector<HTMLElement>('.write-link-bubble')!
    box.querySelector('input')!.value = `#${slug}`
    box.querySelector('button')!.click()
    expect(editor.state.selection.from).toBe(pos + 1)
  }
})

it('forwards both endpoints when opening a line range from a link bubble', () => {
  applyExternalMarkdownToEditor(editor, '[source](other.md#L3-L7)')
  editor.commands.setTextSelection(2)
  editor.commands.openLinkBubble()
  editor.view.dom.parentElement!.querySelector<HTMLButtonElement>('.write-link-bubble button')!.click()
  expect(navigation.openFile).toHaveBeenCalledWith('/repo/docs/other.md', undefined, undefined, 3, 7)
})

it.each(['enter', 'unlink', 'overlay'])('invalidates stale link positions before %s can edit a new document', (action) => {
  expect(applyExternalMarkdownToEditor(editor, '[Intro](a.md)')).toBe(true)
  editor.commands.setTextSelection(2)
  editor.commands.openLinkBubble()
  const host = editor.view.dom.parentElement!
  const overlay = host.querySelector<HTMLElement>('.write-link-overlay')!
  const input = overlay.querySelector('input')!
  expect(input.value).toBe('a.md')
  const markdown = action === 'unlink' ? '[Fresh](new.md) paragraph.' : 'Fresh new paragraph.'
  expect(applyExternalMarkdownToEditor(editor, markdown)).toBe(true)
  const before = editor.getJSON()
  expect(host.querySelector('.write-link-overlay')).toBeNull()
  input.value = 'b.md'
  if (action === 'unlink') overlay.querySelectorAll('button')[2].click()
  else if (action === 'overlay') overlay.dispatchEvent(new MouseEvent('mousedown'))
  else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  expect(editor.getJSON()).toEqual(before)
})

it('edits the entire formatted link without affecting the next link', () => {
  applyExternalMarkdownToEditor(editor, '[one **two**](a.md) [three](b.md)')
  editor.commands.setTextSelection(6)
  editor.commands.openLinkBubble()
  const input = editor.view.dom.parentElement!.querySelector<HTMLInputElement>('.write-link-input')!
  input.value = 'c.md'
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  expect(editor.getHTML()).not.toContain('a.md')
  expect(editor.getHTML()).toContain('c.md')
  expect(editor.getHTML()).toContain('b.md')
  expect(editor.getHTML()).toContain('<strong>')
})
