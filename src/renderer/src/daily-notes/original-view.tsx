import type { EditorView } from '@codemirror/view'
import type { DailyNoteLinkSummary, DailyNotesApi } from '@shared/daily-notes'
import type { MouseEvent, RefObject } from 'react'
import type { DailyNotesCopy } from './copy'
import { insertDailyTask, NoteEditor } from './editor'
import { NoteBackButton } from './note-overview'
import { Plus } from 'lucide-react'

type Props = {
  day: string
  dayTitle: string
  markdown: string
  copy: DailyNotesCopy
  summaries: Readonly<Record<string, DailyNoteLinkSummary>>
  api: DailyNotesApi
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
  day, dayTitle, markdown, copy, summaries, api, disabled, hidden, editor,
  onEdit, onOpenTask, onSendTask, onStartSession, onOpenLink, onBack
}: Props) {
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
      <NoteEditor day={day} value={markdown} copy={copy} summaries={summaries} api={api} viewRef={editor}
        canSend={Boolean(api.sendToKun)} canStartSession={Boolean(api.startThread)}
        onEdit={onEdit} onZoomLine={onOpenTask} onZoomOut={onBack} onSendLine={onSendTask}
        onStartSessionLine={onStartSession} onOpenLink={onOpenLink} />
      <button type="button" className="note-task-add" disabled={disabled}
        onClick={() => { if (editor.current) insertDailyTask(editor.current) }}>
        <Plus size={16} aria-hidden />{copy.addTask}
      </button>
    </main>
  )
}
