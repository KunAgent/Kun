import { lazy, Suspense, useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { AdeTeamOverview } from '@shared/ade-teams'
import type { TaskWorkspaceRecord } from '@shared/task-workspace'
import { reviewRevisionValidity } from '@shared/review-revision'
import { getProvider } from '../../agent/registry'
import { latestTaskWorkspaceRecord, loadWorkspaceDiff, useReviewStore } from '../../store/review-store'
import { parallelGroups, reportedCount, type ParallelResult } from './parallel-results'

const ReviewPanel = lazy(() => import('../review/ReviewPanel').then(m => ({ default: m.ReviewPanel })))
const button = 'rounded-lg border border-ds-border px-3 py-1.5 text-xs font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50'
type Props = { overview: AdeTeamOverview; reload: () => Promise<void>; failed: boolean }

export function ParallelResults(props: Props): ReactElement {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" data-parallel-results className={`${button} mt-2 w-full`} onClick={() => setOpen(true)}>
      {t('parallelResults.title')} · {props.overview.dispatches.length}
    </button>
    {open && createPortal(<Comparison {...props} close={() => setOpen(false)} />, document.body)}
  </>
}

function selectionKey({ dispatch, workspace }: ParallelResult): string {
  return JSON.stringify([dispatch.dispatchId, dispatch.workerId, dispatch.dispatchIntentId, dispatch.updatedAt,
    workspace?.workspaceId, workspace?.branch, workspace?.baseRevision, workspace?.path])
}

function Comparison({ overview, reload, failed, close }: Props & { close: () => void }): ReactElement {
  const { t } = useTranslation('common')
  const dialog = useRef<HTMLDivElement>(null)
  const [records, setRecords] = useState<TaskWorkspaceRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [selected, setSelected] = useState<string>()
  const lifecycle = useReviewStore(s => s.lifecycleRecords)
  const groups = parallelGroups(overview, selected ? records : records.map(r => latestTaskWorkspaceRecord(r, lifecycle[r.workspaceId])))
  const result = selected ? [...groups.values()].flat().find(r => selectionKey(r) === selected && r.reviewable) : undefined
  const id = result?.workspace?.workspaceId
  const review = useReviewStore(s => id ? s.workspaces[id] : undefined)
  const revision = result?.dispatch.revision
  const stale = !!revision && reviewRevisionValidity(revision, review?.revision) !== 'current'
  const manager = overview.team.managerThreadId
  const generation = useRef(0)
  const refresh = async (choice?: ParallelResult): Promise<void> => {
    const request = ++generation.current
    setLoading(true)
    setError(false)
    setSelected(undefined)
    try {
      const provider = getProvider()
      if (!provider.listTaskWorkspaces) throw new Error()
      const workspaceId = choice?.workspace?.workspaceId
      if (workspaceId && (!provider.getTaskWorkspaceDiff || !provider.getTaskWorkspaceIntegratePreview)) throw new Error()
      // A successful diff reload invalidates the cached integration preview. Review obtains a new one.
      if (workspaceId) await loadWorkspaceDiff(workspaceId)
      if (request !== generation.current) return
      const [{ records: next }] = await Promise.all([provider.listTaskWorkspaces({ ownerThreadId: manager }), reload()])
      if (request !== generation.current) return
      const latest = useReviewStore.getState().lifecycleRecords
      setRecords(next.map(r => latestTaskWorkspaceRecord(r, latest[r.workspaceId])))
      if (choice) setSelected(selectionKey(choice))
    } catch {
      if (request === generation.current) { setRecords([]); setError(true) }
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    void refresh()
    return () => { generation.current++; previous?.focus() }
  }, [manager, reload])

  const target = !failed && !stale && review?.loaded && !review.error ? result?.workspace : undefined
  const unknown = t('parallelResults.unknown')
  return <div className="ds-no-drag fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-5">
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={t('parallelResults.title')} tabIndex={-1}
      className="flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-card text-xs text-ds-ink shadow-xl outline-none"
      onKeyDown={e => {
        if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
        if (e.key === 'Escape') { e.stopPropagation(); close() }
        if (e.key !== 'Tab') return
        const controls = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],textarea,input,select,summary,[tabindex="0"]')]
          .filter(el => el.getClientRects().length)
        const first = controls[0], last = controls.at(-1)
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last?.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
      }}>
      <header className="flex items-center gap-2 border-b border-ds-border-muted p-4">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t('parallelResults.title')} {result?.dispatch.title}</h2>
        <button type="button" className={button} disabled={loading} onClick={() => void refresh()}>{t(selected ? 'userInputBack' : 'raceRefresh')}</button>
        <button type="button" className={button} onClick={close}>{t('raceClose')}</button>
      </header>
      {loading ? <p role="status" className="p-4">{t('workersLoading')}</p> : null}
      {error || failed || (selected && !target) ? <p role="alert" className="p-4 text-ds-status-danger">{t('parallelResults.changed')}</p> : null}
      {target ? <Suspense fallback={<p>{t('reviewLoading')}</p>}><ReviewPanel workspace={target} threadId={manager} /></Suspense> :
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
          {[...groups].map(([key, rows]) => <section key={key} data-parallel-group={key}>
            <h3 className="mb-2 break-all font-mono text-ds-muted">{key.slice(key.indexOf(':') + 1)} · {rows.length}</h3>
            <div className="grid grid-flow-col auto-cols-[minmax(260px,1fr)] gap-3 overflow-x-auto pb-2">
              {rows.map(({ dispatch: d, workspace: w, label, reviewable }, i) => {
                const checks = [...(d.verdict?.checks ?? []), ...(d.workerReport?.checks ?? [])]
                const files = reportedCount(d.capture?.changedFiles)
                const status = d.outcome === 'aborted' ? 'cancelled' : d.outcome === 'failed' || d.workerReport?.outcome === 'failed' ? 'failed' : d.state
                return <article key={`${d.dispatchId}:${i}`} data-parallel-dispatch={d.dispatchId}
                  className="flex flex-col gap-2 rounded-xl border border-ds-border-muted p-4 leading-relaxed [overflow-wrap:anywhere]">
                  <h4 className="text-sm font-semibold">{label} · {d.title}</h4>
                  <small className="font-mono text-ds-muted">{d.dispatchId}</small>
                  <p>{t(`raceDispatchState.${status}`)} · {w ? t(`reviewWorkspaceState.${w.state}`) : unknown}
                    {d.workerReport?.outcome === 'partial' && ` · ${t('parallelResults.partial')}`}
                    {d.verdict && ` · ${t(`raceVerdict.${d.verdict.status}`)}`}</p>
                  <div className="rounded-lg bg-ds-subtle p-2 font-mono text-[11px]">
                    <p>{t('parallelResults.base')}: {w?.targetBranch || unknown} @ {w?.baseRevision || unknown}</p>
                    <p>{t('gitBranch')}: {w?.branch || unknown}</p>
                    <p>{t('mobileDetailsPath')}: {w?.path || unknown}</p>
                  </div>
                  <p>{t('raceRowChanges')}: {files ?? unknown} {t('raceFiles')} · +{reportedCount(d.capture?.insertions) ?? '—'} / −{reportedCount(d.capture?.deletions) ?? '—'}</p>
                  <div>{t('raceRowChecks')}: {!checks.length && unknown}
                    {checks.map((check, index) => <p key={index} className={check.status === 'failed' ? 'text-ds-status-danger' : ''}>
                      {check.name} · {t(check.status === 'passed' ? 'raceVerdict.passed' : check.status === 'failed' ? 'workersStatus.failed' : 'parallelResults.skipped')} {check.detail}
                    </p>)}
                  </div>
                  <p>{d.workerReport?.summary || d.resultExcerpt}</p>
                  <div className="text-ds-status-danger">{[d.failureReason, w?.lastError, ...(w?.recovery ?? [])].filter(Boolean).join(' · ')}</div>
                  {reviewable ? <button type="button" className={`${button} mt-auto`} disabled={loading || failed || error}
                    onClick={() => void refresh(rows[i])}>{t('parallelResults.review')}</button> : null}
                </article>
              })}
            </div>
          </section>)}
        </div>}
    </div>
  </div>
}
