import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Link2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ReaderRequest } from '@shared/web-reader'
import { useChatStore } from '../store/chat-store'

const ReaderBody = lazy(() => import('./WebReaderBody'))

type Props = {
  target?: () => ReaderRequest | undefined
  disabled?: boolean
  hint?: string
  onOpenChange?: (open: boolean) => void
}

export function WebReader({ target, disabled, hint, onOpenChange }: Props) {
  const { t } = useTranslation('common')
  const [opened, setOpened] = useState<{ input?: ReaderRequest; owner: string | null }>()
  const dialog = useRef<HTMLDialogElement>(null)
  const thread = useChatStore(s => s.activeThreadId)
  const change = useRef(onOpenChange)
  change.current = onOpenChange
  useEffect(() => {
    if (!opened) return
    if (thread !== opened.owner || disabled) { setOpened(undefined); return }
    const node = dialog.current
    change.current?.(true)
    node?.showModal()
    return () => { node?.close(); change.current?.(false) }
  }, [opened, thread, disabled])
  if (typeof window === 'undefined' || typeof window.kunGui?.readWebPage !== 'function') return null
  const label = t(target ? 'readerTitle' : 'readerImport')
  const close = () => setOpened(undefined)
  return <>
    <button type="button" title={hint || label} aria-label={label} disabled={disabled}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg text-xs text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-35 ${target ? 'size-7' : 'mt-2 h-7 bg-ds-hover px-2'}`}
      onClick={() => {
        let input: ReaderRequest | undefined
        try { input = target?.() } catch { return }
        if (target && !input) return
        setOpened({ input, owner: thread })
      }}>
      {target ? <BookOpen size={15} /> : <><Link2 size={14} />{label}</>}
    </button>
    {opened && opened.owner === thread && createPortal(
      <dialog ref={dialog} aria-label={label} className="ds-no-drag fixed inset-0 m-auto h-[min(820px,88vh)] w-[min(800px,94vw)] overflow-hidden rounded-2xl border border-ds-border bg-ds-elevated p-0 text-ds-ink shadow-2xl backdrop:bg-black/35"
        onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
        onCancel={e => { e.preventDefault(); close() }} onKeyDown={e => e.stopPropagation()}>
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex shrink-0 items-center gap-2 border-b border-ds-border-muted px-5 py-3">
            <BookOpen size={17} /><strong className="flex-1 text-sm">{label}</strong>
            <button type="button" aria-label={t('readerClose')} onClick={close} className="rounded-lg p-1.5 hover:bg-ds-hover"><X size={16} /></button>
          </header>
          <Suspense fallback={<p className="p-5 text-sm">{t('readerLoading')}</p>}>
            <ReaderBody input={opened.input} owner={thread} close={close} />
          </Suspense>
        </div>
      </dialog>, document.body
    )}
  </>
}
