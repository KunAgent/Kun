import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentMemoryCandidate } from '../../../../../kun/src/agents/agent-memory-capture-types'
import { agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'
import { RoomMessageBody } from './RoomMessageBody'
import { MemoryEvidence } from '../memory/MemoryEvidence'

type Entry = { candidate: AgentMemoryCandidate; revision: number;
  target?: { content: string; fingerprint: string; shared?: boolean; disabled: boolean } }
const isScopedCreate = (entry: Entry) => entry.candidate.action === 'create' && !entry.candidate.targetId && Boolean(entry.candidate.captureScope?.conversationId)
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
  return <section className="agent-memory-candidates" aria-label={t('agentsMemoryCandidates')}>
    {work.data?.jobs.length ? <p className="rooms-run-note">{t('agentsMemoryPending', {
      count: work.data.jobs.length
    })}</p> : null}
    {work.data?.jobs.filter((job) => job.status === 'deferred' || job.status === 'failed').map((job) =>
      <p key={job.id} className="rooms-run-note">{t('agentsMemoryDeferred')}{job.error ? ' · ' + job.error : ''}</p>)}
    {entries.length ? <h3>{t('agentsMemoryCandidates')}</h3> : null}
    {entries.map((entry) => <article className="agent-memory-entry" key={entry.candidate.id}>
      {entry.candidate.reason === 'decision_protected'
        ? <p className="rooms-run-note">{t('agentsMemoryReason_decision_protected')}</p>
        : entry.candidate.reason === 'markdown_import'
          ? <p className="rooms-run-note">{t('agentsMemoryReason_markdown_import')}</p>
          : entry.candidate.reason?.startsWith('tidy_up:')
            ? <p className="rooms-run-note">{t('agentsMemoryReason_tidy_up')} · {entry.candidate.reason.slice('tidy_up:'.length).trim()}</p>
            : entry.candidate.reason ? <p className="rooms-run-note">{entry.candidate.reason}</p> :
              <p className="rooms-run-note">{t('agentsMemoryConflictHint')}</p>}
      {entry.target ? <><strong>{t('agentsMemoryCurrent')}</strong><RoomMessageBody body={entry.target.content} attachmentIds={[]} />
        {entry.target.shared ? <p className="rooms-run-note">{t('agentsMemoryUniversal')}</p> : null}</> : !isScopedCreate(entry) ? <p>{t('agentsMemoryTargetMissing')}</p> : null}
      <strong>{t('agentsMemoryProposed')}</strong><RoomMessageBody body={entry.candidate.candidate.content} attachmentIds={[]} />
      <MemoryEvidence sources={entry.candidate.candidate.sources} consolidation={entry.candidate.candidate.consolidation} />
      <div className="agent-memory-actions">
        <button type="button" disabled={busy || (entry.target ? entry.target.disabled : !isScopedCreate(entry))} onClick={() => void decide(entry, 'allow')}>{t('agentsMemoryAccept')}</button>
        <button type="button" disabled={busy} onClick={() => void decide(entry, 'skip')}>{t('agentsMemorySkip')}</button>
      </div>
    </article>)}
    {page.data?.nextCursor ? <button type="button" onClick={() => { setOlder(entries); setCursor(page.data!.nextCursor) }}>{t('roomsLoadMore')}</button> : null}
    {page.data && !entries.length ? <p className="rooms-run-note">{t('memoryNoPending')}</p> : null}
    {error || page.error || work.error ? <p role="alert" className="rooms-run-error">{error || page.error || work.error}</p> : null}
  </section>
}
