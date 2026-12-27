import { ListTree } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useWriteEditorBridge } from '../../write/write-editor-bridge'
import { isWriteFocusModeFormControl } from '../../write/write-focus-mode'
import { WorkReadAppearance } from './WorkReadingModes'

// The pane listens in the bubble phase. Never let an inner layer's dismissal
// (or a held key/IME cancellation) also leave the document.
export function canExitWorkFocus(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return false
  const target = event.target as HTMLElement | null
  if (isWriteFocusModeFormControl(target) || target?.closest?.('[role="dialog"], [role="menu"], .write-find-bar, .write-selection-menu')) return false
  return typeof document === 'undefined' || !document.querySelector(
    '.write-focus-mode-shell .work-read-chapters, .write-focus-mode-shell .work-annotation-card, .write-selection-menu-flyout, [aria-modal="true"][role="dialog"]'
  )
}

export function WorkReadChapters(): ReactElement | null {
  const { t } = useTranslation('common')
  const outline = useWriteEditorBridge((state) => state.outline)
  const active = useWriteEditorBridge((state) => state.activeHeadingSlug)
  const commands = useWriteEditorBridge((state) => state.commands)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLElement>(null)
  const id = useId()
  const label = t('workReadChapters', { defaultValue: 'Chapters' })
  const current = outline.findIndex((item) => item.slug === active)
  function close(): void {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open || !list.current) return
    const initial = list.current.querySelector<HTMLButtonElement>('[aria-current]') ?? list.current.querySelector('button')
    initial?.focus()
    const outside = (event: PointerEvent): void => {
      if (!list.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [open])
  if (!outline.length || !commands) return null
  return <div className="work-read-navigation" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false)
  }} onKeyDown={(event) => {
    if (!open || event.nativeEvent.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); close()
      return
    }
    const rows = Array.from(list.current?.querySelectorAll('button') ?? [])
    const index = rows.indexOf(event.target as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null
    if (next === null) return
    event.preventDefault(); event.stopPropagation()
    rows[Math.max(0, Math.min(next, rows.length - 1))]?.focus()
  }}>
    <button type="button" ref={trigger} aria-label={label} title={label} aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}><ListTree size={17} aria-hidden /></button>
    {open && <nav ref={list} id={id} className="work-read-chapters" aria-label={label}>
      {outline.map(({ text, level, pos }, index) => <button type="button" key={pos}
        aria-current={index === current ? 'location' : undefined} style={{ paddingInlineStart: 10 + (level - 1) * 12 }}
        onClick={() => { close(); commands.jumpToHeading(pos) }}>{text}</button>)}
    </nav>}
  </div>
}

export function WorkImmersiveReader({ pane, pdf = false, children }: {
  pane: RefObject<HTMLElement | null>; pdf?: boolean; children: ReactElement
}): ReactElement {
  const { t } = useTranslation('common')
  const controls = useRef<HTMLDivElement>(null)
  const [percent, setPercent] = useState(0)
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    const host = controls.current?.parentElement
    if (!host) return
    let timer: number
    function wake(): void {
      setIdle(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setIdle(true), 2400)
    }
    wake()
    const events = ['pointermove', 'pointerdown', 'focusin', 'keydown']
    events.forEach((name) => host.addEventListener(name, wake))
    return () => {
      window.clearTimeout(timer)
      events.forEach((name) => host.removeEventListener(name, wake))
    }
  }, [])
  // The pane is a later sibling: wait until React has attached its ref,
  // including when switching files without leaving immersive mode.
  useEffect(() => {
    const host = pane.current
    if (!host) return
    const selector = pdf ? '.write-pdf-scroller' : '.write-rich-host'
    let frame = 0
    let scroller: HTMLElement | null = null
    let content: Element | null = null
    function schedule(): void {
      if (!frame) frame = window.requestAnimationFrame(measure)
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    function measure(): void {
      frame = 0
      const node = host?.querySelector<HTMLElement>(selector)
      if (!node) return
      // PDF page slots and the rich editor mount change size independently
      // of the viewport, including after restoring a saved position.
      if (scroller !== node || content !== node.lastElementChild) {
        scroller = node
        content = node.lastElementChild
        resize?.disconnect()
        resize?.observe(node)
        if (content) resize?.observe(content)
      }
      const extent = node.scrollHeight - node.clientHeight
      setPercent(extent <= 0 ? 0 : Math.max(0, Math.min(100, Math.round(100 * node.scrollTop / extent))))
    }
    measure()
    const observer = new MutationObserver(schedule)
    observer.observe(host, { childList: true, subtree: true })
    host.addEventListener('scroll', schedule, true)
    return () => {
      host.removeEventListener('scroll', schedule, true)
      observer.disconnect()
      resize?.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [pane, pdf])
  return <>
    <div className="work-read-progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
      aria-label={t('workReadProgress', { defaultValue: '{{percent}}% read', percent })}>
      <div style={{ transform: `scaleX(${percent / 100})` }} />
    </div>
    <div ref={controls} className="work-read-controls" data-idle={idle || undefined} data-pdf={pdf || undefined}>
      {!pdf && <><WorkReadChapters /><WorkReadAppearance /></>}
      {children}
    </div>
  </>
}
