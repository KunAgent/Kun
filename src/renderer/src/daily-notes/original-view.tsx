import { useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import type { DailyNoteLinkSummary, DailyNotesApi } from '@shared/daily-notes'
import { MAX_DAILY_NOTE_TASK_ATTACHMENTS } from '@shared/daily-notes-attachments'
import { Check, ChevronDown, CircleCheck, Code, Link2, List, Paperclip, Quote, SquareCheckBig, X } from 'lucide-react'
import { findEnclosingTaskAtCursor, insertAttachmentsAtCursor } from './attachment-editor'
import { useNoteAttachmentInput, type NoteAttachmentSession } from './attachments'
import type { DailyNotesCopy } from './copy'
import { insertDailyTask, NoteEditor } from './editor'
import { NoteBackButton } from './note-overview'
import { convertSelectedNoteLine, noteFormatChange, originalConversion, taskConversionLine, undoNoteConversion, type NoteFormat } from './original-editing'
import './original-view.css'

type Props = {
  day: string
  dayTitle: string
  markdown: string
  copy: DailyNotesCopy
  summaries: Readonly<Record<string, DailyNoteLinkSummary>>
  api: DailyNotesApi
  attachmentSession?: NoteAttachmentSession
  disabled: boolean
  hidden: boolean
  editor: RefObject<EditorView | null>
  onEdit: (day: string, markdown: string) => void
  onOpenTask: (line: number) => void
  onSendTask: (line: number, draftOnly: boolean) => void
  onStartSession: (line: number) => void
  onOpenLink: (url: string) => void
  onBack: () => void
  locale?: string
  syncEnabled?: boolean
  saveStatus?: string
  onShowList?: () => void
  initialLine?: number
}

const labels = {
  zh: {
    format: '格式', style: '段落样式', paragraph: '正文', heading: '标题', bold: '粗体', italic: '斜体',
    bullet: '项目列表', quote: '引用', link: '链接', linkUrl: '链接地址', invalidLink: '请输入有效的网址', apply: '插入',
    insert: '插入待办', convert: '转为待办', added: '已加入当天的待办', showList: '在清单中查看', undo: '撤销',
    original: 'Markdown 原文', formatted: '格式化视图', detail: '任务详情', dismiss: '关闭',
    saved: '已保存到本机', saving: '正在保存…', error: '保存失败', conflict: '保存冲突',
    syncNotice: '同步已开启。符合条件的待办可同步，笔记正文仍只保存在本机。'
  },
  en: {
    format: 'Formatting', style: 'Paragraph style', paragraph: 'Paragraph', heading: 'Heading', bold: 'Bold', italic: 'Italic',
    bullet: 'Bulleted list', quote: 'Quote', link: 'Link', linkUrl: 'Link URL', invalidLink: 'Enter a valid web address', apply: 'Insert',
    insert: 'Insert task', convert: 'Convert to task', added: 'Added to the day’s tasks', showList: 'View in list', undo: 'Undo',
    original: 'Markdown source', formatted: 'Formatted view', detail: 'Task details', dismiss: 'Dismiss',
    saved: 'Saved on this device', saving: 'Saving…', error: 'Save failed', conflict: 'Save conflict',
    syncNotice: 'Sync is on. Eligible tasks can sync; the rest of your note stays on this device.'
  }
}

const keepSelection = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault()
const SYNC_NOTICE = 'kun.dailyNotes.original.syncNotice.v1'

function syncNoticeSeen(): boolean {
  try { return localStorage.getItem(SYNC_NOTICE) === '1' } catch { return false }
}

export function OriginalNote({
  day, dayTitle, markdown, copy, summaries, api, attachmentSession, disabled, hidden, editor,
  onEdit, onOpenTask, onSendTask, onStartSession, onOpenLink, onBack,
  locale, syncEnabled, saveStatus, onShowList, initialLine
}: Props) {
  const text = labels[/^zh(?:-|$)/i.test(locale ?? navigator.language) ? 'zh' : 'en']
  const [source, setSource] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkError, setLinkError] = useState(false)
  const [added, setAdded] = useState(false)
  const [selectionTop, setSelectionTop] = useState<number | null>(null)
  const [showSyncNotice, setShowSyncNotice] = useState(() => !syncNoticeSeen())
  const body = useRef<HTMLDivElement>(null)
  const anchored = useRef<{ view: EditorView; line: number } | null>(null)

  useLayoutEffect(() => {
    const view = editor.current
    if (!view || hidden || disabled || initialLine === undefined || !Number.isInteger(initialLine) || initialLine < 0) return
    if (anchored.current?.view === view && anchored.current.line === initialLine) return
    if (initialLine >= view.state.doc.lines) return
    anchored.current = { view, line: initialLine }
    const line = view.state.doc.line(initialLine + 1)
    view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
    view.focus()
  }, [disabled, editor, hidden, initialLine, markdown])

  const updateEditor = (update: ViewUpdate): void => {
    if (update.docChanged) setAdded(Boolean(update.state.field(originalConversion)))
    if (!update.docChanged && !update.selectionSet && !update.focusChanged && !update.geometryChanged && !update.viewportChanged) return
    const line = update.state.selection.main.empty ? null : update.state.doc.lineAt(update.state.selection.main.from)
    if (!line || update.state.selection.main.to > line.to || (!taskConversionLine(update.state) && !noteFormatChange(update.state, 'bold'))) {
      setSelectionTop(null)
      return
    }
    update.view.requestMeasure({
      key: body,
      read: view => {
        if (!body.current || view.state !== update.state) return null
        const { from, to } = view.state.selection.main
        const coords = view.coordsAtPos(to)
        const start = view.coordsAtPos(from)
        const rect = body.current.getBoundingClientRect()
        if (!coords || !start || coords.bottom < rect.top || start.top > rect.bottom) return null
        const offset = start.top - rect.top >= 44 ? start.top - rect.top - 40 : coords.bottom - rect.top + 4
        return body.current.scrollTop + Math.min(Math.max(0, rect.height - 38), offset)
      },
      write: top => setSelectionTop(top)
    })
  }

  const format = (style: NoteFormat, url?: string): boolean => {
    const view = editor.current
    if (!view || view.composing || disabled) return false
    const spec = noteFormatChange(view.state, style, url)
    if (!spec) return false
    view.dispatch({ ...spec, userEvent: 'input.format', scrollIntoView: true })
    view.focus()
    return true
  }

  const saveLabel = saveStatus === 'saving' ? text.saving : saveStatus === 'error' ? text.error :
    saveStatus === 'conflict' ? text.conflict : saveStatus === 'saved' ? text.saved : ''
  const picker = useRef<HTMLInputElement>(null)
  const attachmentInput = useNoteAttachmentInput(
    attachmentSession,
    disabled,
    ids => (editor.current ? insertAttachmentsAtCursor(editor.current, ids) : false),
    count => {
      const view = editor.current
      if (!view) return true
      const enclosing = findEnclosingTaskAtCursor(view.state.doc, view.state.selection.main.head)
      if (!enclosing) return true
      return new Set(enclosing.attachmentIds ?? []).size + count <= MAX_DAILY_NOTE_TASK_ATTACHMENTS
    }
  )

  const focusEnd = (event: MouseEvent<HTMLElement>): void => {
    const view = editor.current
    if (event.target !== event.currentTarget || !view) return
    event.preventDefault()
    view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true })
    view.focus()
  }
  return (
    <main className="note-page note-original" hidden={hidden} inert={disabled} aria-busy={disabled}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (linkOpen || styleOpen) {
          setLinkOpen(false)
          setStyleOpen(false)
          editor.current?.focus()
        } else onBack()
      }}>
      <header className="note-original-toolbar" aria-label={text.format}>
        <NoteBackButton label={copy.backToList} onBack={onBack} disabled={disabled} />
        <span className="note-original-sr-only">{dayTitle} · {copy.dayOriginal}</span>
        <div className="note-original-style">
          <button type="button" title={text.style} aria-label={text.style} aria-expanded={styleOpen}
            onMouseDown={keepSelection} onClick={() => setStyleOpen(!styleOpen)}>Aa <ChevronDown size={12} aria-hidden /></button>
          {styleOpen && <div className="note-original-style-options" role="group" aria-label={text.style}>
            {(['paragraph', 'h1', 'h2', 'h3'] as const).map(style => (
              <button type="button" key={style} onMouseDown={keepSelection} onClick={() => {
                format(style)
                setStyleOpen(false)
              }}>{style === 'paragraph' ? text.paragraph : `${text.heading} ${style[1]}`}</button>
            ))}
          </div>}
        </div>
        <button type="button" title={text.bold} aria-label={text.bold} onMouseDown={keepSelection} onClick={() => format('bold')}><b>B</b></button>
        <button type="button" title={text.italic} aria-label={text.italic} onMouseDown={keepSelection} onClick={() => format('italic')}><i>I</i></button>
        <button type="button" title={text.bullet} aria-label={text.bullet} onMouseDown={keepSelection} onClick={() => format('bullet')}><List size={16} aria-hidden /></button>
        <button type="button" title={text.quote} aria-label={text.quote} onMouseDown={keepSelection} onClick={() => format('quote')}><Quote size={16} aria-hidden /></button>
        {saveLabel && <span className="note-original-save" role="status" title={saveLabel}>
          {saveStatus === 'saved' && <Check size={14} aria-hidden />}<span>{saveLabel}</span>
        </span>}
      </header>
      {syncEnabled && showSyncNotice && <aside className="note-original-sync" role="status">
        <span>{text.syncNotice}</span>
        <button type="button" aria-label={text.dismiss} title={text.dismiss} onClick={() => {
          setShowSyncNotice(false)
          try { localStorage.setItem(SYNC_NOTICE, '1') } catch { /* Dismiss for this view. */ }
        }}><X size={15} aria-hidden /></button>
      </aside>}
      <div ref={body} className={`note-original-body${source ? ' is-source' : ''}`} onMouseDown={focusEnd}>
        <NoteEditor day={day} value={markdown} copy={copy} summaries={summaries} api={api}
          original={{ source, detailLabel: text.detail, onUpdate: updateEditor }}
          attachmentSession={attachmentSession} attachmentInput={attachmentInput} viewRef={editor}
          canSend={Boolean(api.sendToKun)} canStartSession={Boolean(api.startThread)}
          onEdit={onEdit} onZoomLine={onOpenTask} onZoomOut={onBack} onSendLine={onSendTask}
          onStartSessionLine={onStartSession} onOpenLink={onOpenLink} />
        {!source && selectionTop !== null && <div className="note-original-selection" style={{ top: Math.max(0, selectionTop) }} role="group" aria-label={text.format}>
          {editor.current && taskConversionLine(editor.current.state) && <button type="button" className="note-original-primary"
            onMouseDown={keepSelection} onClick={() => { if (editor.current) convertSelectedNoteLine(editor.current) }}>
            <SquareCheckBig size={16} aria-hidden />{text.convert}
          </button>}
          <button type="button" aria-label={text.bold} title={text.bold} onMouseDown={keepSelection} onClick={() => format('bold')}><b>B</b></button>
          <button type="button" aria-label={text.italic} title={text.italic} onMouseDown={keepSelection} onClick={() => format('italic')}><i>I</i></button>
          <button type="button" aria-label={text.link} title={text.link} onMouseDown={keepSelection} onClick={() => {
            setLinkError(false)
            setLinkOpen(true)
          }}><Link2 size={16} aria-hidden /></button>
        </div>}
      </div>
      {linkOpen && !source && <form className="note-original-link-form" onSubmit={event => {
        event.preventDefault()
        const url = new FormData(event.currentTarget).get('url')
        if (typeof url === 'string' && format('link', url)) setLinkOpen(false)
        else setLinkError(true)
      }}>
        <input type="url" autoFocus name="url" required aria-label={text.linkUrl} placeholder="https://" />
        <button type="submit">{text.apply}</button>
        <button type="button" aria-label={text.dismiss} onClick={() => { setLinkOpen(false); editor.current?.focus() }}><X size={15} aria-hidden /></button>
        {linkError && <span role="alert">{text.invalidLink}</span>}
      </form>}
      {added && <aside className="note-original-toast">
        <span role="status"><CircleCheck size={16} aria-hidden />{text.added}</span>
        <button type="button" onClick={onShowList ?? onBack}>{text.showList}</button>
        <button type="button" onMouseDown={keepSelection} onClick={() => { if (editor.current) undoNoteConversion(editor.current) }}>{text.undo}</button>
      </aside>}
      <footer className="note-original-actions">
        <button type="button" className="note-original-primary" disabled={disabled}
          onMouseDown={keepSelection} onClick={() => { if (editor.current) insertDailyTask(editor.current) }}>
          <SquareCheckBig size={16} aria-hidden />{text.insert}
        </button>
        {attachmentSession && <>
          <input ref={picker} type="file" multiple hidden onChange={event => {
            attachmentInput.add(Array.from(event.currentTarget.files ?? []))
            event.currentTarget.value = ''
          }} />
          <button type="button" className="note-quiet-button" disabled={disabled || attachmentInput.importing}
            onClick={() => picker.current?.click()}>
            <Paperclip size={15} aria-hidden />{attachmentSession.copy.add}
          </button>
        </>}
        {attachmentInput.importing && attachmentSession && (
          <span className="note-attachment-feedback" role="status">{attachmentSession.copy.working}</span>
        )}
        {attachmentInput.error && (
          <span className="note-attachment-feedback is-error" role="alert">{attachmentInput.error}</span>
        )}
        <button type="button" className="note-original-source" aria-pressed={source} title={source ? text.formatted : text.original}
          onMouseDown={keepSelection} onClick={() => { setSource(!source); setLinkOpen(false); setStyleOpen(false) }}>
          {source ? text.formatted : text.original}<Code size={16} aria-hidden />
        </button>
      </footer>
    </main>
  )
}
