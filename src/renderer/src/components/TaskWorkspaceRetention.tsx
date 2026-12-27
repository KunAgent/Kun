import { useState, type ReactElement } from 'react'
import { ChevronDown, Clock3, History, Pin, PinOff, RefreshCw } from 'lucide-react'
import { ReviewPopover } from './review/ReviewPopover'
import { useTranslation } from 'react-i18next'
import { isTaskWorkspaceGone, taskWorkspacePathUnavailable, type TaskWorkspaceReclaimPreview, type TaskWorkspaceRecord } from '@shared/task-workspace'
import { getProvider } from '../agent/registry'
import { settingsButtonClass } from './settings-button'
import { latestTaskWorkspaceRecord, publishTaskWorkspaceRecord, useReviewStore } from '../store/review-store'

export function TaskWorkspaceRetention({ record, compact, disabled, readOnly, onViewHistory, onChange, reviewFooter }: {
  reviewFooter?: boolean
  record: TaskWorkspaceRecord; compact?: boolean; disabled?: boolean; readOnly?: boolean
  onViewHistory?: () => void; onChange?: (record: TaskWorkspaceRecord) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const latest = useReviewStore((s) => s.lifecycleRecords[record.workspaceId])
  const [checked, setPreview] = useState<{ record: TaskWorkspaceRecord; preview: TaskWorkspaceReclaimPreview }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const provider = getProvider()
  const current = latestTaskWorkspaceRecord(record, latest)
  const preview = checked?.record === current ? checked.preview : undefined
  const { workspaceId, reclamation } = current
  if (current.isolation !== 'worktree') return null
  const gone = isTaskWorkspaceGone(current)
  const unavailable = taskWorkspacePathUnavailable(current)
  const pinned = reclamation?.pinned === true || reclamation?.status === 'kept'
  const button = settingsButtonClass({ variant: 'link', size: 'compact' })
  const accept = (next: TaskWorkspaceRecord): void => {
    if (next.workspaceId !== workspaceId) throw new Error('Runtime returned a different workspace')
    publishTaskWorkspaceRecord(next)
    onChange?.(next)
  }
  const act = async (keep?: boolean): Promise<void> => {
    if (busy || disabled || readOnly || taskWorkspacePathUnavailable(latestTaskWorkspaceRecord(current,
      useReviewStore.getState().lifecycleRecords[workspaceId]))) return
    setBusy(true)
    setError('')
    setPreview(undefined)
    try {
      if (keep !== undefined) {
        const result = await provider.keepTaskWorkspace?.(workspaceId, keep)
        if (result) accept(result.record)
      } else {
        const result = await provider.getTaskWorkspace?.(workspaceId)
        if (result) accept(result.record)
        const rechecked = latestTaskWorkspaceRecord(current, useReviewStore.getState().lifecycleRecords[workspaceId])
        if (!taskWorkspacePathUnavailable(rechecked)) {
          const next = await provider.previewTaskWorkspaceReclaim?.(workspaceId)
          if (next?.preview.workspaceId === workspaceId) setPreview({ record: rechecked, preview: next.preview })
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const status = gone ? 'reclaimed' : reclamation?.status
  const statusLabel = status ? t(`workspaceReclaimStatus_${status}`, { defaultValue: status }) : t('reviewWorktree')
  const detail = <>
      {reclamation || gone ? (
        <div>{t(`workspaceReclaimStatus_${gone ? 'reclaimed' : reclamation?.status}`, { defaultValue: gone ? 'Worktree removed' : reclamation?.status ?? '' })}
          {reclamation?.reason ? ` · ${reclamation.reason}` : ''}
          {reclamation?.eligibleAt && !gone ? ` · ${new Date(reclamation.eligibleAt).toLocaleString()}` : ''}
          {reclamation?.branchKept ? ` · ${t('workspaceReclaimBranchKept', { defaultValue: 'Branch retained' })}` : ''}
        </div>
      ) : null}
      {preview && !unavailable ? <p>{preview.classification}: {preview.reason}</p> : null}
      {error ? <p role="alert" className="text-red-600">{error}</p> : null}
  </>
  if (reviewFooter) {
    const keep = !unavailable && !readOnly && provider.keepTaskWorkspace && (
      <button type="button" disabled={busy || disabled} onClick={() => void act(!pinned)}>
        {pinned ? <PinOff /> : <Pin />}{t(pinned ? 'workspaceReclaimUnkeep' : 'workspaceReclaimKeep')}
      </button>
    )
    return (
      <div className="rv-retention" aria-busy={busy} data-task-worktree-reclamation={status}>
        <ReviewPopover className="rv-retention-menu" label={t('reviewWorktree')}
          trigger={<>{pinned ? <Pin className="rv-add" /> : <Clock3 className={error ? 'rv-del' : 'rv-warn'} />}
            {status === 'pending' ? t('reviewWorktreePending') : statusLabel}<ChevronDown /></>}>
          <div className="rv-retention-detail">{detail}</div>
          {keep}
          {!unavailable && !readOnly && provider.previewTaskWorkspaceReclaim && (
            <button type="button" disabled={busy || disabled} onClick={() => void act()}><RefreshCw />{t('reviewRecheckRetention')}</button>
          )}
          {onViewHistory && <button type="button" onClick={(event) => {
            const menu = event.currentTarget.closest('details')
            if (menu) menu.open = false
            onViewHistory()
          }}><History />{t('workspaceReclaimViewHistory')}</button>}
        </ReviewPopover>
        {keep}
      </div>
    )
  }
  return (
    <div className="space-y-1 text-[12px] text-ds-muted" aria-busy={busy} data-task-worktree-reclamation={gone ? 'reclaimed' : reclamation?.status}>
      {detail}
      <div className="flex flex-wrap gap-2">
        {!unavailable && !readOnly && provider.keepTaskWorkspace ? (
          <button type="button" className={button} disabled={busy || disabled} onClick={() => void act(!pinned)}>
            {pinned ? t('workspaceReclaimUnkeep', { defaultValue: 'Cancel retention' }) : t('workspaceReclaimKeep', { defaultValue: 'Keep worktree' })}
          </button>
        ) : null}
        {!compact && !unavailable && !readOnly && provider.previewTaskWorkspaceReclaim ? <button type="button" className={button} disabled={busy || disabled} onClick={() => void act()}>{t('workspaceReclaimRecheck', { defaultValue: 'Check again' })}</button> : null}
        {onViewHistory ? <button type="button" className={button} onClick={onViewHistory}>{t('workspaceReclaimViewHistory', { defaultValue: 'View worktree history' })}</button> : null}
      </div>
    </div>
  )
}
