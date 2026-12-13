import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { isTaskWorkspaceGone, taskWorkspacePathUnavailable, type TaskWorkspaceReclaimPreview, type TaskWorkspaceRecord } from '@shared/task-workspace'
import { getProvider } from '../agent/registry'
import { TaskWorkspaceRetention } from './TaskWorkspaceRetention'
import { settingsButtonClass } from './settings-button'
import { latestTaskWorkspaceRecord, publishTaskWorkspaceRecord, useReviewStore } from '../store/review-store'

const pathKey = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '')
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

export function TaskWorkspaceHistory({ projectPath, readOnly = false, onReclaimed }: {
  projectPath: string; readOnly?: boolean; onReclaimed?: (record: TaskWorkspaceRecord) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [records, setRecords] = useState<TaskWorkspaceRecord[] | null>(null)
  const [previews, setPreviews] = useState<Record<string, TaskWorkspaceReclaimPreview>>({})
  const [selected, setSelected] = useState<string[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const operation = useRef(0)
  const lifecycle = useReviewStore((s) => s.lifecycleRecords)

  const scan = useCallback(async () => {
    const request = ++operation.current
    const provider = getProvider()
    if (!projectPath || !provider.listTaskWorkspaces) return
    setBusy(true)
    setErrors([])
    setSelected([])
    setPreviews({})
    try {
      const { records: all } = await provider.listTaskWorkspaces()
      const rows = all.filter((record) => record.isolation === 'worktree' &&
        [record.sourceRoot, record.repositoryRoot].some((root) => root && pathKey(root) === pathKey(projectPath)))
      if (request !== operation.current) return
      setRecords(rows)
      for (const record of rows) publishTaskWorkspaceRecord(record)
      if (readOnly || !provider.previewTaskWorkspaceReclaim) return
      for (const record of rows) {
        if (request !== operation.current) return
        if (taskWorkspacePathUnavailable(latestTaskWorkspaceRecord(record, useReviewStore.getState().lifecycleRecords[record.workspaceId]))) continue
        const id = record.workspaceId
        try {
          const { preview } = await provider.previewTaskWorkspaceReclaim(id)
          if (request !== operation.current) return
          if (preview?.workspaceId !== id || !preview.version) throw new Error('Invalid reclamation preview')
          setPreviews((current) => ({ ...current, [id]: preview }))
        } catch (error) {
          if (request === operation.current) setErrors((current) => [...current, `${record.label || id}: ${message(error)}`])
        }
      }
    } catch (error) {
      if (request === operation.current) {
        setRecords(null)
        setErrors([message(error)])
      }
    } finally {
      if (request === operation.current) setBusy(false)
    }
  }, [projectPath, readOnly])

  useEffect(() => {
    void scan()
    return () => { operation.current++ }
  }, [scan])

  const reclaim = async (): Promise<void> => {
    const provider = getProvider()
    if (readOnly || busy || !provider.previewTaskWorkspaceReclaim || !provider.reclaimTaskWorkspace || selected.length === 0) return
    const request = ++operation.current
    setBusy(true)
    setSelected([])
    setErrors([])
    const failures: string[] = []
    try {
      for (const id of selected) {
        const approved = previews[id]
        if (approved?.classification !== 'safe') continue
        const stillSelectable = (): boolean => {
          const current = useReviewStore.getState().lifecycleRecords[id]
          return !current || (!taskWorkspacePathUnavailable(current) && !current.reclamation?.pinned && current.reclamation?.status !== 'kept')
        }
        if (!stillSelectable()) continue
        try {
          const { preview } = await provider.previewTaskWorkspaceReclaim(id)
          if (request !== operation.current) return
          if (!stillSelectable() || !preview || preview.workspaceId !== id || preview.classification !== 'safe' || preview.version !== approved.version) {
            throw new Error(t('workspaceReclaimChanged', { defaultValue: 'The workspace changed. Review its new preview before selecting it again.' }))
          }
          const { record } = await provider.reclaimTaskWorkspace(id, approved.version)
          if (record?.workspaceId !== id || !isTaskWorkspaceGone(record)) throw new Error('Runtime did not confirm reclamation')
          publishTaskWorkspaceRecord(record)
          if (request !== operation.current) return
          setRecords((current) => current?.map((row) => row.workspaceId === id ? record : row) ?? null)
          onReclaimed?.(record)
        } catch (error) {
          failures.push(`${id}: ${message(error)}`)
          if (request === operation.current) setPreviews((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
        }
      }
    } finally {
      if (request === operation.current) {
        setErrors(failures)
        setBusy(false)
      }
    }
  }

  if (!getProvider().listTaskWorkspaces || !projectPath) return null
  return (
    <section className="space-y-2 border-t border-ds-border pt-3 text-[12px]" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium text-ds-ink">{t('workspaceReclaimHistory', { defaultValue: 'Task worktree history' })}</h3>
        <button type="button" className={settingsButtonClass()} disabled={busy} onClick={() => void scan()}>{t('workspaceReclaimRecheck', { defaultValue: 'Check again' })}</button>
      </div>
      <ul className="space-y-2">
        {records?.map((snapshot) => {
          const id = snapshot.workspaceId
          const record = latestTaskWorkspaceRecord(snapshot, lifecycle[id])
          const preview = previews[id]
          const canSelect = !taskWorkspacePathUnavailable(record) && preview?.classification === 'safe' &&
            !record.reclamation?.pinned && record.reclamation?.status !== 'kept'
          const estimate = preview?.estimatedBytes == null ? '—' : new Intl.NumberFormat(undefined, { style: 'unit', unit: 'byte' }).format(preview.estimatedBytes)
          return (
            <li key={id} className="space-y-1 rounded-lg border border-ds-border px-3 py-2">
              <label className="flex items-center gap-2 font-medium text-ds-ink">
                {!readOnly ? <input type="checkbox" disabled={!canSelect || busy} checked={canSelect && selected.includes(id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, id] : current.filter((key) => key !== id))} /> : null}
                {record.label || record.branch || id}
              </label>
              <div className="break-all text-ds-muted">{t('workspaceReclaimOwner', { defaultValue: 'Owner' })}: {record.ownerThreadId} · {t('workspaceReclaimEstimate', { defaultValue: 'Estimated size' })}: {estimate}</div>
              {preview ? <div className="text-ds-muted">{t(`workspaceReclaimClass_${preview.classification}`, { defaultValue: preview.classification })}: {preview.reason}{preview.eligibleAt ? ` · ${new Date(preview.eligibleAt).toLocaleString()}` : ''}</div> : null}
              <TaskWorkspaceRetention record={record} compact readOnly={readOnly} disabled={busy} onChange={(next) => {
                setRecords((current) => current?.map((row) => row.workspaceId === id ? next : row) ?? null)
                setSelected((current) => current.filter((key) => key !== id))
                setPreviews((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
              }} />
            </li>
          )
        })}
      </ul>
      {records?.length === 0 ? <p className="text-ds-muted">{t('workspaceReclaimEmpty', { defaultValue: 'No task worktrees for this project.' })}</p> : null}
      {errors.length ? <ul role="alert" className="text-red-600">{errors.map((error, index) => <li key={index}>{error}</li>)}</ul> : null}
      {!readOnly ? <button type="button" className={settingsButtonClass()} disabled={busy || selected.length === 0} onClick={() => void reclaim()}>
        {t('workspaceReclaimSelected', { defaultValue: 'Reclaim selected worktrees' })} ({selected.length})
      </button> : null}
    </section>
  )
}
