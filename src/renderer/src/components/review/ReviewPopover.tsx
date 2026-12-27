import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { copyToClipboard } from './commit/GitErrorCard'

/** Native disclosure keeps its contents mounted (notably CI polling and retention state). */
export function ReviewPopover({ label, trigger, className = '', children, closeOnSelect = false }: {
  label: string
  trigger: ReactNode
  className?: string
  children: ReactNode
  closeOnSelect?: boolean
}): ReactElement {
  const ref = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const root = ref.current
    if (!root || !open) return
    const dismiss = (event: Event): void => {
      if (!root.contains(event.target as Node)) root.open = false
    }
    const doc = root.ownerDocument
    doc.addEventListener('pointerdown', dismiss)
    doc.addEventListener('focusin', dismiss)
    return () => {
      doc.removeEventListener('pointerdown', dismiss)
      doc.removeEventListener('focusin', dismiss)
    }
  }, [open])
  const close = (): void => {
    if (!ref.current) return
    ref.current.open = false
    ref.current.querySelector('summary')?.focus()
  }
  return (
    <details ref={ref} className={`rv-pop ${className}`} onToggle={(event) => setOpen(event.currentTarget.open)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.stopPropagation()
          close()
        }
      }}>
      <summary aria-label={label} title={label}>{trigger}</summary>
      <div className="rv-popup" onClick={(event) => {
        if (closeOnSelect && (event.target as Element).closest('button:not(:disabled)')) close()
      }}>{children}</div>
    </details>
  )
}

export function ReviewCopy({ text, label }: { text: string; label: string }): ReactElement {
  const [copied, setCopied] = useState<boolean>()
  useEffect(() => {
    if (copied === undefined) return
    const timer = setTimeout(() => setCopied(undefined), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  return <button type="button" className="rv-icon" title={label} aria-label={label}
    onClick={async () => setCopied(await copyToClipboard(text))}>
    {copied === undefined ? <Copy /> : copied ? <Check className="rv-add" /> : <X className="rv-del" />}
  </button>
}
