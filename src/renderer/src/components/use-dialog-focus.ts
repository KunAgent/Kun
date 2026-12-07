import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'

const controls = 'button,input,select,textarea,a[href],summary,[tabindex],[contenteditable="true"]'

function tabStops(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(controls)).filter((node) =>
    node.tabIndex >= 0 && !node.matches(':disabled, input[type="hidden"]') &&
    !node.closest('[inert], [hidden], [aria-hidden="true"]') &&
    (node.checkVisibility?.({ visibilityProperty: true }) ?? true)
  )
}

/** Handle keys on this surface so Escape in a nested confirmation closes only that layer. */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(onCancel?: () => void, open = true) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const panel = ref.current
    if (!open || !panel) return
    const previous = panel.ownerDocument.activeElement
    const stops = tabStops(panel)
    const initial = stops.find(node => node.hasAttribute('data-dialog-initial')) ?? stops[0] ?? panel
    if (!panel.contains(previous)) initial.focus()
    return () => {
      const active = panel.ownerDocument.activeElement
      if (previous instanceof HTMLElement && previous.isConnected &&
          (panel.contains(active) || active === panel.ownerDocument.body)) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [open])

  function onKeyDown(event: KeyboardEvent<T>): void {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
        !event.currentTarget.contains(event.target as Node)) return
    if (event.key === 'Escape' && onCancel) {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    } else if (event.key === 'Tab') {
      const panel = event.currentTarget
      const stops = tabStops(panel)
      const first = stops[0] ?? panel
      const last = stops.at(-1) ?? panel
      if (event.target === panel || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault()
        event.stopPropagation()
        const next = event.shiftKey ? last : first
        next.focus()
      }
    }
  }

  return { ref, tabIndex: -1, onKeyDown }
}
