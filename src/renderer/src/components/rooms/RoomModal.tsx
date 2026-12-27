import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
// Code opens these dialogs without loading the Rooms workspace, so the modal
// owns the shared dialog sheets instead of relying on RoomsWorkspaceView.
import './rooms.css'
import './rooms-runs.css'
import './rooms-init-im.css'
import './rooms-direct.css'

export function RoomModal({ title, onClose, children, busy = false, size }: {
  title: string; onClose: () => void; children: ReactNode; busy?: boolean; size?: 'wide'
}) {
  const { t } = useTranslation('common')
  const ref = useRef<HTMLDialogElement>(null), close = useRef(onClose); close.current = onClose
  useEffect(() => {
    const focused = document.activeElement as HTMLElement | null
    const dialog = ref.current
    dialog?.showModal()
    return () => { dialog?.close(); if (focused?.isConnected) focused.focus() }
  }, [])
  return createPortal(<dialog ref={ref} className="rooms-init-dialog" data-size={size} aria-label={title}
    onCancel={(event) => {
      event.stopPropagation()
    event.preventDefault()
      // A disabled control can lose focus during a save. Escape must still
      // dismiss its nested popover before closing the containing modal.
      const panel = Array.from(ref.current?.querySelectorAll<HTMLElement>('.rooms-popover-surface') ?? []).at(-1)
      const anchor = panel && Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button[aria-controls]') ?? [])
        .find((button) => button.getAttribute('aria-controls') === panel.id)
      if (anchor) { anchor.click(); anchor.focus(); return }
      if (!busy) close.current()
    }}>
    <header><h2>{title}</h2><button type="button" className="rooms-icon-button" aria-label={t('roomsClose')} disabled={busy} onClick={onClose}><X size={18} /></button></header>
    {children}
  </dialog>, document.body)
}
