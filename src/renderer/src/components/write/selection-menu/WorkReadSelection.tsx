import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Settings2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useWriteWorkspaceStore } from '../../../write/write-workspace-store'
import { PAPER_SELECTION_LIMIT, translatePaperText } from '../../../paper/paper-translate-actions'
import { CopyTranslation } from '../../chat/translation/TranslationMenu'
import { PaperTranslateSettingsDialog } from '../../paper/reader/PaperTranslateSettingsDialog'
import { selectedPdfSentence } from '../../paper/reader/paper-sentence'
import { SelectionActionStrip } from './SelectionActionStrip'
import type { SelectionMenuProps } from './menu-types'

type Translation = {
  source: string
  language: string
  result?: Awaited<ReturnType<typeof translatePaperText>>
}

/** One instance per selection. Loose files use text translation, never paper marks. */
export function WorkReadSelection({ text, pdf, children, ...props }: SelectionMenuProps & {
  text?: string; pdf: boolean; children: ReactNode
}): ReactElement {
  const { t } = useTranslation('common')
  const root = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  const [settings, setSettings] = useState(false)
  const [translation, setTranslation] = useState<Translation | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [sentence] = useState(() => pdf && text ? selectedPdfSentence(text) : undefined)
  const auto = useWriteWorkspaceStore((state) => pdf && state.paperMode.translate.autoTranslateSelection)
  const tooLong = Boolean(text && text.length > PAPER_SELECTION_LIMIT)
  const { onDismiss, onReleaseSelection } = props

  function translate(source: string): void {
    const request = { source, language: useWriteWorkspaceStore.getState().paperMode.translate.targetLanguage }
    setTranslation(request)
    if (source.length > PAPER_SELECTION_LIMIT) return
    void translatePaperText(source).then((result) => {
      setTranslation((current) => current === request ? { ...request, result } : current)
    })
  }
  useEffect(() => {
    if (!auto || !text?.trim() || tooLong || dismissed || settings || translation) return
    const timer = window.setTimeout(() => translate(text), 300)
    return () => window.clearTimeout(timer)
  }, [auto, text, tooLong, dismissed, settings, translation])

  function collapse(): void {
    setDismissed(true)
    setTranslation(null)
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || settings) return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('input,textarea,select,[role="dialog"],.write-selection-menu-flyout,.work-read-chapters')) return
      if (target !== document.body && !target?.closest?.('.write-selection-menu,.write-workspace-view,.write-rich-editor,.write-pdf-viewer')) return
      event.preventDefault()
      if (event.repeat) return
      if (more) {
        setMore(false)
        root.current?.querySelector<HTMLButtonElement>('[data-selection-action="more"]')?.focus({ preventScroll: true })
      } else if (translation) collapse()
      else { onDismiss?.(); onReleaseSelection?.() }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [settings, more, translation, onDismiss, onReleaseSelection])

  const result = translation?.result
  const configure = text && <button type="button" className="write-pdf-icon-button"
    aria-label={t('writePaperTranslateSettingsTitle')} title={t('writePaperTranslateSettingsTitle')}
    onClick={() => setSettings(true)}><Settings2 size={14} /></button>
  return <div className="work-read-selection" ref={root}>
    <SelectionActionStrip {...props} editEnabled={false} readingActions onDone={() => onReleaseSelection?.()}
      onTranslate={text ? () => translation ? collapse() : translate(text) : undefined}
      translating={Boolean(translation)} more={more} onMore={() => setMore(!more)} />
    {translation && <section className="work-read-translation" data-reading-output="" data-paper-translation="">
      <header><span>{t(translation.language === 'zh' ? 'writePaperLanguageZh' : 'writePaperLanguageEn')} · {t('paperSpaceTranslation')}</span>
        {configure}
        <button type="button" className="write-pdf-icon-button" aria-label={t('chatTr.collapse')} onClick={collapse}><X size={14} /></button>
      </header>
      {tooLong ? <div role="status">{t('writePaperReaderTranslateTooLong', { count: text?.length })}</div> : <>
        <p>{translation.source}</p>
        <div role="status" aria-live="polite">{!result ? t('writePaperReaderTranslating') : result.ok
          ? <span lang={translation.language}>{result.translation}</span>
          : t(result.code === 'config' ? 'writePaperTranslateNoModel' : 'chatTr.error.failed')}</div>
        <footer>
          {result?.ok === false && (result.code === 'config'
            ? <button type="button" onClick={() => setSettings(true)}>{t('writePaperTranslateConfigure')}</button>
            : <button type="button" onClick={() => translate(translation.source)}>{t('paperWorkspaceRetry')}</button>)}
          {sentence && sentence !== translation.source && <button type="button" onClick={() => translate(sentence)}>{t('chatTr.sentence')}</button>}
          {result?.ok && <CopyTranslation key={translation.source} text={result.translation} />}
        </footer>
      </>}
    </section>}
    {more && <div className="work-read-more">
      {!translation && configure}
      {children}
    </div>}
    {settings && createPortal(<PaperTranslateSettingsDialog onClose={() => setSettings(false)} retry={result?.ok === false}
      onSaved={() => { if (translation && result?.ok === false) translate(translation.source) }} />, document.fullscreenElement ?? document.body)}
  </div>
}
