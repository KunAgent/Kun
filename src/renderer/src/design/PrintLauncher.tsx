import { useEffect, useId, useRef, useState } from 'react'
import { Box, ChevronDown, FolderOpen, Printer, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export type PrintEntry = 'brief' | 'plate' | 'file'

export function PrintLauncher({ disabled, start }: { disabled: boolean; start: (choice: PrintEntry) => void }) {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const id = useId()
  const host = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [open])
  return <div ref={host} className="relative" onKeyDown={event => {
    if (open && event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus() }
  }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button type="button" data-artifact-new="design-print" ref={trigger} disabled={disabled}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}
      className="flex h-9 items-center gap-2 rounded-xl border border-accent-tint/30 bg-accent-soft px-3 font-semibold text-accent hover:border-accent disabled:opacity-50">
      <Printer size={16} />{t('print3d')}<ChevronDown size={13} />
    </button>
    {open && <div role="group" aria-label={t('print3d')} id={id}
      className="absolute left-0 top-full z-30 mt-2 max-h-[50vh] w-[min(300px,72vw)] overflow-auto rounded-2xl border border-ds-border bg-ds-card p-1.5 shadow-xl">
      {([
        ['brief', Sparkles, t('print3dBrief'), t('print3dBriefHint')],
        ['plate', Box, t('print3dPlate'), t('print3dPlateHint')],
        ['file', FolderOpen, t('print3dFile'), t('print3dFileHint')]
      ] as const).map(([choice, Icon, title, hint]) => <button key={choice} type="button" disabled={disabled}
        data-print-entry={choice} onClick={() => { setOpen(false); start(choice) }}
        className="flex w-full items-start gap-3 rounded-xl p-3 text-left hover:bg-ds-hover focus-visible:bg-ds-hover">
        <Icon size={17} className="mt-0.5 shrink-0 text-accent" />
        <span><strong className="block font-medium text-ds-ink">{title}</strong><span className="mt-1 block text-xs text-ds-muted">{hint}</span></span>
      </button>)}
    </div>}
  </div>
}
