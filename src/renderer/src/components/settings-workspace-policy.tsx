import { WORKSPACE_RULES, scheduleFor, type WorkspaceRules } from '@shared/workspace-cleanup'
import { STORAGE_CLEANUP_DAY_PRESETS } from './settings-storage-cleanup-support'

type Translate = (key: string, options?: Record<string, unknown>) => string

export function scheduleText(t: Translate, rules: WorkspaceRules) {
  const { intervalDays, lowGiB, retentionDays } = scheduleFor(rules)
  const interval = intervalDays ? t('storageCleanupDaysValue', { days: intervalDays }) : t('workspacePressureOnly')
  return t('workspaceCleanupTrigger', { interval, lowGiB, days: retentionDays })
}

export function WorkspacePolicy({ t, rules, update, disabled }: {
  t: Translate; rules: WorkspaceRules; update: (next: WorkspaceRules) => void; disabled: boolean
}) {
  const policy = scheduleFor(rules)
  const selector = (field: 'retentionDays' | 'lowGiB' | 'intervalDays' | 'idleDays', presets: number[]) => {
    const value = field === 'idleDays' ? rules.idleDays : policy[field]
    const label = t(field === 'idleDays' ? 'storageCleanupAge' : `workspacePolicy_${field}`)
    return <select className="max-w-full rounded-lg border border-ds-border bg-ds-card px-2 py-1"
      aria-label={label} value={value} disabled={field === 'idleDays' && !rules.selected.includes('inactive')}
      onChange={event => update({ ...rules, [field]: Number(event.target.value) })}>
      {[...new Set([...presets, value])].sort((a, b) => a - b).map(n => <option key={n} value={n}>
        {field === 'lowGiB' ? `${n} GiB` : n ? t('storageCleanupDaysValue', { days: n }) : t('workspacePressureOnly')}
      </option>)}
    </select>
  }
  return <fieldset disabled={disabled} className="min-w-0">
    <div className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
      {(['retentionDays', 'lowGiB', 'intervalDays'] as const).map(field => <label key={field} className="flex flex-col gap-1">
        <span className="text-[12px] text-ds-muted">{t(`workspacePolicy_${field}`)}</span>
        {selector(field, field === 'retentionDays' ? [2, ...STORAGE_CLEANUP_DAY_PRESETS] :
          field === 'lowGiB' ? [6, 10, 15, 20, 30, 50] : [0, 1, 7, 14, 30])}
      </label>)}
    </div>
    <p className="mb-2 font-medium">{t('workspaceCleanupAny')}</p>
    <div className="divide-y divide-ds-border-muted rounded-xl border border-ds-border">
      {WORKSPACE_RULES.map(key => {
        const checked = rules.selected.includes(key)
        return <div key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <label className="flex cursor-pointer items-center gap-2.5">
            <input type="checkbox" checked={checked} onChange={() => update({ ...rules,
              selected: checked ? rules.selected.filter(item => item !== key) : [...rules.selected, key] })} />
            {t(`workspaceCleanupRule_${key}`, { days: rules.idleDays })}
          </label>
          {key === 'inactive' && selector('idleDays', [...STORAGE_CLEANUP_DAY_PRESETS])}
        </div>
      })}
    </div>
    <div className="mt-3 flex flex-col gap-2">
      {(['caches', 'registrations'] as const).map(key => <label key={key} className="flex items-start gap-2 px-3">
        <input type="checkbox" className="mt-1" checked={policy[key]} onChange={() => update({ ...rules, [key]: !policy[key] })} />
        {t(`workspacePolicy_${key}`)}
      </label>)}
    </div>
  </fieldset>
}
