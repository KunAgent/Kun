import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { MessageSquarePlus, MessagesSquare, TextQuote, X } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { PaperHighlightColor } from '@shared/paper/paper-marks-types'
import { PaperTranslateCard } from './PaperTranslateCard'
import type { PendingPaperSelection } from './use-paper-selection'

const COLORS: PaperHighlightColor[] = ['yellow', 'green', 'blue', 'pink']

/** Keep the original selection and its actions available while reading the translation. */
export function PaperSelectionMenu({
  selection, containerRef, onHighlight, onAnnotate, onAsk, onSaveExcerpt, onAddToChat, onClose, t
}: {
  selection: PendingPaperSelection
  containerRef: RefObject<HTMLElement | null>
  onHighlight: (color: PaperHighlightColor) => void
  onAnnotate: (comment: string) => void
  onAsk: () => void
  onSaveExcerpt?: (kind: 'notes' | 'evidence') => void
  onAddToChat: () => void
  onClose: () => void
  t: TFunction
}): ReactElement {
  const { anchor } = selection
  const menuRef = useRef<HTMLDivElement>(null)
  const [annotating, setAnnotating] = useState(false)
  const [comment, setComment] = useState('')
  useLayoutEffect(() => {
    const menu = menuRef.current
    const container = containerRef.current
    if (!menu || !container) return
    function place(): void {
      if (!menu || !container) return
      const bounds = container.getBoundingClientRect()
      const zoom = bounds.width / container.offsetWidth || 1
      const below = (anchor.y - bounds.top) / zoom + 8
      const above = ((anchor.top ?? anchor.y) - bounds.top) / zoom - menu.offsetHeight - 8
      const maxTop = container.clientHeight - menu.offsetHeight - 8
      const top = below > maxTop && above >= 8 ? above : below
      // Clamp in CSS too: the pane can shrink before ResizeObserver fires.
      menu.style.top = `clamp(8px, ${top}px, calc(100% - ${menu.offsetHeight + 8}px))`
      menu.style.left = `clamp(8px, ${(anchor.x - bounds.left) / zoom}px, calc(100% - ${menu.offsetWidth + 8}px))`
    }
    place()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null
    observer?.observe(menu)
    observer?.observe(container)
    return () => observer?.disconnect()
  }, [anchor, containerRef])
  const action = 'inline-flex min-h-7 items-center gap-1 rounded-md px-1.5 text-xs text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
  return <div ref={menuRef} data-paper-selection="" className="ds-no-drag absolute z-30 max-h-[calc(100%-16px)] w-[332px] max-w-[calc(100%-16px)] overflow-auto overscroll-contain rounded-xl border border-ds-border bg-ds-card p-2 shadow-xl"
    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
    {annotating ? <form className="flex items-center gap-1.5" onSubmit={(event) => {
      event.preventDefault()
      if (comment.trim()) onAnnotate(comment.trim())
    }}>
      <input autoFocus className="min-w-0 flex-1 rounded-md border border-ds-border-muted bg-ds-subtle px-2 py-1 text-[12px] text-ds-ink"
        value={comment} placeholder={t('writePaperReaderCommentPlaceholder')} onChange={(event) => setComment(event.target.value)} />
      <button type="submit" className="rounded-md bg-accent px-2 py-1 text-xs text-accent-foreground disabled:opacity-50" disabled={!comment.trim()}>{t('writePaperReaderSave')}</button>
      <button type="button" className="write-pdf-icon-button" aria-label={t('cancel')} onClick={onClose}><X size={14} /></button>
    </form> : <>
      <PaperTranslateCard text={selection.text} sentence={selection.sentence} selection={selection} />
      <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-ds-border-muted pt-1.5">
        <div className="mr-auto flex items-center gap-1.5 px-1">
          {COLORS.map((color) => <button key={color} type="button" aria-label={t(`writePaperReaderHighlight_${color}`)}
            title={t(`writePaperReaderHighlight_${color}`)} className={`paper-swatch paper-swatch-${color} h-5 w-5 rounded-full border border-black/10`}
            onClick={() => onHighlight(color)} />)}
        </div>
        <button type="button" className="write-pdf-icon-button" title={t('writePaperReaderAnnotate')} aria-label={t('writePaperReaderAnnotate')} onClick={() => setAnnotating(true)}><MessageSquarePlus size={16} /></button>
        <button type="button" className="write-pdf-icon-button" title={t('writePaperReaderAddToChat')} aria-label={t('writePaperReaderAddToChat')} onClick={onAddToChat}><TextQuote size={16} /></button>
        {onSaveExcerpt && <>
          <button type="button" className={action} onClick={() => onSaveExcerpt('notes')}>{t('paperExcerptToNotes')}</button>
          <button type="button" className={action} disabled={!selection.pdfSha256} onClick={() => onSaveExcerpt('evidence')}>{t('paperEvidenceSave')}</button>
        </>}
        <button type="button" className={action} onClick={onAsk}><MessagesSquare size={15} />{t('writePaperReaderAsk')}</button>
      </div>
    </>}
  </div>
}
