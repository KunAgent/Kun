import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Languages, Loader2, Settings2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { PAPER_SELECTION_LIMIT, translatePaperSelection, translatePaperText } from '../../../paper/paper-translate-actions'
import { CopyTranslation } from '../../chat/translation/TranslationMenu'
import { PaperTranslateSettingsDialog } from './PaperTranslateSettingsDialog'
import type { PendingPaperSelection } from './use-paper-selection'

type Props = {
  text: string
  sentence?: string
  /** Only a real PDF selection has geometry suitable for a saved translation mark. */
  selection?: PendingPaperSelection
  abstract?: boolean
  /** Never automatically send locally authored text to the paper translator. */
  manualOnly?: boolean
  onClose?: () => void
  onStart?: () => void
}

type Result = { ok: true; translation: string } | { ok: false; code?: string; message: string }
const action = 'inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-accent hover:bg-ds-hover disabled:opacity-50'

/** The caller keys each selection separately, including repeated words on different pages. */
export function PaperTranslateCard({ text, sentence, selection, abstract, manualOnly, onClose, onStart }: Props): ReactElement {
  const { t } = useTranslation('common')
  const auto = useWriteWorkspaceStore((s) => s.paperMode.translate.autoTranslateSelection)
  const [settings, setSettings] = useState(false)
  const [request, setRequest] = useState<{ source: string; language: string } | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const tooLong = text.length > PAPER_SELECTION_LIMIT
  const limit = t('writePaperReaderTranslateTooLong', { count: text.length })
  const label = abstract ? t('paperTranslateAbstract') : t('writePaperReaderTranslate')

  function cancel(): void {
    controller.current?.abort()
    controller.current = null
  }
  useLayoutEffect(() => cancel, [])

  const start = useCallback((source: string): void => {
    cancel()
    controller.current = new AbortController()
    const { signal } = controller.current
    setRequest({ source, language: useWriteWorkspaceStore.getState().paperMode.translate.targetLanguage })
    setResult(null)
    onStart?.()
    // The expanded sentence has no matching PDF rects. Never attach it to the word's mark.
    const job = selection && source === text && selection.rects.length <= 64 && selection.localRects.every((r) => r.page === selection.page)
      ? translatePaperSelection({ ...selection, signal })
      : translatePaperText(source)
    void job.then((value) => { if (!signal.aborted) setResult(value) }).catch(() => {
      if (!signal.aborted) setResult({ ok: false, message: t('chatTr.error.failed') })
    })
  }, [selection, text, onStart, t])

  // Auto mode is opt-in. Don't race a manual click, opening settings or a new selection.
  useEffect(() => {
    if (!auto || manualOnly || abstract || request || dismissed || settings || tooLong || !text.trim()) return
    const timer = window.setTimeout(() => start(text), 300)
    return () => window.clearTimeout(timer)
  }, [auto, manualOnly, abstract, request, dismissed, settings, tooLong, text, start])

  function close(): void {
    cancel()
    setRequest(null)
    setDismissed(true)
    onClose?.()
  }
  const failed = result?.ok === false
  const configure = <button type="button" className="write-pdf-icon-button shrink-0" title={t('writePaperTranslateSettingsTitle')}
    aria-label={t('writePaperTranslateSettingsTitle')} onClick={() => setSettings(true)}><Settings2 size={14} /></button>
  return <>
    {!request ? <div className="flex flex-wrap items-center gap-0.5">
      <button type="button" className={action} disabled={tooLong} title={tooLong ? limit : label} onClick={() => start(text)}>
        <Languages size={15} />{label}
      </button>
      {!abstract && configure}
      {tooLong && <span className="basis-full px-1 text-[11px] leading-4 text-ds-muted">{limit}</span>}
    </div> : <section data-reading-output="" data-paper-translation="" className="min-w-0 select-text text-left [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center gap-1 text-[11.5px] text-ds-muted">
        <Languages size={15} className="shrink-0 text-accent" />
        <span className="mr-auto">{t(request.language === 'zh' ? 'writePaperLanguageZh' : 'writePaperLanguageEn')} · {t('paperSpaceTranslation')}</span>
        {configure}
        <button type="button" className="write-pdf-icon-button" aria-label={t('chatTr.collapse')} title={t('chatTr.collapse')} onClick={close}><X size={14} /></button>
      </header>
      {!abstract && <p className="mb-1 max-h-24 overflow-y-auto overscroll-contain whitespace-pre-wrap text-[12.5px] leading-5 text-ds-muted">{request.source}</p>}
      <div role="status" aria-live="polite" className="max-h-60 overflow-y-auto overscroll-contain whitespace-pre-wrap text-[14px] leading-[1.7] text-ds-ink">
        {!result ? <span className="flex items-center gap-1.5 py-1 text-xs text-ds-muted"><Loader2 size={14} className="motion-safe:animate-spin" />{t('writePaperReaderTranslating')}</span>
          : result.ok ? <span lang={request.language}>{result.translation}</span>
            : <span className="text-xs text-ds-muted">{result.code === 'config' ? t('writePaperTranslateNoModel') : t('chatTr.error.failed')}</span>}
      </div>
      <footer className="mt-1 flex flex-wrap items-center justify-between gap-1 text-xs text-ds-muted">
        {failed && (result.code === 'config'
          ? <button type="button" className={action} onClick={() => setSettings(true)}>{t('writePaperTranslateConfigure')}</button>
          : <button type="button" className={action} onClick={() => start(request.source)}>{t('paperWorkspaceRetry')}</button>)}
        {sentence && request.source !== sentence && <button type="button" className={action} onClick={() => start(sentence)}>{t('chatTr.sentence')}</button>}
        {result?.ok && <CopyTranslation key={request.source} text={result.translation} />}
      </footer>
    </section>}
    {settings && createPortal(<PaperTranslateSettingsDialog onClose={() => setSettings(false)} retry={Boolean(failed)}
      onSaved={() => { if (failed && request) start(request.source) }} />, document.fullscreenElement ?? document.body)}
  </>
}
