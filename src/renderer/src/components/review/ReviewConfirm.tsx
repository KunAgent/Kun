import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Let the native dialog own focus containment, Escape and return focus. */
export function ReviewConfirm({ title, children, action, disabled, onCancel, onConfirm }: {
  title: string
  children: ReactNode
  action?: string
  disabled?: boolean
  onCancel: () => void
  onConfirm?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.showModal) el.showModal()
    else el.open = true
    return () => el.close?.()
  }, [])
  return (
    <dialog ref={ref} className="rv-confirm" aria-labelledby={id} onCancel={onCancel}>
      <h3 id={id}>{title}</h3>
      <div className="rv-confirm-body">{children}</div>
      <div className="rv-confirm-buttons">
        <button type="button" className="rv-outline" onClick={onCancel}>{t(action ? 'cancel' : 'reviewChecksDismiss')}</button>
        {action && <button type="button" className="rv-primary" data-testid="review-confirm" disabled={disabled} onClick={onConfirm}>{action}</button>}
      </div>
    </dialog>
  )
}
