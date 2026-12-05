import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'

const gap = 6

export function AnchorPopover({ id, title, anchor, busy, onDismiss, children }: {
  id: string; title: string; anchor: RefObject<HTMLButtonElement | null>; busy: boolean;
  onDismiss: (restore: boolean) => void; children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  const pending = useRef(busy)
  useLayoutEffect(() => { dismiss.current = onDismiss; pending.current = busy }, [onDismiss, busy])
  useLayoutEffect(() => {
    const popup = ref.current!
    const trigger = anchor.current!
    const shell = trigger.closest('.dnt-shell')!
    const container = trigger.closest('.dnt-inspector, .dnt-main') ?? shell
    const document = popup.ownerDocument
    const win = document.defaultView!
    if (typeof popup.showPopover === 'function') popup.showPopover()

    function position() {
      if (!trigger.isConnected) return
      const field = trigger.getBoundingClientRect()
      const bounds = shell.getBoundingClientRect()
      const rail = container.getBoundingClientRect()
      const left = Math.max(0, bounds.left) + gap
      const right = Math.min(win.innerWidth, bounds.right || win.innerWidth) - gap
      const top = Math.max(0, rail.top, bounds.top) + gap
      const bottom = Math.max(top, Math.min(win.innerHeight, rail.bottom || win.innerHeight, bounds.bottom || win.innerHeight) - gap)
      const width = Math.max(0, Math.min(292, right - left))
      popup.style.width = `${width}px`
      // Cap the popup to its visible rail and flip around the field when more space is above it.
      const below = Math.min(bottom, Math.max(top, field.bottom + gap))
      const above = Math.max(top, Math.min(bottom, field.top - gap))
      const flip = popup.scrollHeight > bottom - below && above - top > bottom - below
      const available = flip ? above - top : bottom - below
      const overlay = available < 84
      popup.style.maxHeight = `${overlay ? bottom - top : available}px`
      popup.style.top = `${overlay ? top : flip ? above - popup.getBoundingClientRect().height : below}px`
      popup.style.left = `${Math.max(left, Math.min(right - width, field.right - width))}px`
    }
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !popup.contains(event.target)) position()
    }
    const onOutside = (event: Event) => {
      if (pending.current || !(event.target instanceof Node) || popup.contains(event.target) || trigger.contains(event.target)) return
      // The drawer backdrop dismisses one layer per click.
      if (event.target instanceof Element && event.target.matches('.dnt-drawer-backdrop')) return
      dismiss.current(event.type === 'pointerdown' && popup.contains(document.activeElement))
    }
    position()
    popup.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    observer?.observe(shell)
    if (container !== shell) observer?.observe(container)
    observer?.observe(trigger)
    observer?.observe(popup.firstElementChild!)
    win.addEventListener('resize', position)
    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('pointerdown', onOutside, true)
    document.addEventListener('focusin', onOutside)
    return () => {
      observer?.disconnect()
      win.removeEventListener('resize', position)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('pointerdown', onOutside, true)
      document.removeEventListener('focusin', onOutside)
      if (typeof popup.hidePopover === 'function' && popup.isConnected) popup.hidePopover()
    }
  }, [anchor])

  return <div id={id} ref={ref} popover="manual" className="dnt-popover" role="dialog" aria-labelledby={`${id}-title`}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!busy) onDismiss(true)
      } else if (!busy && event.key === 'Tab' && event.shiftKey && event.target === ref.current?.querySelector('input[type="search"]')) {
        event.preventDefault()
        onDismiss(true)
      }
    }}>
    <div><h3 id={`${id}-title`}>{title}</h3>{children}</div>
  </div>
}
