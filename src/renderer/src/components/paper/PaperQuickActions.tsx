import type { ReactElement } from 'react'
import { BookOpen, Download, Loader2, RefreshCw, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ImportCandidate } from '../../paper/paper-import-plan'
import type { PaperSpaceItem } from '../../paper/paper-space-store'
import { openPaperSpaceItem } from '../../paper/paper-space'
import './paper-quick-actions.css'
import {
  candidateItem, hasPdfSource, paperActionKey, runPaperAction, usePaperQuickActions
} from '../../paper/paper-quick-actions'

/** Always visible, including on touch. Unstarring never removes a library item. */
export function PaperQuickActions({ target, placement = 'result', disabled = false }: {
  target: ImportCandidate | PaperSpaceItem
  placement?: 'result' | 'library' | 'reader'
  disabled?: boolean
}): ReactElement {
  const { t } = useTranslation('common')
  const item = 'entry' in target ? target : candidateItem(target)
  const key = paperActionKey(item ?? target)
  const star = usePaperQuickActions((s) => s.jobs[`favorite:${key}`])
  const pdf = usePaperQuickActions((s) => s.jobs[`download:${key}`])
  const title = 'entry' in target ? target.entry.meta.title : target.title
  const favorite = Boolean(item?.entry.favorite)
  const starTitle = t(favorite ? 'paperUnfavorite' : 'paperFavorite')
  const ready = Boolean(item?.entry.hasPdf && item.entry.meta.pdfFile)
  const fetching = pdf?.phase === 'downloading' || pdf?.phase === 'queued'
  const failed = pdf?.phase === 'failed' && !ready
  const downloadable = !ready && (fetching || failed || (item && hasPdfSource(item)) || hasPdfSource(target))
  const pdfTitle = t(pdf?.phase === 'queued' ? 'paperImportStatus_queued' : fetching ? 'paperPdfDownloading'
    : failed ? 'paperPdfRetry' : 'writePaperDownloadPdf')
  const readTitle = t('paperReadPdf')
  return (
    <span className="paper-quick" data-paper-quick-actions={placement} aria-live="polite">
      <button type="button" title={starTitle} aria-pressed={favorite} aria-label={`${starTitle}: ${title}`}
        disabled={disabled || star?.phase === 'saving'} onClick={() => void runPaperAction(target, 'favorite')}
        className="paper-quick-star">
        {star?.phase === 'saving' ? <Loader2 size={16} className="motion-safe:animate-spin" />
          : <Star size={16} fill={favorite ? 'currentColor' : 'none'} />}
        {placement === 'result' ? <span>{t(favorite ? 'paperFavorited' : 'paperFavorite')}</span> : null}
      </button>
      {ready ? item && placement !== 'reader' ? (
        <button type="button" className="paper-quick-pdf" title={readTitle} aria-label={`${readTitle}: ${title}`}
          disabled={disabled} onClick={() => void openPaperSpaceItem(item)}>
          <BookOpen size={16} /><span>{readTitle}</span>
        </button>
      ) : null : downloadable ? (
        <button type="button" className="paper-quick-pdf" title={pdfTitle} aria-label={`${pdfTitle}: ${title}`}
          disabled={disabled || fetching} aria-busy={fetching} onClick={() => void runPaperAction(target, 'download')}>
          {fetching ? <Loader2 size={16} className="motion-safe:animate-spin" /> : failed ? <RefreshCw size={16} /> : <Download size={16} />}
          <span>{pdfTitle}</span>
        </button>
      ) : placement !== 'library' ? <span className="paper-quick-unavailable">{t('paperNoPdfSource')}</span> : null}
      {star?.phase === 'failed' ? <span role="alert" className="break-words text-[11px] text-red-600 dark:text-red-300">
        {t('writePaperErrorGeneric', { message: star.message })}
      </span> : null}
      {failed ? <span role="alert" title={pdf.message} className="break-words text-[11px] text-amber-700 dark:text-amber-300">
        {pdf.noPdf ? t('paperNoPdfSource') : t('paperImportPdfFailed', { message: pdf.message })}
      </span> : null}
    </span>
  )
}
