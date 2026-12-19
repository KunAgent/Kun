import { useState, type ReactElement } from 'react'
import type { KundiveModel, KundiveSelection } from '@shared/kundive'

function key({ providerId, accountId, model }: KundiveSelection): string {
  return JSON.stringify([providerId, accountId, model])
}

/** Controlled and bridge-free so a panel can supply its own approved catalog. */
export function KundiveModelPicker({ models, value, onChange, t, className }: {
  models: KundiveModel[]
  value: KundiveSelection
  onChange: (selection: KundiveSelection) => void
  t: (key: string) => string
  className?: string
}): ReactElement {
  const [search, setSearch] = useState('')
  const terms = search.toLowerCase().trim().split(/\s+/)
  const selected = models.find((item) => key(item) === key(value))
  const groups = new Map<string, KundiveModel[]>()
  let selectionVisible = false
  for (const item of models) {
    const text = `${item.name} ${item.providerId} ${item.accountId} ${item.model}`.toLowerCase()
    if (!terms.every((term) => text.includes(term))) continue
    if (item === selected) selectionVisible = true
    const label = `${item.name} · ${item.providerId} / ${item.accountId}`
    const group = groups.get(label) ?? []
    group.push(item)
    groups.set(label, group)
  }
  const current = selected ? key(selected) : ''
  return (
    <div className="grid min-w-0 gap-2">
      <input type="search" className={className} value={search} placeholder={t('labKundiveSearch')}
        aria-label={t('labKundiveSearch')} onChange={(event) => setSearch(event.target.value)} />
      <select className={className} aria-label={t('labKundiveModel')} value={current} disabled={!groups.size}
        onChange={(event) => {
          const match = models.find((item) => key(item) === event.target.value)
          if (!match) return
          const { providerId, accountId, model } = match
          onChange({ providerId, accountId, model })
          setSearch('')
        }}>
        <option disabled value="">{t('labKundiveModel')}</option>
        {selected && !selectionVisible && <option hidden value={current}>{selected.name} · {selected.model}</option>}
        {Array.from(groups, ([label, items]) => (
          <optgroup key={label} label={label}>
            {items.map((item) => (
              <option value={key(item)} key={key(item)}>
                {item.name} · {item.model}{item.vision ? ` · ${t('modelProviderVisionBadge')}` : ''}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {!groups.size && <span role="status">{t('providerModelImportNoneMatch')}</span>}
    </div>
  )
}
