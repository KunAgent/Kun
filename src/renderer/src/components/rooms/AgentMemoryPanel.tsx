import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileText, Sparkles } from 'lucide-react'
import { agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'
import { AgentMemoryCandidates } from './AgentMemoryCandidates'
import { AgentMemoryEntry, type AgentMemoryListEntry } from './AgentMemoryEntry'
import { AgentMarkdownModal } from './AgentMarkdownModal'

type Page = { memories: AgentMemoryListEntry[]; nextCursor?: string; available: boolean }
type TidyUpResponse = { reviewedCount: number; proposalsCreated: number; candidateIds: string[] }
type Tab = 'overview' | 'pending' | 'history'
export function AgentMemoryPanel({ agentId, active, onSource }: {
  agentId: string; active: boolean; onSource: (roomId: string, messageId?: string) => void
}) {
  const { t } = useTranslation('common')
  const [tab, setTab] = useState<Tab>('overview')
  const [cursor, setCursor] = useState<string | undefined>()
  const [tidyBusy, setTidyBusy] = useState(false)
  const [tidyNote, setTidyNote] = useState('')
  const [tidyError, setTidyError] = useState('')
  const [markdownOpen, setMarkdownOpen] = useState(false)
  const state = useAgentResource<Page>(agentPath(agentId) + '/memories?include_deleted=' + (tab === 'history') +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), active && tab !== 'pending')
  const [older, setOlder] = useState<AgentMemoryListEntry[]>([])
  useEffect(() => { setOlder([]); setCursor(undefined) }, [agentId, tab])
  useEffect(() => { setTidyNote(''); setTidyError('') }, [agentId])
  const current = state.data?.memories ?? []
  const entries = [...new Map([...older, ...current].map((entry) => [entry.memory.id, entry])).values()]
    .filter((entry) => entry.memory.agentContext?.agentId === agentId && (tab === 'history' || !entry.memory.deletedAt))
  const refresh = () => { setOlder([]); setCursor(undefined); state.refresh() }
  const runTidyUp = async () => {
    if (tidyBusy) return
    setTidyBusy(true); setTidyNote(''); setTidyError('')
    try {
      const res = await roomsRequest<TidyUpResponse>(agentPath(agentId) + '/memories/tidy-up', 'POST', {
        clientRequestId: roomRequestId()
      })
      if (res.proposalsCreated > 0) {
        setTidyNote(t('agentsMemoryTidyUpCreated', { count: res.proposalsCreated }))
        setTab('pending')
      } else {
        setTidyNote(t('agentsMemoryTidyUpClean', { count: res.reviewedCount }))
      }
    } catch (cause) {
      setTidyError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setTidyBusy(false)
    }
  }
  return <section className="agent-memory-panel" aria-label={t('agentsMemory')}>
    <p className="rooms-run-note">{t('agentsMemoryBoundary')}</p>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <nav className="memory-section-tabs" aria-label={t('agentsMemory')}>
        {(['overview', 'pending', 'history'] as const).map((value) => <button type="button" key={value}
          aria-current={tab === value ? 'page' : undefined} onClick={() => setTab(value)}>{t('memoryTab_' + value)}</button>)}
      </nav>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rooms-run-secondary inline-flex items-center gap-1.5"
          onClick={() => setMarkdownOpen(true)}>
          <FileText size={13} aria-hidden="true" />
          <span>{t('agentsMarkdownButton')}</span>
        </button>
        <button type="button" className="rooms-run-secondary inline-flex items-center gap-1.5"
          disabled={tidyBusy || state.data?.available === false}
          onClick={() => void runTidyUp()}>
          <Sparkles size={13} aria-hidden="true" />
          <span>{t(tidyBusy ? 'agentsMemoryTidyUpRunning' : 'agentsMemoryTidyUp')}</span>
        </button>
      </div>
    </div>
    {tidyNote ? <p role="status" className="rooms-run-note">{tidyNote}</p> : null}
    {tidyError ? <p role="alert" className="rooms-run-error">{tidyError}</p> : null}
    {tab === 'pending' ? <AgentMemoryCandidates key={agentId} agentId={agentId} active={active} onUpdated={refresh} /> : <>
      {tab === 'overview' ? <p className="rooms-run-note">{t('memoryOverviewHint')}</p> : null}
      {state.data && !state.data.available ? <p className="rooms-run-note">{t('agentsMemoryDisabled')}</p> : null}
      {entries.map((entry) => <AgentMemoryEntry key={agentId + ':' + entry.memory.id + ':' + entry.fingerprint} agentId={agentId}
        entry={entry} onSource={onSource} onUpdated={refresh} historyOnly={tab === 'history'} />)}
      {state.data?.nextCursor ? <button type="button" className="rooms-run-secondary" onClick={() => {
        setOlder(entries); setCursor(state.data!.nextCursor)
      }}>{t('roomsLoadMore')}</button> : null}
      {state.data && !entries.length ? <p className="rooms-run-note">{t('agentsMemoryEmpty')}</p> : null}
      {!state.data && !state.error ? <p role="status">{t('roomsLoading')}</p> : null}
      {state.error ? <p role="alert" className="rooms-run-error">{state.error}</p> : null}
    </>}
    {markdownOpen ? <AgentMarkdownModal agentId={agentId} onClose={() => setMarkdownOpen(false)}
      onImported={(result) => {
        if (result.memory.candidatesCreated > 0) setTab('pending')
        refresh()
      }} /> : null}
  </section>
}
