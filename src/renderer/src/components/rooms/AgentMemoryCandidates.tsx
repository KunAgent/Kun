import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, ChevronUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentMemoryCandidate } from '../../../../../kun/src/agents/agent-memory-capture-types'
import { KubaiClock, KubaiGlobe, KubaiSparkles } from '../icons/kubai-main-icons'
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

function CandidateDiffCard({
  entry,
  busy,
  onDecide
}: {
  entry: Entry
  busy: boolean
  onDecide: (entry: Entry, decision: 'allow' | 'skip') => void
}) {
  const { t } = useTranslation('common')
  const [expanded, setExpanded] = useState(false)
  const diff = entry.target ? diffMemoryText(entry.target.content, entry.candidate.candidate.content) : null
  const plainRuns = diff ? null : renderInlineCodeRuns(entry.candidate.candidate.content)
  const canAccept = entry.target ? !entry.target.disabled : isScopedCreate(entry)
  const changeLabel = diff
    ? diff.changeCount === 1
      ? t('directMemoryBarChangeCountSingle')
      : t('directMemoryBarChangeCount', { count: diff.changeCount })
    : ''

  return (
    <article className="agent-memory-entry agent-memory-candidate-card">
      <header className="agent-memory-candidate-head">
        <span className="agent-memory-candidate-icon" aria-hidden="true">
          <KubaiSparkles size={13} />
        </span>
        <span className="agent-memory-candidate-kind">
          {t(`memoryKind_${entry.candidate.candidate.type}`, { defaultValue: t('memoryKind_fact') })}
        </span>
        {entry.target?.shared ? (
          <span className="agent-memory-candidate-scope">
            <KubaiGlobe size={11} aria-hidden="true" />
            <span>{t('agentsMemoryUniversal')}</span>
          </span>
        ) : null}
      </header>

      {entry.candidate.reason === 'decision_protected'
        ? <p className="rooms-run-note">{t('agentsMemoryReason_decision_protected')}</p>
        : entry.candidate.reason === 'markdown_import'
          ? <p className="rooms-run-note">{t('agentsMemoryReason_markdown_import')}</p>
          : entry.candidate.reason?.startsWith('tidy_up:')
            ? <p className="rooms-run-note">{t('agentsMemoryReason_tidy_up')} · {entry.candidate.reason.slice('tidy_up:'.length).trim()}</p>
            : entry.candidate.reason
              ? <p className="rooms-run-note">{entry.candidate.reason}</p>
              : <p className="rooms-run-note">{t('agentsMemoryConflictHint')}</p>}

      {diff ? (
        <>
          <div className="agent-memory-candidate-sublabel">{t('directMemoryBarUpdatedLabel')}</div>
          <p className="agent-memory-candidate-text">
            <MemoryDiffRuns runs={diff.proposedRuns} />
          </p>
          <button
            type="button"
            className="agent-memory-candidate-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded
              ? <ChevronUp size={12} strokeWidth={1.8} aria-hidden="true" />
              : <ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" />}
            <KubaiClock size={12} aria-hidden="true" />
            <span>{t(expanded ? 'directMemoryBarHideCompare' : 'directMemoryBarViewPrevious')}</span>
            {changeLabel ? <small>· {changeLabel}</small> : null}
          </button>
          {expanded ? (
            <div className="agent-memory-candidate-prev">
              <strong>{t('agentsMemoryCurrent')}</strong>
              <p className="agent-memory-candidate-text">
                <MemoryDiffRuns runs={diff.previousRuns} highlightAdded={false} />
              </p>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {!isScopedCreate(entry) ? <p className="rooms-run-note">{t('agentsMemoryTargetMissing')}</p> : null}
          <div className="agent-memory-candidate-sublabel">{t('agentsMemoryProposed')}</div>
          <p className="agent-memory-candidate-text">
            <MemoryDiffRuns runs={plainRuns ?? []} highlightAdded={false} />
          </p>
        </>
      )}

      <MemoryEvidence sources={entry.candidate.candidate.sources} consolidation={entry.candidate.candidate.consolidation} />

      <div className="agent-memory-actions agent-memory-candidate-actions">
        <button type="button" className="is-ghost" disabled={busy} onClick={() => onDecide(entry, 'skip')}>
          {t('agentsMemorySkip')}
        </button>
        <button type="button" className="is-primary" disabled={busy || !canAccept} onClick={() => onDecide(entry, 'allow')}>
          <Check size={12} strokeWidth={2.2} aria-hidden="true" />
          {t('agentsMemoryAccept')}
        </button>
      </div>
    </article>
  )
}

export function AgentMemoryCandidates({ agentId, active, onUpdated }: { agentId: string; active: boolean; onUpdated: () => void }) {
  const { t } = useTranslation('common')
  const [cursor, setCursor] = useState<string | undefined>(), [older, setOlder] = useState<Entry[]>([])
  const page = useAgentResource<{ candidates: Entry[]; nextCursor?: string }>(agentPath(agentId) + '/memory-candidates' + (cursor ? '?cursor=' + cursor : ''), active)
  const work = useAgentResource<{ jobs: Array<{ id: string; status: string; attempts: number; error?: string }> }>(agentPath(agentId) + '/memory-work', active)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => { setCursor(undefined); setOlder([]); setError(''); pending.current = null }, [agentId])
  const pending = useRef<{ hash: string; id: string } | null>(null)
  const entries = [...new Map([...older, ...(page.data?.candidates ?? [])].map((entry) => [entry.candidate.id, entry])).values()]
  const eligibleAccept = entries.filter((entry) => entry.target ? !entry.target.disabled : isScopedCreate(entry))
  const decide = async (entry: Entry, decision: 'allow' | 'skip') => {
    if (inFlight.current) return
    const body = { expectedRevision: entry.revision, decision, expectedTargetFingerprint: entry.target?.fingerprint }
    const hash = JSON.stringify([entry.candidate.id, body])
    if (pending.current?.hash !== hash) pending.current = { hash, id: roomRequestId() }
    inFlight.current = true; setBusy(true); setError('')
    try {
      await roomsRequest(agentPath(agentId) + '/memory-candidates/' + encodeURIComponent(entry.candidate.id) + '/decision', 'POST',
        { ...body, clientRequestId: pending.current.id })
      pending.current = null; setOlder([]); setCursor(undefined); page.refresh(); onUpdated()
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
      await roomsRequest(agentPath(agentId) + '/memory-candidates/batch-decision', 'POST', {
        clientRequestId: roomRequestId(), decision, items
      })
      pending.current = null; setOlder([]); setCursor(undefined); page.refresh(); work.refresh(); onUpdated()
    } catch (cause) { setError(String(cause)) } finally { inFlight.current = false; setBusy(false) }
  }
  return <section className="agent-memory-candidates" aria-label={t('agentsMemoryCandidates')}>
    {work.data?.jobs.length ? <p className="rooms-run-note">{t('agentsMemoryPending', {
      count: work.data.jobs.length
    })}</p> : null}
    {work.data?.jobs.filter((job) => job.status === 'deferred' || job.status === 'failed').map((job) =>
      <p key={job.id} className="rooms-run-note">{t('agentsMemoryDeferred')}{job.error ? ' · ' + job.error : ''}</p>)}
    {entries.length ? <div className="flex flex-wrap items-center justify-between gap-2">
      <h3>{t('agentsMemoryCandidates')}</h3>
      {entries.length > 1 ? <div className="flex flex-wrap gap-1.5">
        <button type="button" className="rooms-run-secondary text-xs" disabled={busy || !eligibleAccept.length}
          onClick={() => void decideBatch('allow', eligibleAccept)}>{t('agentsMemoryAcceptAll', { count: eligibleAccept.length })}</button>
        <button type="button" className="rooms-run-secondary text-xs" disabled={busy}
          onClick={() => void decideBatch('skip', entries)}>{t('agentsMemorySkipAll')}</button>
      </div> : null}
    </div> : null}
    {entries.map((entry) => (
      <CandidateDiffCard
        key={entry.candidate.id}
        entry={entry}
        busy={busy}
        onDecide={(target, decision) => { void decide(target, decision) }}
      />
    ))}
    {page.data?.nextCursor ? <button type="button" onClick={() => { setOlder(entries); setCursor(page.data!.nextCursor) }}>{t('roomsLoadMore')}</button> : null}
    {page.data && !entries.length ? <p className="rooms-run-note">{t('memoryNoPending')}</p> : null}
    {error || page.error || work.error ? <p role="alert" className="rooms-run-error">{error || page.error || work.error}</p> : null}
  </section>
}
