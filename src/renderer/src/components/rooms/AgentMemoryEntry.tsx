import { useRef, useState } from 'react'
import { Ellipsis, Library, Pin, Sparkles } from 'lucide-react'
import './agent-memory-records.css'
import { useTranslation } from 'react-i18next'
import { KubaiLockKeyhole, KubaiSquarePen } from '../icons/kubai-main-icons'
import type { CoreMemoryHistoryJson } from '../../agent/kun-contract'
import type { MemoryRecord, MemoryType } from '../../../../../kun/src/contracts/memory'
import { agentPath } from './agent-client'
import { roomsRequest, roomRequestId } from './rooms-client'
import { RoomMessageBody } from './RoomMessageBody'
import { AgentMemorySharing } from './AgentMemorySharing'
import { MemoryEvidence } from '../memory/MemoryEvidence'
import { MemoryHistory } from '../memory/MemoryHistory'
import { AgentMemoryImpact } from './AgentMemoryImpact'

const MEMORY_KIND_KEYS: Record<MemoryType, string> = {
  preference: 'memoryKind_preference',
  decision: 'memoryKind_decision',
  fact: 'memoryKind_fact',
  episode: 'memoryKind_episode',
  relationship: 'memoryKind_relationship',
  insight: 'memoryKind_insight'
}

export type AgentMemoryListEntry = { memory: MemoryRecord; fingerprint: string }
export function AgentMemoryEntry({ agentId, entry, conversationId, onUpdated, onSource, historyOnly = false, onCleanupPending }: {
  agentId: string; entry: AgentMemoryListEntry; conversationId?: string; onUpdated: () => void; onCleanupPending?: () => void
  onSource?: (roomId: string, messageId?: string) => void; historyOnly?: boolean
}) {
  const { t, i18n } = useTranslation('common')
  const { memory, fingerprint } = entry, owner = memory.agentContext!
  const [editing, setEditing] = useState(false), [content, setContent] = useState(memory.content)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [sharing, setSharing] = useState(false), [moreOpen, setMoreOpen] = useState(false)
  const [confirmation, setConfirmation] = useState<'forget' | 'erase' | null>(null)
  const pending = useRef<{ hash: string; id: string } | null>(null)
  // Ref locks the same event-loop tick as well as clicks after a React render.
  const inFlight = useRef(false)
  const mutate = async (patch: Record<string, unknown>): Promise<boolean> => {
    if (inFlight.current) return false
    const hash = JSON.stringify(patch)
    if (pending.current?.hash !== hash) pending.current = { hash, id: roomRequestId() }
    inFlight.current = true; setBusy(true); setError('')
    try {
      await roomsRequest(agentPath(agentId) + '/memories/' + encodeURIComponent(memory.id), 'PATCH',
        { ...patch, clientRequestId: pending.current.id, expectedFingerprint: fingerprint })
      pending.current = null; setEditing(false); setSharing(false); setConfirmation(null); onUpdated()
      return true
    } catch (cause) { setError(String(cause)); return false }
    finally { inFlight.current = false; setBusy(false) }
  }
  const kindKey = MEMORY_KIND_KEYS[memory.type] ?? 'memoryKind_fact'
  const KindIcon = memory.type === 'decision' ? Pin : memory.type === 'preference' ? Sparkles : Library
  const scope = owner.shared ? 'agentsMemoryUniversal' : owner.sourceTaskId ? 'agentsMemoryTaskScoped'
    : conversationId && owner.sourceConversationId === conversationId ? 'memoryRecordHere' : 'agentsMemoryScoped'
  const updated = new Date(memory.updatedAt)
  const showToolbar = !historyOnly && !memory.deletedAt && !memory.supersededAt
  const evidence = <MemoryEvidence sources={memory.sources} consolidation={memory.consolidation} onSource={onSource} />
  return <article className={`agent-memory-entry agent-memory-card memory-record-row${owner.locked ? ' is-pinned' : ''}${memory.disabledAt ? ' is-disabled' : ''}${memory.supersededAt || memory.deletedAt ? ' is-archived' : ''}`}
    data-memory-id={memory.id} data-memory-kind={memory.type}>
    <div className="memory-record-heading">
      <span className="memory-kind-badge"><KindIcon size={16} aria-hidden="true" />{t(kindKey)}</span>
      <span>· {t(scope)}</span>
      {showToolbar && !confirmation ? <button type="button" className="memory-record-more" aria-expanded={moreOpen}
        aria-label={t('memoryCardMoreActions')} title={t('memoryCardMoreActions')}
        onClick={() => setMoreOpen((value) => !value)}><Ellipsis size={17} aria-hidden="true" /></button> : null}
      {owner.locked ? <span className="memory-pin-badge" title={t('agentsMemoryLocked')}><KubaiLockKeyhole size={11} aria-hidden="true" />{t('agentsMemoryLocked')}</span> : null}
      {memory.disabledAt ? <span className="memory-disabled-badge">{t('memoryDisabledState')}</span> : null}
    </div>
    <div className="memory-card-body">
      {editing ? <label>{t('agentsMemoryContent')}<textarea aria-label={t('agentsMemoryContent')} value={content} maxLength={4000} rows={5} onChange={(e) => setContent(e.target.value)} /></label>
        : <RoomMessageBody body={memory.content} attachmentIds={[]} collapsible />}
    </div>
    {!confirmation ? <div className="memory-record-meta">
      {evidence}
      {showToolbar || memory.deletedAt ? <MemoryHistory history={memory.history} content={memory.content} busy={busy}
        loadHistory={async () => (await roomsRequest<{ history: CoreMemoryHistoryJson[] }>(agentPath(agentId) + '/memories/' + encodeURIComponent(memory.id) + '/history', 'GET')).history}
        onRollback={showToolbar ? (revision) => mutate({ rollbackRevision: revision }) : undefined} /> : null}
      {Number.isFinite(updated.getTime()) ? <time dateTime={memory.updatedAt} title={updated.toLocaleString(i18n.language)}>
        {updated.toLocaleDateString(i18n.language, { month: 'short', day: 'numeric' })}
      </time> : null}
    </div> : null}
    {memory.supersededAt ? <p className="memory-card-note">{t('agentsMemorySuperseded')}</p> : null}
    {showToolbar && !confirmation ? <div className="agent-memory-actions" hidden={!editing && !moreOpen}>
        <button type="button" className={editing ? 'is-primary' : 'is-ghost'} disabled={busy || (editing && !content.trim())} onClick={() => editing ? void mutate({ content: content.trim() }) : setEditing(true)}>
          {editing ? null : <KubaiSquarePen size={13} aria-hidden="true" />}{t(editing ? 'agentsSave' : 'agentsCorrect')}</button>
        {editing ? <button type="button" className="is-ghost" disabled={busy} onClick={() => { setContent(memory.content); setEditing(false); setError(''); pending.current = null }}>{t('roomsCancel')}</button> : null}
    </div> : null}
    {/* Kept mounted while collapsed so open sub-sections and drafts survive toggling. */}
    {showToolbar && !confirmation ? <div className="agent-memory-more-body" hidden={!moreOpen}>
          <div className="agent-memory-actions">
            <button type="button" disabled={busy} onClick={() => void mutate({ locked: !owner.locked })}>{t(owner.locked ? 'agentsUnlock' : 'agentsLock')}</button>
            <button type="button" disabled={busy} title={t('memoryDisableHint')} onClick={() => void mutate({ disabled: !memory.disabledAt })}>{t(memory.disabledAt ? 'agentsRestore' : 'agentsDisable')}</button>
            <button type="button" disabled={busy} aria-expanded={sharing} onClick={() => setSharing(!sharing)}>{t('agentsShareMemory')}</button>
            <button type="button" disabled={busy} onClick={() => { setConfirmation('forget'); setError('') }}>{t('agentsForget')}</button>
          </div>
          {sharing ? <AgentMemorySharing agentId={agentId} memory={memory} busy={busy} onSave={mutate} /> : null}
          <details><summary>{t('memoryScopeDetails')} · {t('memoryRevision', { revision: memory.revision ?? 1 })}</summary>
            <p>{t('memorySourceConversation')}: {owner.sourceConversationId}</p>
            {owner.sharedConversationIds.map((id) => <p key={id}>{t('memorySharedConversation')}: {id}</p>)}
            {owner.sharedProjectRoots.map((root) => <p key={root}>{t('memoryProject')}: {root}</p>)}
            <p>{t('memoryReferenceBoundary')}</p>
          </details>
          <details className="memory-danger"><summary>{t('memoryAdvancedActions')}</summary>
            <p className="rooms-run-note">{t('memoryDisableHint')}</p>
            <button type="button" disabled={busy} onClick={() => { setConfirmation('erase'); setError('') }}>{t('memoryErase')}</button>
          </details>
    </div> : memory.deletedAt ? <>
      <p className="memory-card-note">{t('agentsForgotten')}</p>
    </> : null}
    {historyOnly && (memory.deletedAt || memory.supersededAt) && !confirmation ? <details className="memory-danger">
      <summary>{t('memoryAdvancedActions')}</summary>
      <button type="button" onClick={() => setConfirmation('erase')}>{t('memoryErase')}</button>
    </details> : null}
    {confirmation ? <AgentMemoryImpact key={conversationId} agentId={agentId} conversationId={conversationId}
      action={confirmation} memoryId={memory.id} onCancel={() => setConfirmation(null)}
      onUpdated={(cleanupPending) => {
        setConfirmation(null)
        if (cleanupPending) onCleanupPending?.()
        onUpdated()
      }} /> : null}
    {error ? <p role="alert" className="rooms-run-error">{error} <button type="button" disabled={busy} onClick={onUpdated}>{t('memoryReload')}</button></p> : null}
  </article>
}
