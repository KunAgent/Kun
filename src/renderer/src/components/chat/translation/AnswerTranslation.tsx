import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Languages, Loader2, RotateCw, Settings2, X } from 'lucide-react'
import { usePublishedToast } from '../../../toast/use-published-toast'
import { ActionLabel } from '../ActionLabel'
import { useTranslation } from 'react-i18next'
import { CHAT_TRANSLATION_MAX_CHARS, translationConfigured, type ChatLanguage, type ChatTranslationError } from '@shared/chat-translation'
import { saveTranslationSettings, serviceName, startTranslation } from './chat-translation'
import { CopyTranslation, TranslationMenu } from './TranslationMenu'
import { sourceLanguage, useReadingSession } from './ReadingSession'
import { PROSE, readingParagraphs } from './reading-text'

type Props = { root: RefObject<HTMLDivElement | null>; blockId: string; turnId: string; source: string }
type Session = NonNullable<ReturnType<typeof useReadingSession>>
type Mode = { kind: 'all' | 'auto' } | { kind: 'hover'; element: Element }
type Lines = { element: Element; text: string }[]
const control = 'inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-ds-hover hover:text-ds-ink'

function ReadingLanguage({ target }: { target: ChatLanguage }) {
  const { t } = useTranslation('common')
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle')
  return <>
    <label className="flex flex-wrap items-center gap-2 border-b border-ds-border px-3 py-2">
      <Languages size={16} className="text-ds-muted" />{t('chatTr.readingLanguage')}
      <select className="ml-auto min-w-0 cursor-pointer rounded-md bg-transparent px-1.5 py-1 text-ds-muted hover:bg-ds-hover"
        value={target} disabled={status === 'saving'} onChange={async (event) => {
          setStatus('saving')
          try {
            await saveTranslationSettings({ readingLanguage: event.target.value as ChatLanguage })
            setStatus('idle')
          } catch { setStatus('failed') }
        }}>
        <option value="zh">{t('chatTr.zh')}</option>
        <option value="en">{t('chatTr.en')}</option>
      </select>
    </label>
    {status === 'failed' && <p role="alert" className="px-3 pt-2 text-xs text-ds-status-danger">{t('chatTr.saveFailed')}</p>}
  </>
}

// React owns the Markdown paragraph (which may be a single text child).
// Give the portal its own leaf so closing it cannot remove Markdown content.
function TranslationLine({ element, text, target, onClose }: Lines[number] & {
  target: string
  onClose?: () => void
}) {
  const { t } = useTranslation('common')
  const [slot] = useState(() => document.createElement('span'))
  useLayoutEffect(() => {
    slot.dataset.readingOutput = ''
    slot.lang = target
    slot.className = 'ds-reading-line'
    element.insertBefore(slot, element.querySelector(':scope > :is(ul, ol)'))
    return () => slot.remove()
  }, [element, slot, target])
  return createPortal(<>{text}{onClose && (
    <button type="button" aria-label={t('chatTr.close')} className={control} onClick={onClose}><X size={14} /></button>
  )}</>, slot)
}

// Only the failed answer publishes a card. Retrying stays on the original
// trigger so a full dock or a dismissed notification cannot strand the user.
function ReadingError({ blockId, message }: { blockId: string; message: string }) {
  usePublishedToast({ id: `reading:${blockId}`, tone: 'error', title: message })
  return null
}

/** Attached only to settled, final answers. No translation state is stored in chat blocks. */
export function AnswerTranslation(props: Props) {
  const session = useReadingSession()
  return session ? <AnswerControls key={session.scope} {...props} session={session} /> : null
}

function AnswerControls({ root, blockId, turnId, source, session }: Props & { session: Session }) {
  const { t } = useTranslation('common')
  const { settings, openSettings, automatic, replies, claim } = session
  const target = settings.readingLanguage
  const [mode, setMode] = useState<Mode | null>(null)
  const [lines, setLines] = useState<Lines>([])
  const [error, setError] = useState<ChatTranslationError | null>(null)
  const cache = useRef(new Map<string, string>())
  const start = useCallback(() => {
    if (!translationConfigured(settings)) return openSettings()
    setMode({ kind: 'all' })
  }, [openSettings, settings])
  useLayoutEffect(() => {
    cache.current.clear()
    setMode(null)
  }, [blockId, source])
  useEffect(() => {
    replies.set(blockId, start)
    if (claim(turnId)) setMode({ kind: 'auto' })
    return () => { replies.delete(blockId) }
  }, [blockId, claim, replies, start, turnId])

  useEffect(() => {
    const answer = root.current
    if (!answer || !settings.hoverParagraph || !translationConfigured(settings) || (mode && mode.kind !== 'hover')) return
    let timer: number | undefined
    let last: Element | null = null
    const clear = () => { window.clearTimeout(timer); last = null }
    const move = (event: MouseEvent) => {
      if (!event.altKey || event.buttons || !(event.target instanceof Element)) return clear()
      const element = event.target.closest(PROSE)
      if (last === element) return
      clear()
      last = element
      if (element && element !== mode?.element) timer = window.setTimeout(() => setMode({ kind: 'hover', element }), 280)
    }
    answer.addEventListener('mousemove', move)
    answer.addEventListener('mouseleave', clear)
    window.addEventListener('keyup', clear)
    return () => {
      clear()
      answer.removeEventListener('mousemove', move)
      answer.removeEventListener('mouseleave', clear)
      window.removeEventListener('keyup', clear)
    }
  }, [mode, root, settings])

  useEffect(() => {
    const answer = root.current
    setLines([]); setError(null)
    if (!answer || !mode) return
    if (mode.kind === 'hover' && !settings.hoverParagraph) { setMode(null); return }
    let disposed = false
    let job: ReturnType<typeof startTranslation> | undefined
    // Wait for lazy Markdown and the buffered stream tail. Never translate Suspense fallback text.
    let observer: MutationObserver | undefined
    const run = async () => {
      observer?.disconnect()
      const items = readingParagraphs(answer, target, mode.kind === 'auto', mode.kind === 'hover' ? mode.element : undefined)
      if (!items.length) {
        if (mode.kind === 'all') setError('unchanged')
        else setMode(null)
        return
      }
      if (items.length > 80 || items.reduce((n, item) => n + item.text.length, 0) > CHAT_TRANSLATION_MAX_CHARS) {
        setError('limit'); return
      }
      const translated: Lines = []
      for (const item of items) {
        let text = cache.current.get(item.text)
        if (!text) {
          job = startTranslation(settings, { kind: 'paragraph', text: item.text })
          const result = await job.result
          job = undefined
          if (disposed || !answer.contains(item.element)) return
          if (!result.ok) {
            if (result.code === 'unchanged') continue
            setError(result.code); return
          }
          text = result.text
          cache.current.set(item.text, text)
        }
        translated.push({ element: item.element, text })
      }
      if (translated.length) setLines(translated)
      else if (mode.kind === 'all') setError('unchanged')
      else setMode(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && mode.kind === 'hover') setMode(null)
    }
    const timeout = window.setTimeout(() => {
      observer?.disconnect(); setError('timeout')
    }, 30_000)
    const ready = () => {
      if (answer.querySelector('[aria-busy="true"], [data-assistant-plain]')) return
      window.clearTimeout(timeout)
      void run()
    }
    observer = new MutationObserver(ready)
    observer.observe(answer, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'] })
    ready()
    window.addEventListener('keydown', escape)
    return () => {
      disposed = true
      job?.cancel(); observer?.disconnect(); window.clearTimeout(timeout)
      window.removeEventListener('keydown', escape)
    }
  }, [mode, root, settings, target])

  const busy = !!mode && !error && !lines.length
  useEffect(() => {
    if (busy && mode?.kind === 'auto' && !automatic) setMode(null)
  }, [automatic, busy, mode])
  const full = mode && mode.kind !== 'hover' && lines.length > 0
  const hide = () => setMode(null)
  const retry = () => setMode(mode && { ...mode })
  const retryable = error && !['unchanged', 'limit', 'config'].includes(error)
  const message = error ? t(`chatTr.error.${error}`) : undefined
  const labels = [t('chatTr.bilingual'), t('chatTr.cancel'), t('chatTr.collapse'), t('chatTr.retry'), t('chatTr.close')]
  const action = error ? (retryable ? 3 : 4) : busy ? 1 : full ? 2 : 0
  const Icon = error ? (retryable ? RotateCw : X) : busy ? Loader2 : Languages
  return <>
    {mode && lines.map((line, index) => (
      <TranslationLine key={index} {...line} target={target} onClose={mode.kind === 'hover' ? hide : undefined} />
    ))}
    {message && <ReadingError blockId={blockId} message={message} />}
    <span data-reading-active={!!mode || automatic || undefined} className="ds-reading-toggle inline-flex items-center gap-0.5 rounded-lg text-xs text-ds-muted">
      <button type="button" className={`${control} min-w-0`} data-assistant-action="translation"
        aria-label={labels[action]} aria-pressed={!!full} aria-description={message} title={message}
        onClick={retryable ? retry : busy || full || error ? hide : start}>
        <Icon aria-hidden className={`shrink-0 ${busy ? 'motion-safe:animate-spin' : ''}`} size={14} />
        <ActionLabel labels={labels} active={action} />
      </button>
      <TranslationMenu label={t('chatTr.readOptions')} preferredWidth={348} icon={<ChevronDown size={13} />}>
        {(close) => <>
          {error && <button type="button" className={control} onClick={() => { hide(); close() }}>
            <X size={14} />{t('chatTr.close')}
          </button>}
          <ReadingLanguage target={target} />
          <button type="button" role="switch" aria-checked={automatic} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-ds-hover" onClick={() => { session.toggle(); close() }}>
            <span className="flex-1">{t('chatTr.auto', { language: t(`chatTr.${sourceLanguage(target)}`) })}</span>
            <span className={`flex h-5 w-9 items-center rounded-full px-[3px] ${automatic ? 'justify-end bg-accent' : 'bg-ds-border'}`}><span className="size-3.5 rounded-full bg-white shadow-sm" /></span>
          </button>
          <p className="whitespace-normal px-3 pb-2 text-xs leading-relaxed text-ds-muted [overflow-wrap:anywhere]">{translationConfigured(settings) ? t('chatTr.autoHint', { service: serviceName(settings) }) : t('chatTr.privacy.unset')}</p>
          <button type="button" className={`${control} w-full gap-2 border-t border-ds-border px-3 py-2`} onClick={() => { close(); openSettings() }}><Settings2 size={15} />{t('chatTr.settings')}</button>
        </>}
      </TranslationMenu>
    </span>
    {full && root.current && createPortal(
      <div className="flex justify-end text-xs text-ds-muted" data-reading-copy="">
        <CopyTranslation text={lines.map((line) => line.text).join('\n\n')} />
      </div>, root.current
    )}
  </>
}
