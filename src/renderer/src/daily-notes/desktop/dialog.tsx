import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'

const focusableSelector = 'button, input:not([type="hidden"]), select, textarea, a[href], [contenteditable="true"], [tabindex]'

function focusables(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLElement>(focusableSelector))
    .filter(item => item.tabIndex >= 0 && !item.matches(':disabled') && !item.closest('[hidden], [inert]'))
}

export function trapDesktopTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab' || event.defaultPrevented) return
  const items = focusables(event.currentTarget)
  if (!items.length) {
    event.preventDefault()
    return
  }
  const first = items[0]
  const last = items.at(-1)
  const active = event.currentTarget.ownerDocument.activeElement
  if (!items.includes(active as HTMLElement) || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first)?.focus()
  }
}

export function DesktopDialog({ title, closeLabel, onClose, busy, focusKey, children }: {
  title: string; closeLabel: string; onClose: () => void; busy?: boolean; focusKey?: string; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const dialog = ref.current!
    const active = dialog.ownerDocument.activeElement
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => {
      if (typeof dialog.close === 'function' && dialog.open) dialog.close()
      if (active instanceof HTMLElement && active.isConnected) active.focus()
    }
  }, [])
  useLayoutEffect(() => {
    const dialog = ref.current!
    ;(dialog.querySelector<HTMLElement>('[data-desktop-initial-focus]') ?? focusables(dialog)[0] ?? dialog).focus()
  }, [focusKey])

  return (
    <dialog ref={ref} className="dnt-dialog" aria-modal="true" aria-labelledby={id}
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
      onKeyDown={event => {
        trapDesktopTab(event)
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          if (!busy) onClose()
        }
      }}>
      <header><h2 id={id}>{title}</h2>
        <button type="button" className="dnt-icon" aria-label={closeLabel} onClick={onClose} disabled={busy}><X size={16} /></button>
      </header>
      {children}
    </dialog>
  )
}

export function DesktopError({ error }: { error: string | null }) {
  return error ? <p className="dnt-error" role="alert">{error}</p> : null
}

export function useOrganizationSave(failure: string) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(action: () => Promise<boolean>, failureMessage = failure) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      if (await action()) return true
    } catch {
      // Storage errors are surfaced as localized action failures.
    } finally {
      pending.current = false
      setBusy(false)
    }
    setError(failureMessage)
    return false
  }
  return { busy, error, setError, save }
}
