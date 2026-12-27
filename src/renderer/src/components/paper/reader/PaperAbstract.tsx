import { useEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { PaperTranslateCard } from './PaperTranslateCard'
import { paperSentence } from './paper-sentence'

/** Keep the source selectable in place, including inside chat result cards. */
export function PaperAbstract({ text, expanded = false }: { text: string; expanded?: boolean }): ReactElement {
  return <AbstractBody key={text} text={text} expanded={expanded} />
}

function AbstractBody({ text, expanded }: { text: string; expanded: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const source = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(expanded)
  const [clipped, setClipped] = useState(false)
  const [selection, setSelection] = useState<{ text: string; sentence?: string } | null>(null)
  const [translating, setTranslating] = useState(false)
  useEffect(() => {
    const node = source.current
    if (!node || open) return
    const measure = (): void => setClipped(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(node)
    return () => observer?.disconnect()
  }, [open])
  function capture(): void {
    const node = source.current
    const native = window.getSelection()
    const selected = native?.toString().trim()
    if (!node || !native?.rangeCount || !selected || !node.contains(native.anchorNode) || !node.contains(native.focusNode)) {
      setSelection(null)
      return
    }
    setSelection({ text: selected, sentence: paperSentence(native.getRangeAt(0), selected, node) })
  }
  const Icon = open ? ChevronUp : ChevronDown
  return <div data-paper-abstract="" data-reading-output="" className="mt-1.5 min-w-0 text-left" onKeyDown={(event) => {
    if (event.key === 'Escape' && selection) { event.stopPropagation(); setSelection(null) }
  }}>
    <p ref={source} onMouseUp={capture} onKeyUp={capture} className={`select-text whitespace-pre-line text-[13px] leading-[1.7] text-ds-muted [overflow-wrap:anywhere] ${open ? '' : 'line-clamp-3'}`}>{text}</p>
    {selection && <div className="mt-1 rounded-lg border border-ds-border-muted bg-ds-card p-2">
      <PaperTranslateCard key={JSON.stringify(selection)} {...selection} onClose={() => setSelection(null)} />
    </div>}
    <div className="mt-1 flex flex-wrap items-start gap-1">
      {!expanded && (clipped || open) && <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); setSelection(null) }}
        className="inline-flex min-h-6 items-center gap-0.5 py-1 text-xs font-medium text-accent hover:underline">
        <Icon size={13} />{t(open ? 'writePaperDiscoverShowLess' : 'writePaperDiscoverShowMore')}
      </button>}
      <div className={translating ? 'min-w-0 basis-full rounded-lg bg-ds-subtle px-2.5 py-2' : 'min-w-0'}>
        <PaperTranslateCard text={text} abstract onStart={() => { setTranslating(true); setOpen(true); setSelection(null) }} onClose={() => setTranslating(false)} />
      </div>
    </div>
  </div>
}
