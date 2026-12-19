import { useEffect, useRef, useState } from 'react'
import { CodeXml, MessageCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentMemoryCandidate } from '../../../../../kun/src/agents/agent-memory-capture-types'
import './agent-memory-records.css'
import { MemoryEvidence } from '../memory/MemoryEvidence'
import { agentPath, useAgentResource } from './agent-client'
import { MemoryDiffRuns } from './RoomInlineMemoryBar'
import { diffMemoryText, renderInlineCodeRuns } from './memory-diff'
import { roomRequestId, roomsRequest } from './rooms-client'

type Entry = {
  candidate: AgentMemoryCandidate
  revision: number
  target?: { content: string; fingerprint: string; shared?: boolean; disabled: boolean }
}

const isScopedCreate = (entry: Entry) =>
  entry.candidate.action === 'create'
  && !entry.candidate.targetId
  && Boolean(entry.candidate.captureScope?.conversationId)

function canApprove(entry: Entry) {
  const { candidate, target } = entry
  if (candidate.changeKind === 'review' || candidate.changeKind === 'noop') return false
  if (candidate.targetFingerprint && candidate.targetFingerprint !== target?.fingerprint) return false
  return target ? !target.disabled : isScopedCreate(entry)
}

function CandidateDiffCard({
  entry,
  busy,
  conversationId,
  onDecide
}: {
  entry: Entry
  busy: boolean
  conversationId?: string
  onDecide: (entry: Entry, decision: 'allow' | 'skip') => void
}) {
  const { t } = useTranslation('common')
  const { codeImport, changeKind, factKey, normalizedValue } = entry.candidate
  const { captureScope, action } = entry.candidate
  const kind = changeKind ?? (action === 'update' ? 'correct' : action)
  const scope = entry.target?.shared ? 'agentsMemoryUniversal'
    : captureScope?.taskId ? 'agentsMemoryTaskScoped'
      : !captureScope?.conversationId ? 'memoryRecordUnknownScope'
        : captureScope.conversationId === conversationId ? 'memoryRecordHere' : 'agentsMemoryScoped'
  const approveLabel = kind === 'create' ? 'memoryRecordApproveNew'
    : kind === 'supersede' ? 'memoryRecordApproveReplace' : 'memoryCodeAllow'
  const diff = entry.target ? diffMemoryText(entry.target.content, entry.candidate.candidate.content) : null
  const plainRuns = diff ? null : renderInlineCodeRuns(entry.candidate.candidate.content)
  const canAccept = canApprove(entry)
  const changeLabel = diff
    ? diff.changeCount === 1
      ? t('directMemoryBarChangeCountSingle')
      : t('directMemoryBarChangeCount', { count: diff.changeCount })
    : ''

  return (
    <article className="agent-memory-entry memory-review-card">
      <header className="memory-review-head">
        <strong data-kind={kind}>{t('memoryChange_' + kind)}</strong>
        <span>{t(`memoryKind_${entry.candidate.candidate.type}`, { defaultValue: t('memoryKind_fact') })}</span>
        <span>{t(scope)}</span>
      </header>
      {entry.candidate.reason === 'decision_protected'
        ? <p className="rooms-run-note">{t('agentsMemoryReason_decision_protected')}</p>
        : entry.candidate.reason === 'markdown_import'
          ? <p className="rooms-run-note">{t('agentsMemoryReason_markdown_import')}</p>
          : entry.candidate.reason?.startsWith('tidy_up:')
            ? <p className="rooms-run-note">{t('agentsMemoryReason_tidy_up')} · {entry.candidate.reason.slice('tidy_up:'.length).trim()}</p>
            : entry.candidate.reason
              ? <p className="rooms-run-note">{changeKind && /^[a-z_]+$/.test(entry.candidate.reason)
                ? t('memoryReason_' + entry.candidate.reason, { defaultValue: entry.candidate.reason })
                : entry.candidate.reason}</p>
              : <p className="rooms-run-note">{t('agentsMemoryConflictHint')}</p>}

      {diff ? (
        <div className="memory-review-diff">
          <details open>
            <summary title={changeLabel}>{t('memoryRecordCurrent')}</summary>
            <p><MemoryDiffRuns runs={diff.previousRuns} highlightAdded={false} /></p>
          </details>
          <div><strong>{t('memoryRecordProposed')}</strong><p><MemoryDiffRuns runs={diff.proposedRuns} /></p></div>
        </div>
      ) : (
        <>
          {!isScopedCreate(entry) ? <p className="rooms-run-note">{t('agentsMemoryTargetMissing')}</p> : null}
          <p className="memory-review-text">
            <MemoryDiffRuns runs={plainRuns ?? []} highlightAdded={false} />
          </p>
        </>
      )}

      <div className="memory-review-source">
        {codeImport ? <span><CodeXml size={14} aria-hidden="true" />Code · {codeImport.project}</span>
          : <span><MessageCircle size={14} aria-hidden="true" />{entry.candidate.roomId}</span>}
        {codeImport ? <details>
          <summary>{t('memoryRecordSource')}</summary>
          <strong>{t('memoryCodeSource', { project: codeImport.project, thread: codeImport.threadId })}</strong>
          <p>{t('memoryCodeLocation', { turn: codeImport.turnId, item: codeImport.itemId })}</p>
          {factKey ? <code>{factKey}{normalizedValue ? ` → ${normalizedValue}` : ''}</code> : null}
        </details> : null}
        {!codeImport || entry.candidate.candidate.sources?.length || entry.candidate.candidate.consolidation ?
          <MemoryEvidence sources={entry.candidate.candidate.sources} consolidation={entry.candidate.candidate.consolidation} /> : null}
      </div>

      <div className="agent-memory-actions memory-review-actions">
        <button type="button" className="is-ghost" disabled={busy} onClick={() => onDecide(entry, 'skip')}>
          {t('memoryCodeSkip')}
        </button>
        <button type="button" className="is-primary" disabled={busy || !canAccept} onClick={() => onDecide(entry, 'allow')}>
          {t(approveLabel)}
        </button>
      </div>
    </article>
  )
}

const failureMessages = new Map([
  ['memory_quota_exhausted', 'memoryExtractionQuota'], ['memory_rate_limited', 'memoryExtractionRate'],
  ['memory_auth_required', 'memoryExtractionAuth'], ['memory_model_unavailable', 'memoryExtractionUnavailable'],
  ['memory_timeout', 'memoryExtractionTimeout'], ['memory_invalid_output', 'memoryExtractionInvalid']
])

export function AgentMemoryCandidates({ agentId, conversationId, active, onUpdated, changeModel, editingExtraction }: {
  changeModel?: () => void; editingExtraction?: boolean
  agentId: string; conversationId?: string; active: boolean; onUpdated: () => void
}) {
  const { t } = useTranslation('common')
  const [cursor, setCursor] = useState<string | undefined>(), [older, setOlder] = useState<Entry[]>([])
  const page = useAgentResource<{ candidates: Entry[]; nextCursor?: string }>(agentPath(agentId) + '/memory-candidates' + (cursor ? '?cursor=' + cursor : ''), active)
  const work = useAgentResource<{ jobs: Array<{ id: string; status: string; attempts: number; error?: string; revision: number }> }>(agentPath(agentId) + '/memory-work', active)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => { setCursor(undefined); setOlder([]); setError(''); pending.current = null }, [agentId])
  const pending = useRef<{ hash: string; id: string } | null>(null)
  const entries = [...new Map([...older, ...(page.data?.candidates ?? [])].map((entry) => [entry.candidate.id, entry])).values()]
  const visible = entries.filter(({ candidate }) => !candidate.codeImport || (candidate.roomId === conversationId
    && candidate.participantAgentId === agentId && candidate.captureScope?.conversationId === conversationId))
  const eligibleAccept = visible.filter(canApprove).slice(0, 100)
  const reload = () => { setOlder([]); setCursor(undefined); page.refresh(); work.refresh(); onUpdated() }
  const decide = async (entry: Entry, decision: 'allow' | 'skip') => {
    if (inFlight.current || (decision === 'allow' && !canApprove(entry))) return
    const body = { expectedRevision: entry.revision, decision, expectedTargetFingerprint: entry.target?.fingerprint }
    const hash = JSON.stringify([entry.candidate.id, body])
    if (pending.current?.hash !== hash) pending.current = { hash, id: roomRequestId() }
    inFlight.current = true; setBusy(true); setError('')
    try {
      await roomsRequest(agentPath(agentId) + '/memory-candidates/' + encodeURIComponent(entry.candidate.id) + '/decision', 'POST',
        { ...body, clientRequestId: pending.current.id })
      pending.current = null; reload()
    } catch (cause) { setError(String(cause)) } finally { inFlight.current = false; setBusy(false) }
  }
  const decideBatch = async (decision: 'allow' | 'skip', targets: Entry[]) => {
    if (inFlight.current || !targets.length) return
    const items = targets.slice(0, 100).map((entry) => ({
      candidateId: entry.candidate.id,
      expectedRevision: entry.revision,
      ...(entry.target?.fingerprint ? { expectedTargetFingerprint: entry.target.fingerprint } : {})
    }))
    inFlight.current = true; setBusy(true); setError('')
    try {
      const hash = JSON.stringify([decision, items])
      if (pending.current?.hash !== hash) pending.current = { hash, id: roomRequestId() }
      const result = await roomsRequest<{ skippedConflicts: number }>(agentPath(agentId) + '/memory-candidates/batch-decision', 'POST', {
        clientRequestId: pending.current.id, decision, items
      })
      if (result.skippedConflicts) setError(t('memoryBatchConflicts', { count: result.skippedConflicts }))
      pending.current = null; reload()
    } catch (cause) { setError(String(cause)) } finally { inFlight.current = false; setBusy(false) }
  }
  const jobs = work.data?.jobs ?? []
  const retryable = jobs.filter(job => ['deferred', 'failed'].includes(job.status) && Number.isInteger(job.revision))
  const warnings = [...new Set(jobs.flatMap(job => job.error || ['deferred', 'failed'].includes(job.status)
    ? [failureMessages.get(job.error ?? '') ?? 'memoryExtractionFailed'] : []))]
  const retry = async () => {
    if (inFlight.current || editingExtraction || !retryable.length) return
    const items = retryable.slice(0, 50).map(({ id, revision }) => ({ id, revision }))
    const hash = JSON.stringify(['retry', agentId, items])
    if (pending.current?.hash !== hash) pending.current = { hash, id: roomRequestId() }
    inFlight.current = true; setBusy(true); setError('')
    try {
      await roomsRequest(agentPath(agentId) + '/memory-work/retry', 'POST', { clientRequestId: pending.current.id, jobs: items })
      pending.current = null; reload()
    } catch { setError(t('memoryExtractionRetryFailed')); work.refresh() }
    finally { inFlight.current = false; setBusy(false) }
  }
  return <section className="agent-memory-candidates" aria-label={t('agentsMemoryCandidates')}>
    {jobs.length > 0 && <div className="rooms-run-note space-y-1" role="status">
      <p>{t('agentsMemoryPending', { count: jobs.length })}</p>
      {warnings.map(key => <p key={key}>{t(key)}</p>)}
      {retryable.length > 0 && <div className="agent-memory-actions">
        {changeModel && <button type="button" disabled={busy || editingExtraction} onClick={changeModel}>{t('memoryExtractionSwitch')}</button>}
        <button type="button" className="is-primary" disabled={busy || editingExtraction} onClick={() => void retry()}>
          {t('memoryExtractionRetry', { count: retryable.length })}
        </button>
      </div>}
    </div>}
    {visible.length ? <div className="memory-review-title">
      <h3>{t('memoryRecordReview')}</h3>
      {visible.length > 1 ? <details key={agentId}>
        <summary>{t('memoryRecordBatch')}</summary>
        <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" className="rooms-run-secondary text-xs" disabled={busy || !eligibleAccept.length}
          onClick={() => void decideBatch('allow', eligibleAccept)}>{t('agentsMemoryAcceptAll', { count: eligibleAccept.length })}</button>
        <button type="button" className="rooms-run-secondary text-xs" disabled={busy}
          onClick={() => void decideBatch('skip', visible)}>{t('agentsMemorySkipAll')} ({Math.min(visible.length, 100)})</button>
        </div>
      </details> : null}
      <p>{t('memoryRecordHint')}</p>
    </div> : null}
    {visible.map((entry) => (
      <CandidateDiffCard
        key={entry.candidate.id}
        entry={entry}
        conversationId={conversationId}
        busy={busy}
        onDecide={(target, decision) => { void decide(target, decision) }}
      />
    ))}
    {page.data?.nextCursor ? <button type="button" onClick={() => { setOlder(visible); setCursor(page.data!.nextCursor) }}>{t('roomsLoadMore')}</button> : null}
    {page.data && !visible.length && !page.data.nextCursor ? <p className="rooms-run-note">{t('memoryNoPending')}</p> : null}
    {error || page.error || work.error ? <p role="alert" className="rooms-run-error">{error || page.error || t('memoryExtractionRetryFailed')}
      <button type="button" disabled={busy} onClick={() => { setError(''); reload() }}>{t('memoryReload')}</button>
    </p> : null}
  </section>
}
