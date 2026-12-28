import { useEffect, useRef, useState, type ReactElement } from 'react'
import { CircleAlert, CircleCheck, ListChecks, Loader2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AdeRunWorkerChecksResult } from '@shared/ade-teams'
import { reviewRevisionValidity, type ReviewRevision } from '@shared/review-revision'
import { getProvider } from '../../agent/registry'
import { loadReviewComments, loadWorkspaceDiff, isTaskWorkspacePathUnavailable } from '../../store/review-store'

export function useReviewChecks(workspaceId: string, workerId?: string) {
  const { t } = useTranslation('common')
  const [result, setResult] = useState<AdeRunWorkerChecksResult>()
  const [pending, setPending] = useState(false)
  const [hidden, setHidden] = useState(false)
  const active = useRef<{ timer: ReturnType<typeof setTimeout> } | undefined>(undefined)
  useEffect(() => {
    setResult(undefined)
    setPending(false)
    return () => {
      clearTimeout(active.current?.timer)
      active.current = undefined
    }
  }, [workspaceId, workerId])
  const run = async (): Promise<void> => {
    const provider = getProvider()
    if (!workerId || !provider.runTeamWorkerChecks || pending || active.current || isTaskWorkspacePathUnavailable(workspaceId)) return
    setPending(true)
    setHidden(false)
    setResult(undefined)
    // This is a deadline for the UI, not a cancellation of a host process.
    const ticket = { timer: setTimeout(() => {
      active.current = undefined
      setPending(false)
      setResult({ ok: false, userReport: t('reviewCheckTimeout') })
    }, 120_000) }
    active.current = ticket
    try {
      const value = await provider.runTeamWorkerChecks(workerId)
      if (ticket !== active.current || isTaskWorkspacePathUnavailable(workspaceId)) return
      setResult(value)
      void loadWorkspaceDiff(workspaceId)
      void loadReviewComments(workspaceId)
    } catch (error) {
      if (ticket !== active.current) return
      const message = error instanceof Error ? error.message : String(error)
      setResult({ ok: false, userReport: /timeout|timed out|超时/i.test(message) ? t('reviewCheckTimeout') : message })
    } finally {
      if (ticket === active.current) {
        clearTimeout(ticket.timer)
        active.current = undefined
        setPending(false)
      }
    }
  }
  return { pending, result, run, hidden, setHidden }
}

/** A host report is useful context, but only individual results for the visible patch count. */
export function ReviewChecks({ checks, revision, compact, disabled }: {
  checks: ReturnType<typeof useReviewChecks>
  revision?: ReviewRevision
  compact?: boolean
  disabled?: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
  const { pending, result, run, hidden, setHidden } = checks
  if (!compact && (hidden || (!pending && !result))) return null
  const rows = result?.checks ?? []
  const current = rows.filter(c => reviewRevisionValidity(c.revision, revision) === 'current')
  const passed = current.filter(c => c.status === 'passed').length
  const stale = rows.some(c => reviewRevisionValidity(c.revision, revision) === 'stale')
  const success = Boolean(result?.ok && passed > 0 && passed === rows.length)
  const failed = current.some(c => c.status === 'failed')
  const timeout = !result?.ok && result?.userReport === t('reviewCheckTimeout')
  const status = pending ? t('reviewCheckRunning') : !result ? t('reviewNotRun')
    : timeout && compact ? t('reviewCheckTimeout') : stale ? t('reviewCheckStale') : failed ? t('reviewCheckFailed')
      : success ? t('reviewCheckPassed', { total: passed }) : t('reviewCheckUnknown')
  return <div className={compact ? 'rv-check-summary' : 'rv-checks'} data-testid={compact ? undefined : 'review-checks-result'}>
    <div className="rv-check-summary" role="status">
      {pending ? <Loader2 className="animate-spin" /> : success ? <CircleCheck className="rv-add" />
        : result ? <CircleAlert className="rv-warn" /> : <ListChecks />}
      <b>{t('reviewChecks')}</b><span className={success ? 'rv-add' : failed ? 'rv-del' : result ? 'rv-warn' : ''}>{status}</span>
      {!compact && result && <>
        <button type="button" className="rv-rerun" disabled={disabled} onClick={() => void run()}>{t(result.ok ? 'reviewRerun' : 'reviewRetry')}</button>
        <button type="button" className="rv-icon" aria-label={t('reviewChecksDismiss')} onClick={() => setHidden(true)}><X /></button>
      </>}
    </div>
    {!compact && result && <>
      {rows.length > 0 ? <details>
        <summary>{t('reviewCheckDetails')}</summary>
        {rows.map((check, index) => {
          const validity = reviewRevisionValidity(check.revision, revision)
          return <div key={index} className="rv-check-row" title={check.detail}>
            {check.name} · <code>{check.revision?.contentHash?.slice(0, 8)}</code>
            <span className={validity !== 'current' ? 'rv-warn' : check.status === 'passed' ? 'rv-add' : check.status === 'failed' ? 'rv-del' : ''}>
              {t(`reviewRevision_${validity}`)} · {t(`reviewCheck_${check.status}`)}
            </span>
          </div>
        })}
        <p>{result.userReport}</p>
      </details> : <p>{result.userReport}</p>}
    </>}
  </div>
}
