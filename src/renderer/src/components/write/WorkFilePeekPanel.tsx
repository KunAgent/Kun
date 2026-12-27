import { memo, useLayoutEffect, useMemo, type FocusEventHandler, type PointerEventHandler, type ReactElement, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, History, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { readingPosition } from '../../write/work-reading-position'
import { WorkDocumentThumbnail } from './WorkDocumentThumbnail'
import { WorkFileName } from './WorkFileName'
import { openWorkReadingFile } from './work-reading-actions'

// Tree activity and focus updates shouldn't re-render the same document.
const WorkFilePeekThumbnail = memo(WorkDocumentThumbnail)

type Props = {
  id: string
  card: RefObject<HTMLElement | null>
  row: HTMLElement
  workspaceRoot: string
  file: WorkspaceEntry
  onClose: () => void
  onPointerEnter: PointerEventHandler
  onPointerLeave: PointerEventHandler
  onBlur: FocusEventHandler
}

export default function WorkFilePeekPanel({
  id, card, row, workspaceRoot, file, onClose, onPointerEnter, onPointerLeave, onBlur
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const position = useMemo(() => readingPosition(workspaceRoot, file.path), [workspaceRoot, file.path])
  useLayoutEffect(() => {
    const panel = card.current
    if (!panel) return
    const place = (): void => {
      const anchor = row.getBoundingClientRect()
      const { width, height } = panel.getBoundingClientRect()
      const gap = 10
      const narrow = window.innerWidth <= 545 || window.innerWidth < anchor.right + width + gap
      const top = narrow ? window.innerHeight - height - gap : anchor.top + (anchor.height - height) / 2
      panel.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - height - gap))}px`
      panel.style.left = `${narrow ? (window.innerWidth - width) / 2 : anchor.right}px`
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(place)
    observer.observe(panel)
    observer.observe(row)
    return () => observer.disconnect()
  }, [row, card])

  return createPortal(
    <section ref={card} id={id} className="work-file-peek ds-no-drag" aria-label={t('workFilePeekLabel', { name: file.name })}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} onBlur={onBlur}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const buttons = event.currentTarget.querySelectorAll('button')
        if (event.shiftKey && event.target === buttons[0]) {
          event.preventDefault()
          row.querySelector<HTMLButtonElement>('.work-file-eye')?.focus({ preventScroll: true })
        } else if (!event.shiftKey && event.target === buttons[buttons.length - 1]) {
          event.preventDefault()
          row.querySelector<HTMLButtonElement>('.work-tree-more')?.focus({ preventScroll: true })
        }
      }}>
      <div className="work-file-peek-top">
        <WorkFileName name={file.name} />
        <button type="button" aria-label={t('workPeekClose')} title={t('workPeekClose')} onClick={onClose}>
          <X size={15} aria-hidden />
        </button>
      </div>
      <div className="work-file-peek-thumb" aria-hidden inert>
        <div className="work-file-peek-page">
          <WorkFilePeekThumbnail workspaceRoot={workspaceRoot} path={file.path} position={position}
            size={file.size} mtimeMs={file.mtimeMs} />
          {position ? <span className="work-file-bookmark" /> : null}
        </div>
      </div>
      {position ? (
        <div className="work-file-peek-progress">
          <History size={14} strokeWidth={1.75} aria-hidden />{t('workFilePeekLast')}
          <b>{position.page ? t('workFilePeekPage', { page: position.page, total: position.pages })
            : `${Math.max(1, Math.round(position.ratio * 100))}%`}</b>
        </div>
      ) : null}
      <button type="button" className="work-file-peek-read" onClick={() => {
        onClose()
        void openWorkReadingFile(workspaceRoot, file.path)
      }}>
        {t(position ? 'workFilePeekContinue' : 'workFilePeekStart')} <ArrowUpRight size={15} aria-hidden />
      </button>
    </section>, document.body
  )
}
