import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Languages, Loader2, Settings2, X } from 'lucide-react'
import { isLookupWord, translationConfigured, type ChatTranslationResult } from '@shared/chat-translation'
import type { TimelineSelectionSnapshot } from '../timeline-selection'
import { startTranslation, useChatTranslation } from './chat-translation'
import { CopyTranslation } from './TranslationMenu'
import { readingRoute, sourceLanguage, useReadingSession } from './ReadingSession'

type Props = {
  snapshot: TimelineSelectionSnapshot
  close: () => void
  children: ReactNode
  buttonClass: string
}
const action = 'flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-ds-hover hover:text-ds-ink'

export function SelectionTranslation(props: Props) {
  const translation = useChatTranslation()
  if (!translation || !props.snapshot.translation) return props.children
  const { sourceBlockId, text, translation: { sentence } } = props.snapshot
  const key = JSON.stringify([sourceBlockId, text, sentence, readingRoute(translation.settings)])
  return <SelectionCard key={key} {...props} translation={translation} />
}

function SelectionCard({ snapshot, close, children, buttonClass, translation }: Props & {
  translation: NonNullable<ReturnType<typeof useChatTranslation>>
}) {
  const { t } = useTranslation('common')
  const session = useReadingSession()
  const { settings, openSettings } = translation
  const { text, sourceBlockId } = snapshot
  const selected = text.trim()
  const sentence = snapshot.translation?.sentence
  const showAll = sourceBlockId && session?.replies.get(sourceBlockId)
  const [mode, setMode] = useState<'word' | 'sentence' | null>(() =>
    settings.autoSelection && translationConfigured(settings) ? 'word' : null)
  const [result, setResult] = useState<ChatTranslationResult | null>(null)
  const [attempt, retry] = useState(0)
  const [term, setTerm] = useState('')
  const whole = mode === 'sentence'
  const word = !whole && selected.length <= 80 && isLookupWord(selected)
  const target = settings.readingLanguage
  useEffect(() => {
    if (!mode) return
    let disposed = false
    setResult(null)
    const job = startTranslation(settings, {
      kind: 'selection', text: whole && sentence ? sentence : selected, context: whole ? undefined : sentence
    })
    void job.result.then((value) => { if (!disposed) setResult(value) })
    return () => { disposed = true; job.cancel() }
  }, [mode, attempt, settings, whole, selected, sentence])
  const configure = () => { close(); openSettings() }
  if (!mode) return <>
    <button type="button" className={buttonClass} data-translate-selection="" onClick={() => translationConfigured(settings) ? setMode('word') : configure()}>
      <Languages size={15} />{t('chatTr.translate')}
    </button>
    <span aria-hidden className="mx-0.5 h-4 w-px bg-ds-border" />
    {children}
  </>
  const next = `${action} ds-translation-link font-medium`
  return <div className={`${word ? 'w-[344px]' : 'w-[410px]'} min-w-0 max-w-full whitespace-normal text-[13px] text-ds-ink [overflow-wrap:anywhere]`}>
    <div className="flex items-center gap-2 border-b border-ds-border px-3 py-2 text-xs text-ds-muted">
      <Languages className="ds-translation-link" size={16} />{t(`chatTr.${sourceLanguage(target)}`)} <ArrowRight size={12} /> {t(`chatTr.${target}`)}
      <button type="button" className={`ml-auto ${action}`} aria-label={t('chatTr.settings')} onClick={configure}><Settings2 size={14} /></button>
      <button type="button" className={action} aria-label={t('chatTr.close')} onClick={close}><X size={15} /></button>
    </div>
    <div className="px-4 py-3 text-[16px] leading-[1.72]" role="status" data-selection-translation={word ? 'word' : 'sentence'}>
      {word && <strong className="mr-2 text-[20px] font-semibold leading-snug tracking-tight">{selected}</strong>}
      {!result ? <Loader2 className="inline animate-spin" size={15} /> : result.ok ? <>
        {word && result.partOfSpeech && <i className="mr-2 text-[13px] text-ds-muted">{result.partOfSpeech}</i>}
        {word ? <strong lang={target} className="border-l border-ds-border pl-2.5 font-semibold">{result.text}</strong>
          : <span lang={target} className="whitespace-pre-wrap">{highlightTerm(result.text, term)}</span>}
        {word && result.explanation && <p lang={target} className="mt-1.5 text-[13.5px] text-ds-muted">{result.explanation}</p>}
      </> : <span className="text-sm text-ds-muted">
        {t(`chatTr.error.${result.code}`)}
        {!['unchanged', 'limit', 'config'].includes(result.code) && <button type="button" className={next} onClick={() => retry((i) => i + 1)}>{t('chatTr.retry')}</button>}
      </span>}
    </div>
    <div className="mx-1 flex flex-wrap items-center justify-between gap-1 border-t border-ds-border px-2 py-2 text-[12.5px] text-ds-muted">
      {!whole && sentence ? <button type="button" className={next} onClick={() => {
        setTerm(result?.ok ? result.text : '')
        setResult(null)
        setMode('sentence')
      }}>{t('chatTr.sentence')}<ArrowRight size={14} /></button>
        : showAll && <button type="button" className={next} onClick={() => { close(); showAll() }}><Languages size={14} />{t('chatTr.whole')}</button>}
      {result?.ok && <CopyTranslation text={result.text} />}
    </div>
    {settings.autoSelection && <div className="flex flex-wrap items-center border-t border-ds-border p-1">{children}</div>}
  </div>
}

// Highlight only a literal match. Never change the returned sentence or its clipboard value.
function highlightTerm(sentence: string, term: string) {
  const at = term ? sentence.indexOf(term) : -1
  if (at < 0) return sentence
  return <>{sentence.slice(0, at)}<strong className="ds-translation-link font-semibold">{term}</strong>{sentence.slice(at + term.length)}</>
}
