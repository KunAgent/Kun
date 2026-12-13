import { useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Check, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { DESIGN_SYSTEM_PRESETS } from '@shared/app-settings'
import { DESIGN_SYSTEM_DISPLAY, DESIGN_SYSTEM_LABEL } from '../../../design/design-context'
import { patternCatalog, selectPatterns } from '../../../design/patterns'
import { compilePatterns } from '../../../design/patterns/compile'
import { useChatStore } from '../../../store/chat-store'
import { setComposerDraft, useComposerDraftText } from '../../../store/composer-draft-store'
import { focusActiveDesignComposer } from '../useDesignComposerContextState'

type Entry = { id: string; name: string; detail: string; keywords: string; example?: string; avoid?: string }
const styles: Entry[] = DESIGN_SYSTEM_PRESETS.filter(id => id !== 'none').map(id => ({
  id, name: DESIGN_SYSTEM_DISPLAY[id], detail: DESIGN_SYSTEM_LABEL[id], keywords: id
}))
const patterns: Entry[] = patternCatalog.map(card => ({
  id: card.id, name: card.name, example: card.example, avoid: card.counterexample,
  keywords: Object.values(card.matches).flat().join(' '),
  detail: compilePatterns('manual', card)?.cards[0].body ?? card.rules.join('\n')
}))

export function resourceDraft(current: string, block: string): string {
  if (current.includes(block)) return current
  return current.trim() ? `${current}\n\n${block}` : block
}

type Props = { kind: 'styles' | 'patterns'; onClose: () => void }
export default function CanvasResourceLibrary({ kind, onClose }: Props): ReactElement {
  const { t } = useTranslation('common')
  const dialog = useRef<HTMLDialogElement>(null)
  const draft = useComposerDraftText()
  const locked = useChatStore(s => Boolean(s.threads.find(thread => thread.id === s.activeThreadId)?.designProfile))
  const isPattern = kind === 'patterns'
  const title = isPattern ? t('canvasPatterns') : t('designStyle')
  const entries = isPattern ? patterns : styles
  const recommended = isPattern ? selectPatterns(draft)?.cards[0].id : undefined
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState('')
  const results = entries.filter(item => [item.id, item.name, item.keywords, item.example, item.detail]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const entry = results.find(item => item.id === (choice || recommended)) ?? results[0]
  const block = entry ? `${t('canvasResourcePrompt')}\n${entry.detail}` : ''
  const add = (): void => {
    if (!entry || locked) return
    setComposerDraft(current => resourceDraft(current, block))
    onClose()
    requestAnimationFrame(() => focusActiveDesignComposer())
  }
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return createPortal(
    <dialog ref={dialog} aria-label={title} className="pointer-events-auto m-auto w-[700px] max-w-[94vw] overflow-hidden rounded-2xl border border-ds-border bg-ds-elevated text-[13px] text-ds-ink shadow-2xl backdrop:bg-black/25"
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
      onCancel={event => { event.preventDefault(); onClose() }}>
      <div className="flex max-h-[88vh] flex-col">
        <header className="flex items-center gap-2 px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2><span className="text-ds-muted">{results.length} / {entries.length}</span>
          <button type="button" aria-label={t('close')} className="ml-auto rounded-lg p-1.5 hover:bg-ds-hover" onClick={onClose}><X size={16} /></button>
        </header>
        <label className="mx-4 mb-3 flex items-center gap-2 rounded-lg border border-ds-border px-3 py-2 focus-within:border-accent">
          <Search size={15} className="text-ds-muted" />
          <input type="search" autoFocus className="min-w-0 flex-1 bg-transparent outline-none" aria-label={t('canvasResourceSearch')}
            placeholder={t('canvasResourceSearch')} value={query} onChange={e => { setQuery(e.target.value); setChoice('') }} />
        </label>
        {entry ? <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border-y border-ds-border sm:h-[390px] sm:grid-cols-[210px_1fr] sm:grid-rows-1">
          <div className="flex max-h-32 flex-wrap gap-1 overflow-auto bg-ds-surface-subtle p-2 sm:block sm:max-h-none sm:space-y-1">
            {results.map(item => <button key={item.id} type="button" aria-pressed={entry.id === item.id} onClick={() => setChoice(item.id)}
              className={`flex items-center gap-1 rounded-lg px-3 py-2 text-left sm:w-full ${entry.id === item.id ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-ds-hover'}`}>
              {item.name}{recommended === item.id && <span className="ml-auto text-xs text-accent">{t('designPatternAuto')}</span>}
            </button>)}
          </div>
          <article key={entry.id} className="overflow-auto p-5 leading-6">
            <h3 className="mb-2 text-base font-semibold">{entry.name}</h3>
            {entry.example && <p className="mb-3 rounded-lg bg-ds-surface-subtle p-3">{entry.example}</p>}
            <p className="whitespace-pre-line">{entry.detail.replace(`${entry.name}\n`, '').split('\n示例（')[0]}</p>
            {entry.avoid && <p className="mt-3 border-t border-ds-border pt-3 text-ds-muted">{t('canvasPatternAvoid')} · {entry.avoid}</p>}
          </article>
        </div> : <p role="status" className="p-10 text-center text-ds-muted">{t('canvasResourceEmpty')}</p>}
        <footer className="flex flex-wrap items-center justify-end gap-3 px-4 py-3">
          <span className="mr-auto text-xs text-ds-muted">{locked ? t('designProfileLocked') : t('canvasResourceDraftHint')}</span>
          <button type="button" disabled={!entry || locked || draft.includes(block)} onClick={add}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 font-medium text-white disabled:opacity-50">
            {entry && draft.includes(block) && <Check size={14} />}{t('canvasResourceDraft')}
          </button>
        </footer>
      </div>
    </dialog>, document.body
  )
}
