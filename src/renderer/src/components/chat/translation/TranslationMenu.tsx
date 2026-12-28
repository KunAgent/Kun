import { useCallback, useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useComposerPickerPopover } from '../use-composer-picker-popover'

type TriggerProps = {
  ref: RefObject<HTMLButtonElement | null>
  'aria-haspopup': 'dialog'
  'aria-expanded': boolean
}

type MenuProps = {
  label: string
  disabled?: boolean
  preferredWidth?: number
  children: (close: () => void) => ReactNode
} & (
  | { icon: ReactNode; renderTrigger?: never }
  | { icon?: never; renderTrigger: (props: TriggerProps, setOpen: (open: boolean) => void) => ReactNode }
)

export function TranslationMenu({ label, disabled, icon, renderTrigger, preferredWidth = 298, children }: MenuProps) {
  const [open, setOpen] = useState(false)
  const onClose = useCallback(() => setOpen(false), [])
  const { triggerRef, menuRef, menuStyle } = useComposerPickerPopover({
    open, onClose, preferredWidth, estimatedHeight: 230, align: 'end', preferredSide: 'above'
  })
  useLayoutEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('button:enabled, select:enabled')?.focus({ preventScroll: true })
    if (disabled) onClose()
  }, [disabled, menuRef, onClose, open])
  const trigger: TriggerProps = { ref: triggerRef, 'aria-haspopup': 'dialog', 'aria-expanded': open }
  return <>
    {renderTrigger ? renderTrigger(trigger, setOpen) : (
      <button type="button" {...trigger} aria-label={label} title={label} disabled={disabled}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ds-muted hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50" onClick={() => setOpen(!open)}>{icon}</button>
    )}
    {open && createPortal(<div ref={menuRef} role="dialog" aria-label={label} style={menuStyle}
      className="ds-no-drag fixed z-[100] overflow-y-auto whitespace-normal rounded-[15px] border border-ds-border bg-ds-elevated p-1.5 text-[13px] text-ds-ink shadow-xl"
      onBlur={(event) => { if (event.relatedTarget && event.relatedTarget !== triggerRef.current && !event.currentTarget.contains(event.relatedTarget)) onClose() }}>
      {children(() => {
        onClose()
        triggerRef.current?.focus({ preventScroll: true })
      })}
    </div>, document.body)}
  </>
}

export function CopyTranslation({ text }: { text: string }) {
  const { t } = useTranslation('common')
  const [state, setState] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  useLayoutEffect(() => {
    if (state === 'copy') return
    const timer = setTimeout(() => setState('copy'), 1800)
    return () => clearTimeout(timer)
  }, [state])
  return <button type="button" className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-ds-hover hover:text-ds-ink" onClick={async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch { setState('copyFailed') }
  }}>{state === 'copied' ? <Check size={13} /> : <Copy size={13} />}{t(`chatTr.${state}`)}</button>
}
