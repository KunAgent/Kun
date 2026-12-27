import type { WorkspaceCleanupPreview, WorkspaceDetail, WorkspaceResult, WorkspaceRun } from '@shared/workspace-cleanup'
import { useState, type ReactElement } from 'react'
import { settingsButtonClass } from './settings-button'
import { formatBytes } from './settings-storage-cleanup-support'

type Translate = (key: string, options?: Record<string, unknown>) => string

export function workspaceSummary(t: Translate, result: WorkspaceResult): string {
  const reasons = [...new Set(result.issues?.map(item => item.reason))]
  return [
    result.status && t(`workspaceOutcome_${result.status}`),
    t('workspaceCleanupHistory', { n: result.workspaces, size: formatBytes(result.estimatedBytes) }),
    result.actualBytes !== undefined && t('workspaceActual', { size: formatBytes(result.actualBytes) }),
    result.quarantined ? t('storageCleanupResultTrashed', { size: formatBytes(result.trashBytes) }) : '',
    result.skipped ? `${t('storageCleanupReason_skipped')} ${result.skipped}` : '',
    result.deletedBranches && t('workspaceDeletedBranches', { n: result.deletedBranches }),
    ...reasons.map(reason => t(`workspaceIssue_${reason}`))
  ].filter(Boolean).join(' · ')
}

const categories = ['safe', 'review', 'keep'] as const
const styles = {
  safe: 'text-emerald-700 dark:text-emerald-300', review: 'text-amber-700 dark:text-amber-300', keep: 'text-ds-muted'
}
const isCheckout = (item: WorkspaceDetail) => item.reason === 'merged' || item.reason === 'unchanged'

export function WorkspaceReview({ t, plan, busy, onRun, onKeep }: {
  t: Translate; plan: WorkspaceCleanupPreview; busy: boolean; onRun: (input: WorkspaceRun) => void
  onKeep?: (workspaceId: string, keep: boolean) => void
}): ReactElement {
  const details = plan.details ?? []
  const [selected, setSelected] = useState(() => new Set(details.flatMap(item =>
    item.verdict === 'safe' && item.actionId ? [item.actionId] : []).slice(0, 500)))
  const [confirm, setConfirm] = useState(false)
  const [deleteMerged, setDeleteMerged] = useState(false)
  const chosen = details.filter(item => item.actionId && selected.has(item.actionId))
  const rows = confirm ? chosen : details
  const amount = (items: WorkspaceDetail[]) => formatBytes(items.reduce((sum, item) => sum + item.bytes, 0))
  const removals = chosen.filter(isCheckout)
  const branches = removals.filter(row => row.mergedBranch && row.branch).map(row => row.branch)
  const trash = chosen.filter(item => !isCheckout(item))
  const toggle = (id: string) => {
    const next = new Set(selected)
    if (!next.delete(id)) next.add(id)
    setSelected(next)
  }
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-ds-border p-3">
      {plan.unavailable && <p role="alert">{t('workspaceIssue_unavailable')}</p>}
      {!confirm && !!plan.projects?.length && <details open>
        <summary className="cursor-pointer font-medium">{t('workspaceByProject')}</summary>
        <ul className="max-h-36 overflow-y-auto py-1 text-[12px]">
          {plan.projects.map(project => <li key={project.path} className="flex flex-wrap justify-between gap-x-3 py-1">
            <bdi className="min-w-0 break-all">{project.path}</bdi>
            <span className="tabular-nums">{project.count} · {formatBytes(project.bytes)}</span>
          </li>)}
        </ul>
      </details>}
      {categories.map(category => {
        const group = rows.filter(item => item.verdict === category)
        if (!group.length) return null
        return (
          <div key={category}>
            <h4 className={`py-1 text-[12px] font-semibold ${styles[category]}`}>
              {t(`workspaceVerdict_${category}`)} · {group.length}
            </h4>
            <ul className="max-h-56 divide-y divide-ds-border-muted overflow-y-auto">
              {group.map(item => <li key={`${item.workspaceId}:${item.path}:${item.reason}`} className="py-2">
                <label className="flex min-w-0 items-start gap-2">
                  {item.actionId && !confirm && <input type="checkbox" className="mt-1 shrink-0" checked={selected.has(item.actionId)}
                    disabled={busy || (!selected.has(item.actionId) && selected.size >= 500)}
                    onChange={() => toggle(item.actionId!)} />}
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <bdi className="min-w-0 break-all font-medium">{item.title}</bdi>
                      <span className="tabular-nums">{formatBytes(item.bytes)}</span>
                    </span>
                    <bdi className="block break-all text-[12px] text-ds-muted">{item.path}</bdi>
                    <span className="block break-all text-[12px] text-ds-muted">
                      {[item.branch, item.updatedAt && new Date(item.updatedAt).toLocaleString()].filter(Boolean).join(' · ')}
                    </span>
                    <span className="text-[12px]">{t(isCheckout(item) ? `workspaceCleanupRule_${item.reason}` : `workspaceWhy_${item.reason}`)}</span>
                  </span>
                </label>
                {!confirm && onKeep && item.pinned !== undefined && <button type="button"
                  className="mt-1 text-[12px] underline underline-offset-2" disabled={busy}
                  onClick={() => onKeep(item.workspaceId, !item.pinned)}>
                  {t(item.pinned ? 'workspaceUnpin' : 'workspacePin')}
                </button>}
              </li>)}
            </ul>
          </div>
        )
      })}
      {!rows.length && <p>{t('storageCleanupReviewEmpty')}</p>}
      {plan.previewId && details.some(row => row.actionId) && <>
        <p className="text-[12px]" aria-live="polite">
          {t('workspaceSelected', { n: removals.length, size: amount(removals), countItems: trash.length, trash: amount(trash) })}
        </p>
        <p className={confirm ? 'text-amber-700 dark:text-amber-300' : 'text-[12px] text-ds-muted'}>{t('workspaceOneTimeWarning')}</p>
        {confirm && branches.length > 0 && <label className="flex items-start gap-2 break-all text-[12px]">
          <input type="checkbox" className="mt-1" disabled={busy} checked={deleteMerged}
            onChange={event => setDeleteMerged(event.target.checked)} />
          <span>{t('workspaceDeleteMerged')} <bdi>{branches.join(', ')}</bdi></span>
        </label>}
        <div className="flex flex-wrap justify-end gap-2">
          {confirm && <button type="button" className={settingsButtonClass()} disabled={busy}
            onClick={() => { setDeleteMerged(false); setConfirm(false) }}>{t('storageCleanupCancel')}</button>}
          <button type="button" className={settingsButtonClass({ variant: 'primary' })} disabled={busy || !selected.size}
            onClick={() => confirm ? onRun({ previewId: plan.previewId!, actionIds: [...selected], confirmed: true,
              ...(deleteMerged && branches.length ? { deleteMergedBranches: true } : {}) }) : setConfirm(true)}>
            {t(confirm ? 'workspaceConfirmOnce' : 'workspaceRunNow')}
          </button>
        </div>
      </>}
    </section>
  )
}
