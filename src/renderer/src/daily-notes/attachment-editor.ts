import type { RefObject } from 'react'
import { EditorSelection, StateEffect, StateField, type Range, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import type { DailyNoteAttachment } from '@shared/daily-notes-attachments'
import { dailyNoteAttachmentLine, readDailyNoteAttachmentId, stripDailyNoteAttachments } from '../../../../kun/src/contracts/daily-notes-attachments'
import type { NoteAttachmentSession } from './attachments'
import { parseTasks, type NoteChange, type NoteTask } from './tasks'

export const refreshAttachmentsEffect = StateEffect.define<null>()

const SVG_NS = 'http://www.w3.org/2000/svg'

function svgIcon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.85')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', d)
    svg.appendChild(path)
  }
  return svg
}

const ICON_ZOOM = ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7']
const ICON_DOWNLOAD = ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3']
const ICON_CLOSE = ['M18 6L6 18', 'M6 6l12 12']
const ICON_CLIP = ['M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48']
const ICON_RETRY = ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5']

function removeAttachmentLine(view: EditorView, dom: HTMLElement, id: string): void {
  const pos = view.posAtDOM(dom)
  const doc = view.state.doc
  const line = doc.lineAt(Math.min(pos, doc.length))
  if (readDailyNoteAttachmentId(line.text) !== id) return
  let from = line.from
  let to = line.to
  if (to < doc.length) {
    to += doc.sliceString(to, to + 2) === '\r\n' ? 2 : 1
  } else if (from > 0) {
    from -= from >= 2 && doc.sliceString(from - 2, from) === '\r\n' ? 2 : 1
  }
  view.dispatch({ changes: { from, to, insert: '' }, userEvent: 'delete' })
  view.focus()
}

function iconButton(title: string, icon: string[], onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.title = title
  button.setAttribute('aria-label', title)
  button.appendChild(svgIcon(icon))
  button.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    onClick()
  })
  return button
}

class InlineAttachmentWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly indent: number,
    readonly scope: string,
    readonly sessionRef: RefObject<NoteAttachmentSession | undefined>
  ) {
    super()
  }

  eq(other: InlineAttachmentWidget): boolean {
    return this.id === other.id && this.indent === other.indent && this.scope === other.scope
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'note-inline-attachment'
    wrapper.style.setProperty('--note-att-indent', String(this.indent))
    wrapper.contentEditable = 'false'
    wrapper.dataset.attachmentId = this.id

    const render = (item: DailyNoteAttachment | null | undefined) => {
      const session = this.sessionRef.current
      wrapper.replaceChildren()
      if (!session) return
      const { copy } = session

      if (item === undefined) {
        const pill = document.createElement('div')
        pill.className = 'note-inline-attachment-pill is-muted'
        pill.appendChild(svgIcon(ICON_CLIP))
        const label = document.createElement('span')
        label.className = 'note-inline-attachment-name'
        label.textContent = copy.loading
        pill.appendChild(label)
        wrapper.appendChild(pill)
        return
      }

      if (item === null) {
        const pill = document.createElement('div')
        pill.className = 'note-inline-attachment-pill is-muted'
        pill.appendChild(svgIcon(ICON_CLIP))
        const label = document.createElement('span')
        label.className = 'note-inline-attachment-name'
        label.textContent = copy.missing
        pill.appendChild(label)
        pill.appendChild(iconButton(copy.retry, ICON_RETRY, () => {
          render(undefined)
          void session.read(this.id, true).then(reloaded => {
            if (wrapper.isConnected) {
              render(reloaded)
              view.requestMeasure()
            }
          })
        }))
        pill.appendChild(iconButton(copy.remove, ICON_CLOSE, () => removeAttachmentLine(view, wrapper, this.id)))
        wrapper.appendChild(pill)
        return
      }

      if (item.preview?.startsWith('data:image/webp;base64,')) {
        const card = document.createElement('div')
        card.className = 'note-inline-attachment-card'

        const thumb = document.createElement('button')
        thumb.type = 'button'
        thumb.className = 'note-inline-attachment-thumb'
        thumb.title = copy.preview
        thumb.setAttribute('aria-label', `${copy.preview}: ${item.name}`)
        thumb.addEventListener('click', event => {
          event.preventDefault()
          event.stopPropagation()
          session.openPreview(this.id)
        })

        const img = document.createElement('img')
        img.src = item.preview
        img.alt = item.name
        img.draggable = false
        img.addEventListener('load', () => view.requestMeasure())
        thumb.appendChild(img)
        card.appendChild(thumb)

        const actions = document.createElement('div')
        actions.className = 'note-inline-attachment-actions'
        actions.appendChild(iconButton(copy.preview, ICON_ZOOM, () => session.openPreview(this.id)))
        actions.appendChild(iconButton(copy.save, ICON_DOWNLOAD, () => { void session.saveAs(this.id) }))
        actions.appendChild(iconButton(copy.remove, ICON_CLOSE, () => removeAttachmentLine(view, wrapper, this.id)))
        card.appendChild(actions)

        const caption = document.createElement('div')
        caption.className = 'note-inline-attachment-caption'
        caption.title = item.name
        caption.textContent = item.name
        card.appendChild(caption)

        wrapper.appendChild(card)
        return
      }

      const pill = document.createElement('div')
      pill.className = 'note-inline-attachment-pill'
      pill.appendChild(svgIcon(ICON_CLIP))
      const label = document.createElement('span')
      label.className = 'note-inline-attachment-name'
      label.title = item.name
      label.textContent = item.name
      pill.appendChild(label)
      pill.appendChild(iconButton(copy.save, ICON_DOWNLOAD, () => { void session.saveAs(this.id) }))
      pill.appendChild(iconButton(copy.remove, ICON_CLOSE, () => removeAttachmentLine(view, wrapper, this.id)))
      wrapper.appendChild(pill)
    }

    const session = this.sessionRef.current
    if (session) {
      const cached = session.peek(this.id)
      render(cached)
      if (cached === undefined) {
        void session.read(this.id).then(loaded => {
          if (wrapper.isConnected) {
            render(loaded)
            view.requestMeasure()
          }
        })
      }
    }
    return wrapper
  }

  ignoreEvent(): boolean {
    return true
  }
}

function buildAttachmentDecorations(
  doc: Text,
  sessionRef: RefObject<NoteAttachmentSession | undefined>
): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const session = sessionRef.current
  for (let index = 1; index <= doc.lines; index++) {
    const line = doc.line(index)
    const id = readDailyNoteAttachmentId(line.text)
    if (!id) continue
    const indent = /^ */.exec(line.text)![0].length
    const decoration = session
      ? Decoration.replace({ widget: new InlineAttachmentWidget(id, indent, session.scope, sessionRef), block: true })
      : Decoration.replace({ block: true })
    ranges.push(decoration.range(line.from, line.to))
  }
  return Decoration.set(ranges)
}

export function createNoteAttachmentEditor(sessionRef: RefObject<NoteAttachmentSession | undefined>) {
  const attachmentRanges = StateField.define<DecorationSet>({
    create: state => buildAttachmentDecorations(state.doc, sessionRef),
    update: (ranges, transaction) =>
      transaction.docChanged || transaction.effects.some(effect => effect.is(refreshAttachmentsEffect))
        ? buildAttachmentDecorations(transaction.newDoc, sessionRef)
        : ranges,
    provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))]
  })

  return [
    attachmentRanges,
    EditorView.clipboardOutputFilter.of(text => stripDailyNoteAttachments(text))
  ]
}

export const noteAttachmentEditor = createNoteAttachmentEditor({ current: undefined })

export function findEnclosingTaskAtCursor(doc: Text, head: number): NoteTask | undefined {
  const text = doc.toString()
  const tasks = parseTasks(text)
  let enclosing: NoteTask | undefined
  for (const task of tasks) {
    if (task.lineFrom <= head && head <= task.blockEnd) enclosing = task
  }
  if (enclosing) return enclosing
  const line = doc.lineAt(head)
  if (line.text.trim().length === 0 && line.number > 1) {
    const prevLine = doc.line(line.number - 1)
    for (const task of tasks) {
      if (task.lineFrom <= prevLine.to && prevLine.to <= task.blockEnd) enclosing = task
    }
  }
  return enclosing
}

export function insertAttachmentsAtCursor(view: EditorView, ids: string[]): boolean {
  if (!ids.length) return false
  const doc = view.state.doc
  const text = doc.toString()
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const head = view.state.selection.main.head
  const line = doc.lineAt(head)
  const enclosing = findEnclosingTaskAtCursor(doc, head)
  const pad = enclosing ? ' '.repeat(enclosing.indent + 2) : ''
  const block = ids.map(id => pad + dailyNoteAttachmentLine(id)).join(eol)
  const emptyLine = line.text.trim().length === 0

  if (emptyLine) {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: block },
      selection: EditorSelection.cursor(line.from + block.length),
      scrollIntoView: true,
      userEvent: 'input.paste'
    })
  } else {
    const insert = eol + block
    view.dispatch({
      changes: { from: line.to, to: line.to, insert },
      selection: EditorSelection.cursor(line.to + insert.length),
      scrollIntoView: true,
      userEvent: 'input.paste'
    })
  }
  view.focus()
  return true
}

export function appendNoteAttachments(markdown: string, ids: string[]): string {
  if (!ids.length) return markdown
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const separator = markdown && !markdown.endsWith('\n') ? eol : ''
  return markdown + separator + ids.map(dailyNoteAttachmentLine).join(eol) + eol
}

export function noteAttachmentIds(markdown: string): string[] {
  return [...new Set(markdown.split(/\r?\n/).map(line => /^\S/.test(line) ? readDailyNoteAttachmentId(line) : null)
    .filter(id => id !== null))]
}

export function removeNoteAttachment(markdown: string, id: string): string {
  return markdown.replace(/[^\r\n]+(?:\r?\n|\n|$)/g, line =>
    /^\S/.test(line) && readDailyNoteAttachmentId(line) === id ? '' : line)
}

export function appendTaskAttachments(task: NoteTask, markdown: string, ids: string[]): NoteChange {
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const pad = ' '.repeat(task.indent + 2)
  return { from: task.blockEnd, to: task.blockEnd, insert: ids.map(id => eol + pad + dailyNoteAttachmentLine(id)).join('') }
}

export function removeTaskAttachment(task: NoteTask, markdown: string, id: string): NoteChange {
  const source = markdown.slice(task.end, task.blockEnd)
  const without = stripDailyNoteAttachments(source, id)
  return { from: task.end, to: task.blockEnd, insert: without === source ? source : without.replace(/\r?\n$/, '') }
}
