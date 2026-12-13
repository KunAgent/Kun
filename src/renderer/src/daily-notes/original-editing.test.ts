/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest'
import { history, undo } from '@codemirror/commands'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { cmMarkdownExt } from './outliner-test-helpers'
import { convertSelectedNoteLine, noteFormatChange, originalConversion, taskConversionLine, undoNoteConversion } from './original-editing'
import { parseTasks } from './tasks'

const ID = '2ee2348d-ffa1-4001-aadd-5cc9dcdfe0d1'
const marker = `<!--kun:todo=${ID}-->`
const openViews: EditorView[] = []

afterEach(() => {
  for (const view of openViews.splice(0)) view.destroy()
})

function makeView(doc: string, selected: string, end = selected.length): EditorView {
  const from = doc.indexOf(selected)
  const view = new EditorView({ state: EditorState.create({
    doc, selection: EditorSelection.range(from, from + end),
    extensions: [...cmMarkdownExt(), history(), originalConversion]
  }) })
  openViews.push(view)
  return view
}

describe('original note selected-line conversion', () => {
  it('converts the whole source line in place even when only a few characters are selected', () => {
    const original = '## 摄影展\n\n把展墙排版图发给场地方\n\n> 前言灵感'
    const view = makeView(original, '排版图')

    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    expect(view.state.doc.toString()).toBe(original.replace('把展', `- [ ] ${marker} 把展`))
    expect(parseTasks(view.state.doc.toString())).toMatchObject([{ line: 2, text: '把展墙排版图发给场地方', done: false, taskId: ID }])
  })

  it('keeps an existing unordered bullet and its parent, children, and continuation text', () => {
    const original = '- [ ] Parent\n  + Item  \n    details\n    - [x] Child\n- [ ] Sibling'
    const view = makeView(original, 'Item')

    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    const updated = view.state.doc.toString()
    expect(updated).toBe(original.replace('+ Item', `+ [ ] ${marker} Item`))
    expect(parseTasks(updated).map(task => task.parentLine)).toEqual([null, 0, 1, null])
  })

  it.each(['Review !1  ', 'Review [thread](kun://thread/task-1)'])('preserves a metadata-looking suffix as literal title text: %s', source => {
    const view = makeView(source, 'Review')
    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    expect(parseTasks(view.state.doc.toString())[0]).toMatchObject({ text: source.trimEnd(), link: null, quadrant: null })
    expect(undoNoteConversion(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(source)
  })

  it.each([
    ['# Heading', 'Heading'], ['> Quoted', 'Quoted'], ['1. Ordered', 'Ordered'],
    ['```md\nFenced\n```', 'Fenced'], ['    code example', 'code'],
    ['- [x] Existing', 'Existing'], ['   ', ' '], ['First\nsecond', 'First'],
    ['First\n\nsecond', 'First\n\nsecond'], ['Title <!--kun:literal-->', 'Title']
  ])('does not alter structural, empty, existing-task or multiline input: %s', (doc, selected) => {
    const view = makeView(doc, selected)
    expect(taskConversionLine(view.state)).toBeNull()
    expect(convertSelectedNoteLine(view, () => ID)).toBe(false)
    expect(view.state.doc.toString()).toBe(doc)
  })

  it('undoes a completed conversion without reverting edits elsewhere', () => {
    const view = makeView('Send the layout\n\nUnrelated', 'layout')
    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    view.dispatch({ changes: [{ from: 3, to: 4, insert: 'x' }, { from: view.state.doc.length, insert: ' changed' }] })
    expect(parseTasks(view.state.doc.toString())[0].done).toBe(true)
    expect(undoNoteConversion(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('Send the layout\n\nUnrelated changed')
  })

  it('does not overwrite a subsequent edit to the converted title', () => {
    const view = makeView('Send layout', 'layout')
    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' tomorrow' } })
    expect(undoNoteConversion(view)).toBe(false)
    expect(parseTasks(view.state.doc.toString())[0].text).toBe('Send layout tomorrow')
  })

  it('does not detach a child added after conversion', () => {
    const view = makeView('Send layout', 'layout')
    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n  - [ ] Child' } })
    expect(undoNoteConversion(view)).toBe(false)
    expect(parseTasks(view.state.doc.toString())[1].parentLine).toBe(0)
  })

  it('keeps conversion separate from preceding typing in keyboard undo history', () => {
    const view = makeView('Send layout', 'layout')
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' today' }, userEvent: 'input.type' })
    expect(convertSelectedNoteLine(view, () => ID)).toBe(true)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('Send layout today')
  })
})

describe('original note formatting', () => {
  it('formats a task title without rewriting its marker, identity, quadrant or child', () => {
    const original = `- [x] ${marker} Layout !2\n  - [ ] Child`
    const view = makeView(original, 'Layout')
    const format = noteFormatChange(view.state, 'bold')
    expect(format).not.toBeNull()
    view.dispatch(format!)
    expect(view.state.doc.toString()).toBe(original.replace('Layout', '**Layout**'))
  })

  it.each(['javascript:alert(1)', ''])('rejects a non-web or empty link without editing: %s', url => {
    const view = makeView('Layout', 'Layout')
    expect(noteFormatChange(view.state, 'link', url)).toBeNull()
  })

  it('does not treat the internal task identity as editable title text', () => {
    const view = makeView(`- [ ] ${marker} Layout`, marker)
    expect(noteFormatChange(view.state, 'bold')).toBeNull()
  })
})
