import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'
import { bodyZoom } from '../../lib/body-zoom'
import './kun-context-menu.css'

export type KunContextMenuEntry =
  | {
    id: string
    label: string
    icon?: ReactNode
    count?: number
    current?: boolean
    disabled?: boolean
    danger?: boolean
    title?: string
    onSelect: () => void
  }
  | 'separator'

/** A pointer position in the body's own layout pixels. */
export type KunContextMenuPoint = { x: number; y: number }

const EDGE = 8

/**
 * The body is zoomed by the UI scale: `clientX` is in viewport pixels while a
 * fixed child of the body is laid out in its own, so divide the pointer once.
 */
export function contextMenuPoint(event: { clientX: number; clientY: number }): KunContextMenuPoint {
  const zoom = bodyZoom()
  return { x: event.clientX / zoom, y: event.clientY / zoom }
}

/** Below and to the right of an element, for keyboard-opened menus. */
export function contextMenuPointBelow(element: Element): KunContextMenuPoint {
  const box = element.getBoundingClientRect()
  return contextMenuPoint({ clientX: box.left, clientY: box.bottom })
}

/**
 * The app's right-click menu: portaled to the body, kept inside the window,
 * closed by Escape, an outside press, a blur or a resize.
 */
export function KunContextMenu({ point, label, entries, onDismiss, width = 232 }: {
  point: KunContextMenuPoint
  label: string
  entries: KunContextMenuEntry[]
  onDismiss: () => void
  width?: number
}): ReactElement | null {
  const ref = useRef<HTMLDivElement | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [placed, setPlaced] = useState({ left: point.x, top: point.y, width, maxHeight: 560 })
  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const place = () => {
      const zoom = bodyZoom()
      const viewportWidth = window.innerWidth / zoom, viewportHeight = window.innerHeight / zoom
      const availableWidth = Math.max(1, viewportWidth - EDGE * 2)
      const maxHeight = Math.max(1, Math.min(560, viewportHeight * 0.8, viewportHeight - EDGE * 2))
      const menuWidth = Math.min(width, availableWidth)
      const left = Math.max(EDGE, Math.min(point.x, viewportWidth - menuWidth - EDGE))
      const top = Math.max(EDGE, Math.min(point.y, viewportHeight - Math.min(menu.offsetHeight, maxHeight) - EDGE))
      setPlaced({ left, top, width: menuWidth, maxHeight })
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(menu)
    return () => observer?.disconnect()
  }, [point.x, point.y, width])
  useLayoutEffect(() => {
    const previous = document.activeElement
    opener.current = previous instanceof HTMLElement ? previous : null
    const menu = ref.current
    const initial = menu?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu
    initial?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const dismiss = (): void => onDismiss()
    const returnToOpener = (): void => {
      opener.current?.focus({ preventScroll: true })
      onDismiss()
    }
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      returnToOpener()
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', returnToOpener)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', returnToOpener)
    }
  }, [onDismiss])

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Tab') {
      opener.current?.focus({ preventScroll: true })
      onDismiss()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? (current + 1) % items.length : (current - 1 + items.length) % items.length
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : next]?.focus()
  }

  if (typeof document === 'undefined') return null
  // Separators never lead, trail or double up when an entry list is assembled conditionally.
  const visible = entries.filter((entry, index, list) => entry !== 'separator'
    || (index > 0 && index < list.length - 1 && list[index - 1] !== 'separator'))
  return createPortal(
    <div ref={ref} className="kun-context-menu ds-no-drag" role="menu" aria-label={label}
      tabIndex={-1}
      style={{ ...placed, transformOrigin: `${point.x - placed.left}px ${point.y - placed.top}px` }}
      onPointerDown={(event) => event.stopPropagation()} onKeyDown={moveFocus}
      onContextMenu={(event) => event.preventDefault()}>
      {visible.map((entry, index) => entry === 'separator' ? (
        <div key={`separator-${index}`} className="kun-context-menu-separator" role="separator" />
      ) : (
        <button key={entry.id} type="button" role="menuitem" className="kun-context-menu-item" data-action={entry.id}
          aria-current={entry.current || undefined}
          data-tone={entry.danger ? 'danger' : undefined} disabled={entry.disabled} title={entry.title ?? entry.label}
          onClick={() => {
            opener.current?.focus({ preventScroll: true })
            onDismiss()
            entry.onSelect()
          }}>
          {entry.icon ?? <span className="kun-context-menu-spacer" aria-hidden="true" />}
          <span className="kun-context-menu-label">{entry.label}</span>
          {entry.count ? <span className="kun-context-menu-count">{entry.count}</span> : null}
          {entry.current ? <Check className="text-accent" aria-hidden /> : null}
        </button>
      ))}
    </div>,
    document.body
  )
}
