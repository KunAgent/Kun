import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { HistoryCutoff, HistoryPreview } from './history-reference-api'

type Props = {
  label: string
  preview: HistoryPreview | null
  selected?: HistoryCutoff
  disabled: boolean
  onSelect: (entry?: HistoryCutoff) => void
  onRange: (start: number) => void
}

/** Keep the selected version even when browsing a different range of branch points. */
export function HistoryCutoffSelect({ label, preview, selected, disabled, onSelect, onRange }: Props) {
  const { t } = useTranslation('common')
  const entries = preview?.cutoffs ?? []
  const start = preview?.cutoffStart ?? 0
  const total = preview?.cutoffTotal ?? entries.length
  const size = entries.length
  const offscreen = selected && !entries.some(entry => entry.turnId === selected.turnId)
  const step = 'rounded p-1 hover:bg-ds-card disabled:opacity-40'
  return <div className="flex min-w-0 flex-1 basis-52 flex-col gap-1 text-xs text-ds-muted">
    <label className="flex min-w-0 flex-col gap-1">{label}
      <select className="min-w-0 truncate rounded-lg border border-ds-border-muted bg-ds-card px-2 py-2 text-sm text-ds-ink"
        value={selected?.turnId ?? ''} disabled={disabled || !preview}
        onChange={event => onSelect(entries.find(entry => entry.turnId === event.target.value))}>
        <option value="">{t('codexHistoryLatest')}</option>
        {offscreen && <option value={selected.turnId}>{selected.label || selected.turnId}</option>}
        {entries.map((entry, i) => <option key={entry.turnId} value={entry.turnId}>{start + i + 1} · {entry.label || entry.turnId}</option>)}
      </select>
    </label>
    {size > 0 && total > size && <div className="flex flex-wrap items-center gap-1 tabular-nums">
      <button type="button" className={step} aria-label={t('codexHistoryMore')} disabled={disabled || !start}
        onClick={() => onRange(Math.max(0, start - size))}><ChevronLeft size={15} /></button>
      <span aria-live="polite">{start + 1}–{start + size} / {total}</span>
      <button type="button" className={step} aria-label={t('projectHistoryLater')} disabled={disabled || start + size >= total}
        onClick={() => onRange(Math.min(total - size, start + size))}><ChevronRight size={15} /></button>
      <input type="number" min={1} max={total} className="ml-auto w-20 rounded border border-ds-border-muted bg-ds-card px-1 py-1 text-ds-ink"
        placeholder={t('projectHistoryJump')} aria-label={t('projectHistoryJump')} disabled={disabled}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }}
        onBlur={event => {
          const n = event.currentTarget.valueAsNumber
          event.currentTarget.value = ''
          if (Number.isInteger(n) && n > 0 && n <= total) onRange(Math.min(n - 1, total - size))
        }} />
    </div>}
  </div>
}
