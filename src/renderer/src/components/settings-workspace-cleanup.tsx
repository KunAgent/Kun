import type { StorageCleanupApi, StorageCleanupStatus } from '@shared/storage-cleanup'
import {
  DEFAULT_WORKSPACE_RULES, validWorkspaceRules, type WorkspaceCleanupPreference,
  type WorkspaceCleanupPreview, type WorkspaceRules, type WorkspaceRun
} from '@shared/workspace-cleanup'
import { useState, type ReactElement } from 'react'
import { getProvider } from '../agent/registry'
import { publishTaskWorkspaceRecord } from '../store/review-store'
import { settingsButtonClass } from './settings-button'
import { SettingRow, SettingsCard, Toggle } from './settings-controls'
import { DialogFrame } from './settings-storage-cleanup-dialogs'
import { errorText, formatBytes } from './settings-storage-cleanup-support'
import { WorkspaceReview, workspaceSummary } from './settings-workspace-review'
import { WorkspacePolicy, scheduleText } from './settings-workspace-policy'

type Props = {
  t: (key: string, options?: Record<string, unknown>) => string
  api: StorageCleanupApi
  limits?: StorageCleanupStatus['worktreeLimits']
  preference?: WorkspaceCleanupPreference
  busy: boolean
  onSaved: (status: StorageCleanupStatus) => void
  onRun: () => void
}

export function WorkspaceCleanupCard(props: Props): ReactElement {
  const { t, api, preference, busy, onSaved } = props
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const enabled = !!preference?.consent
  const rules = preference?.rules ?? DEFAULT_WORKSPACE_RULES
  const show = () => { setError(''); setOpen(true) }
  const save = async (next: WorkspaceRules, confirmed: boolean) => {
    setSaving(true)
    setError('')
    try {
      onSaved(await api.saveWorkspaceCleanup({ rules: next, confirmed }))
      setOpen(false)
    } catch (cause) {
      setError(t('storageCleanupError', { message: errorText(cause) }))
    } finally { setSaving(false) }
  }
  const title = t('workspaceCleanupTitle')
  const limits = props.limits ?? { maxWorktrees: 50, minFreeGiB: 2 }
  const changeLimit = async (field: keyof typeof limits, value: number) => {
    setSaving(true)
    setError('')
    try { onSaved(await api.updateConfig({ worktreeLimits: { ...limits, [field]: value } })) }
    catch (cause) { setError(t('storageCleanupError', { message: errorText(cause) })) }
    finally { setSaving(false) }
  }
  return <>
    <SettingsCard title={title} description={scheduleText(t, rules)}
      action={<Toggle checked={enabled} disabled={saving || busy} ariaLabel={title}
        onChange={on => on ? show() : void save(rules, false)} />}>
      <SettingRow title={t(enabled ? 'workspaceCleanupEnabled' : 'workspaceCleanupDisabled')}
        description={rules.selected.map(key => t(`workspaceCleanupRule_${key}`, { days: rules.idleDays })).join(' · ')}
        control={<button type="button" className={settingsButtonClass()} disabled={saving || busy} onClick={show}>
          {t('workspaceCleanupConfigure')}
        </button>} />
      <fieldset disabled={saving || busy} className="grid grid-cols-[repeat(auto-fit,minmax(145px,1fr))] gap-3 px-3 pb-3 text-[12px]">
        {(['maxWorktrees', 'minFreeGiB'] as const).map(field => <label key={field} className="flex flex-col gap-1">
          {t(`workspaceLimit_${field}`)}
          <select value={limits[field]} className="rounded-lg border border-ds-border bg-ds-card px-2 py-1"
            onChange={event => void changeLimit(field, Number(event.target.value))}>
            {[...new Set([limits[field], ...field === 'maxWorktrees' ? [1, 5, 10, 20, 50, 100, 200, 500] : [1, 2, 5, 10, 20, 50, 100]])]
              .sort((a, b) => a - b).map(n => <option key={n} value={n}>{n}{field === 'minFreeGiB' ? ' GiB' : ''}</option>)}
          </select>
        </label>)}
      </fieldset>
      {!open && error && <p role="alert" className="px-3 py-2 text-[12px] text-red-600">{error}</p>}
    </SettingsCard>
    {open && <WorkspaceRulesDialog {...props} initial={rules} busy={busy || saving} error={error}
      onClose={() => { if (!saving) { setError(''); setOpen(false) } }} onConfirm={next => void save(next, true)} />}
  </>
}

function WorkspaceRulesDialog({ t, api, initial, busy, error, onClose, onConfirm, onRun }: Props & {
  initial: WorkspaceRules; error: string; onClose: () => void; onConfirm: (rules: WorkspaceRules) => void
}): ReactElement {
  const [rules, setRules] = useState(initial)
  const [plan, setPlan] = useState<WorkspaceCleanupPreview | null>(null)
  const [failure, setFailure] = useState('')
  const [summary, setSummary] = useState('')
  const [checking, setChecking] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const valid = validWorkspaceRules(rules)
  const disabled = checking || busy
  const update = (next: WorkspaceRules) => {
    setRules(next)
    setAgreed(false)
    setPlan(null)
    setFailure('')
    setSummary('')
  }
  const check = async (input?: WorkspaceRun, pin?: { id: string; keep: boolean }) => {
    update(rules)
    setChecking(true)
    try {
      if (pin) {
        const result = await getProvider().keepTaskWorkspace?.(pin.id, pin.keep)
        if (result?.record.workspaceId !== pin.id) throw new Error(t('workspaceIssue_unavailable'))
        publishTaskWorkspaceRecord(result.record)
      }
      if (input) setSummary(workspaceSummary(t, await api.runWorkspaces(input)))
      // Never replay the old selection, even on retry. Newly eligible worktrees
      // are presented for review with a fresh confirmation.
      setPlan(await api.previewWorkspaces(rules))
    } catch (cause) {
      setFailure(t('storageCleanupError', { message: errorText(cause) }))
    } finally {
      if (input) onRun()
      setChecking(false)
    }
  }
  return <DialogFrame title={t('workspaceCleanupConfigure')} wide onClose={() => { if (!disabled) onClose() }}
    closeLabel={t('storageCleanupClose')} footer={<>
      <button type="button" className={settingsButtonClass()} disabled={disabled} onClick={onClose}>{t('storageCleanupClose')}</button>
      <button type="button" className={settingsButtonClass({ variant: 'primary' })}
        disabled={!valid || !agreed || !plan || plan.unavailable || disabled} onClick={() => onConfirm(rules)}>
        {t('workspaceCleanupConfirm')}
      </button>
    </>}>
    <div className="flex flex-col gap-4 text-[13px] leading-5 text-ds-ink">
      <p>{t('workspaceCleanupSafety')}</p>
      <WorkspacePolicy t={t} rules={rules} update={update} disabled={disabled} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={settingsButtonClass()} disabled={!valid || disabled} onClick={() => void check()}>
          {t(checking ? 'storageCleanupCalculating' : failure || summary || plan?.unavailable ? 'workspaceRecheck' : 'storageCleanupPreview')}
        </button>
        <span role="status" className="text-[12px] text-ds-muted">
          {plan?.freeBytes !== undefined && t('workspaceCleanupFree', { size: formatBytes(plan.freeBytes) })}
        </span>
      </div>
      {summary && <p role="status" className="rounded-xl bg-ds-subtle p-3">{summary}</p>}
      {plan && <WorkspaceReview key={plan.previewId} t={t} plan={plan} busy={disabled} onRun={input => void check(input)}
        onKeep={(id, keep) => void check(undefined, { id, keep })} />}
      <label className="flex items-start gap-2.5 rounded-xl bg-amber-500/10 px-3 py-2.5 text-amber-900 dark:text-amber-200">
        <input type="checkbox" className="mt-1 shrink-0" disabled={!plan || plan.unavailable || disabled} checked={agreed}
          onChange={event => setAgreed(event.target.checked)} />
        <span>{scheduleText(t, rules)} {t('workspaceCleanupAgree')}</span>
      </label>
      {(failure || error) && <p role="alert" className="break-words text-red-600">{failure || error}</p>}
    </div>
  </DialogFrame>
}
