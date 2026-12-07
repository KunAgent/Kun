import { useRef, type MouseEvent, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import type { DailyNoteLinkSummary, DailyNotesApi } from '@shared/daily-notes'
import { MAX_DAILY_NOTE_TASK_ATTACHMENTS } from '@shared/daily-notes-attachments'
import { Paperclip, Plus } from 'lucide-react'
import { findEnclosingTaskAtCursor, insertAttachmentsAtCursor } from './attachment-editor'
import { useNoteAttachmentInput, type NoteAttachmentSession } from './attachments'
import type { DailyNotesCopy } from './copy'
import { insertDailyTask, NoteEditor } from './editor'
import { NoteBackButton } from './note-overview'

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
}

export function OriginalNote({
  day, dayTitle, markdown, copy, summaries, api, attachmentSession, disabled, hidden, editor,
  onEdit, onOpenTask, onSendTask, onStartSession, onOpenLink, onBack
}: Props) {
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
      onMouseDown={focusEnd} onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        onBack()
      }}>
      <header className="note-detail-bar">
        <NoteBackButton label={copy.backToList} onBack={onBack} disabled={disabled} />
        <span>{dayTitle} · {copy.dayOriginal}</span>
      </header>
      <NoteEditor day={day} value={markdown} copy={copy} summaries={summaries} api={api}
        attachmentSession={attachmentSession} attachmentInput={attachmentInput} viewRef={editor}
        canSend={Boolean(api.sendToKun)} canStartSession={Boolean(api.startThread)}
        onEdit={onEdit} onZoomLine={onOpenTask} onZoomOut={onBack} onSendLine={onSendTask}
        onStartSessionLine={onStartSession} onOpenLink={onOpenLink} />
      <div className="note-original-actions">
        <button type="button" className="note-task-add" disabled={disabled}
          onClick={() => { if (editor.current) insertDailyTask(editor.current) }}>
          <Plus size={16} aria-hidden />{copy.addTask}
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
      </div>
    </main>
  )
}
