import { useEffect, useState, type ReactElement } from 'react'
import { Columns2, Loader2, Settings2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PdfTextBlock } from '../../../paper/pdf-text-blocks'
import type { usePaperPageTranslate } from './use-paper-page-translate'
import { CopyTranslation } from '../../chat/translation/TranslationMenu'

/** A reader-local companion: the PDF stays mounted and is never painted over. */
export function PaperParallelReading({ page, translation, onClose, onSettings }: {
  page: number
  translation: ReturnType<typeof usePaperPageTranslate>
  onClose: () => void
  onSettings: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const { getPageBlocks, statusByPage, translationsByPage, translatePage } = translation
  const status = statusByPage.get(page) ?? 'idle'
  const [unavailable, setUnavailable] = useState(false)
  const [blocks, setBlocks] = useState<PdfTextBlock[] | null>(null)
  const translations = translationsByPage.get(page)
  useEffect(() => {
    let cancelled = false
    setUnavailable(false)
    void getPageBlocks(page).then(({ blocks }) => {
      if (!cancelled) setBlocks(blocks.filter((b) => b.kind !== 'reference' && b.text.trim()))
    }).catch(() => { if (!cancelled) setUnavailable(true) })
    return () => { cancelled = true }
  }, [page, getPageBlocks, status])
  useEffect(() => {
    if (status !== 'idle') return
    const timer = window.setTimeout(() => void translatePage(page, true), 450)
    return () => window.clearTimeout(timer)
  }, [status, page, translatePage])
  const text = blocks?.map((b) => translations?.[b.id]).filter(Boolean).join('\n\n')
  return <aside data-reading-output="" className="paper-parallel-pane flex min-h-0 min-w-0 basis-[42%] flex-col border-ds-border-muted bg-ds-card" aria-label={t('writePaperReaderMirror')}>
    <header className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ds-border-muted px-3 py-2 text-xs text-ds-muted">
      <Columns2 size={15} className="text-accent" />
      <span className="mr-auto">{t('writePdfPageLabel', { page })} · {t('paperSpaceTranslation')}</span>
      {text && <CopyTranslation text={text} />}
      <button type="button" className="write-pdf-icon-button" aria-label={t('writePaperTranslateSettingsTitle')} onClick={onSettings}><Settings2 size={15} /></button>
      <button type="button" className="write-pdf-icon-button" aria-label={t('chatTr.collapse')} onClick={onClose}><X size={15} /></button>
    </header>
    <div className="min-h-0 flex-1 select-text overflow-auto overscroll-contain px-4 pb-20 pt-4 text-[14px] leading-[1.85] text-ds-ink [overflow-wrap:anywhere]">
      {status === 'error' || unavailable ? <div role="alert" className="text-xs text-ds-muted">{t('chatTr.error.failed')}
        <button type="button" className="ml-2 text-accent" onClick={() => void translatePage(page, true)}>{t('writePaperReaderRetry')}</button>
      </div> : !blocks || status === 'translating' || status === 'idle' ? <div role="status" className="flex items-center gap-2 text-xs text-ds-muted"><Loader2 size={15} className="motion-safe:animate-spin" />{t('writePaperReaderTranslating')}</div>
        : blocks.length === 0 ? <p className="text-xs text-ds-muted">{t('paperPageNoText')}</p>
          : blocks.map((block) => <details key={block.id} className="group mb-4">
            <summary className={`cursor-pointer marker:text-ds-faint hover:text-accent ${block.kind === 'heading' ? 'text-base font-semibold' : ''}`}>{translations?.[block.id] || block.text}</summary>
            <p className="mt-1 border-l-2 border-accent-tint/40 pl-3 text-[13px] leading-relaxed text-ds-muted">{block.text}</p>
          </details>)}
    </div>
  </aside>
}
