import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Pin, type LucideIcon } from 'lucide-react'
import {
  KubaiFileText as FileText,
  KubaiGlobe,
  KubaiLibrary,
  KubaiPlus as Plus,
  KubaiSparkles as Sparkles
} from '../icons/kubai-main-icons'
import type { AgentIdentity } from '@shared/rooms-api'
import type { MemoryType } from '../../../../../kun/src/contracts/memory'
import { agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'
import { AgentMemoryCandidates } from './AgentMemoryCandidates'
import { AgentMemoryEntry, type AgentMemoryListEntry } from './AgentMemoryEntry'
import { AgentMarkdownModal } from './AgentMarkdownModal'
import { AgentSoulQuickPanel } from './AgentSoulQuickPanel'

type Page = { memories: AgentMemoryListEntry[]; nextCursor?: string; available: boolean }
type TidyUpResponse = { reviewedCount: number; proposalsCreated: number; candidateIds: string[] }
type Tab = 'overview' | 'pending' | 'history' | 'soul'
type KindFilter = 'all' | 'preference' | 'decision' | 'knowledge'
type QuickTeachType = 'preference' | 'decision' | 'fact'

const QUICK_TEACH_KINDS: ReadonlyArray<{ value: QuickTeachType; key: string; icon: LucideIcon }> = [
  { value: 'preference', key: 'memoryQuickKind_preference', icon: Sparkles },
  { value: 'decision', key: 'memoryQuickKind_decision', icon: Pin },
  { value: 'fact', key: 'memoryQuickKind_fact', icon: KubaiLibrary }
]

const OVERVIEW_FILTERS: ReadonlyArray<{ value: KindFilter; key: string }> = [
  { value: 'all', key: 'memoryFilter_all' },
  { value: 'preference', key: 'memoryFilter_preference' },
  { value: 'decision', key: 'memoryFilter_decision' },
  { value: 'knowledge', key: 'memoryFilter_knowledge' }
]

function matchesKindFilter(type: MemoryType, filter: KindFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'preference') return type === 'preference'
  if (filter === 'decision') return type === 'decision'
  return type !== 'preference' && type !== 'decision'
}

export function AgentMemoryPanel({
  agentId,
  active,
  roomId,
  agent,
  initialTab = 'overview',
  pendingCount = 0,
  onSource,
  onAgentUpdated,
  onMemoriesChanged
}: {
  agentId: string
  active: boolean
  roomId?: string
  agent?: AgentIdentity | null
  initialTab?: Tab
  pendingCount?: number
  onSource: (roomId: string, messageId?: string) => void
  onAgentUpdated?: (agent?: AgentIdentity) => void
  onMemoriesChanged?: () => void
}) {
  const { t } = useTranslation('common')
  const showSoulTab = Boolean(agent)
  const [tab, setTab] = useState<Tab>(initialTab === 'soul' && !showSoulTab ? 'overview' : initialTab)
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [teachText, setTeachText] = useState('')
  const [teachType, setTeachType] = useState<QuickTeachType>('preference')
  const [teachUniversal, setTeachUniversal] = useState(true)
  const [teachBusy, setTeachBusy] = useState(false)
  const [cursor, setCursor] = useState<string | undefined>()
  const [tidyBusy, setTidyBusy] = useState(false)
  const [tidyNote, setTidyNote] = useState('')
  const [tidyError, setTidyError] = useState('')
  const [markdownOpen, setMarkdownOpen] = useState(false)
  const state = useAgentResource<Page>(agentPath(agentId) + '/memories?include_deleted=' + (tab === 'history') +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), active && tab !== 'pending' && tab !== 'soul')
  const [older, setOlder] = useState<AgentMemoryListEntry[]>([])
  useEffect(() => { setTab(initialTab === 'soul' && !showSoulTab ? 'overview' : initialTab) }, [agentId, initialTab, showSoulTab])
  useEffect(() => { setOlder([]); setCursor(undefined) }, [agentId, tab])
  useEffect(() => { setTidyNote(''); setTidyError(''); setTeachText(''); setKindFilter('all') }, [agentId])
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
    const onExternalUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string }>).detail
      if (!detail?.agentId || detail.agentId === agentId) {
        setOlder([]); setCursor(undefined); state.refresh()
      }
    }
    window.addEventListener('kun-agent-memory-updated', onExternalUpdate)
    return () => window.removeEventListener('kun-agent-memory-updated', onExternalUpdate)
  }, [agentId, state.refresh])

  const current = state.data?.memories ?? []
  const allEntries = [...new Map([...older, ...current].map((entry) => [entry.memory.id, entry])).values()]
    // Superseded and forgotten versions belong to History; the overview only lists memories still in effect.
    .filter((entry) => entry.memory.agentContext?.agentId === agentId
      && (tab === 'history' || (!entry.memory.deletedAt && !entry.memory.supersededAt)))
  const visibleEntries = tab === 'overview'
    ? allEntries.filter((entry) => matchesKindFilter(entry.memory.type, kindFilter))
    : allEntries

  const refresh = () => {
    setOlder([]); setCursor(undefined); state.refresh()
    onMemoriesChanged?.()
  }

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
      onMemoriesChanged?.()
    } catch (cause) {
      setTidyError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setTidyBusy(false)
    }
  }

  const submitQuickTeach = async (event: FormEvent) => {
    event.preventDefault()
    const content = teachText.trim()
    if (teachBusy || !content) return
    setTeachBusy(true); setTidyNote(''); setTidyError('')
    try {
      await roomsRequest(agentPath(agentId) + '/memories', 'POST', {
        clientRequestId: roomRequestId(),
        ...(roomId ? { conversationId: roomId } : {}),
        content,
        type: teachType,
        shared: teachType === 'preference' ? teachUniversal : false
      })
      setTeachText('')
      setTidyNote(t('agentsMemoryQuickTeachSaved'))
      refresh()
    } catch (cause) {
      setTidyError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setTeachBusy(false)
    }
  }

  const tabs: readonly Tab[] = showSoulTab ? ['overview', 'pending', 'history', 'soul'] : ['overview', 'pending', 'history']

  return <section className="agent-memory-panel" aria-label={t('agentsMemory')}>
    <div className="agent-memory-header-bar">
      <nav className="memory-section-tabs" aria-label={t('agentsMemory')}>
        {tabs.map((value) => <button type="button" key={value}
          aria-current={tab === value ? 'page' : undefined} onClick={() => setTab(value)}>
          {t('memoryTab_' + value)}
          {value === 'pending' && pendingCount > 0 ? <span className="memory-tab-badge" aria-hidden="true">{pendingCount}</span> : null}
        </button>)}
      </nav>
      <div className="agent-memory-tools">
        <button type="button" className="agent-memory-tool" title={t('agentsMarkdownButton')}
          onClick={() => setMarkdownOpen(true)}>
          <FileText size={14} aria-hidden="true" />
          <span>{t('agentsMarkdownButton')}</span>
        </button>
        {tab !== 'soul' ? (
          <button type="button" className="agent-memory-tool" title={t('agentsMemoryTidyUp')}
            disabled={tidyBusy || state.data?.available === false}
            onClick={() => void runTidyUp()}>
            <Sparkles size={14} aria-hidden="true" />
            <span>{t(tidyBusy ? 'agentsMemoryTidyUpRunning' : 'agentsMemoryTidyUp')}</span>
          </button>
        ) : null}
      </div>
    </div>

    {tidyNote ? <p role="status" className="rooms-run-note memory-status-banner">{tidyNote}</p> : null}
    {tidyError ? <p role="alert" className="rooms-run-error">{tidyError}</p> : null}

    {tab === 'soul' && showSoulTab ? (
      <AgentSoulQuickPanel agentId={agentId} agent={agent} active={active}
        onAgentUpdated={(updated) => onAgentUpdated?.(updated)}
        onOpenMarkdown={() => setMarkdownOpen(true)} />
    ) : tab === 'pending' ? (
      <AgentMemoryCandidates key={agentId} agentId={agentId} active={active} onUpdated={refresh} />
    ) : (
      <>
        {tab === 'overview' ? (
          <>
            <form className="memory-quick-teach" onSubmit={(event) => void submitQuickTeach(event)}>
              <textarea
                rows={2}
                maxLength={4000}
                value={teachText}
                disabled={teachBusy || state.data?.available === false}
                placeholder={t('agentsMemoryQuickTeachPlaceholder')}
                aria-label={t('agentsMemoryQuickTeachLabel')}
                onChange={(event) => setTeachText(event.target.value)}
              />
              <div className="memory-quick-teach-controls">
                <div className="memory-quick-teach-kinds" role="group" aria-label={t('agentsMemoryQuickTeachLabel')}>
                  {QUICK_TEACH_KINDS.map((item) => {
                    const Icon = item.icon
                    return (
                      <button
                        key={item.value}
                        type="button"
                        className={`memory-filter-chip${teachType === item.value ? ' is-selected' : ''}`}
                        aria-pressed={teachType === item.value}
                        onClick={() => setTeachType(item.value)}
                      >
                        <Icon size={12} aria-hidden="true" />
                        {t(item.key)}
                      </button>
                    )
                  })}
                </div>
                <div className="memory-quick-teach-submit">
                  {teachType === 'preference' ? (
                    <label className={`memory-quick-teach-universal${teachUniversal ? ' is-on' : ''}`}>
                      <input type="checkbox" checked={teachUniversal} onChange={(e) => setTeachUniversal(e.target.checked)} />
                      <KubaiGlobe size={12} aria-hidden="true" />
                      <span>{t('agentsMemoryQuickTeachUniversal')}</span>
                    </label>
                  ) : null}
                  <button
                    type="submit"
                    className="rooms-run-primary inline-flex items-center gap-1"
                    disabled={teachBusy || !teachText.trim() || state.data?.available === false}
                  >
                    <Plus size={12} aria-hidden="true" />
                    <span>{t('agentsMemoryQuickTeachSubmit')}</span>
                  </button>
                </div>
              </div>
            </form>

            {allEntries.length > 0 ? (
              <div className="memory-filter-bar" role="group" aria-label={t('agentsMemory')} title={t('memoryOverviewHint')}>
                {OVERVIEW_FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`memory-filter-chip${kindFilter === item.value ? ' is-selected' : ''}`}
                    aria-pressed={kindFilter === item.value}
                    onClick={() => setKindFilter(item.value)}
                  >
                    {t(item.key)}
                  </button>
                ))}
              </div>
            ) : null}

          </>
        ) : null}

        {state.data && !state.data.available ? <p className="rooms-run-note">{t('agentsMemoryDisabled')}</p> : null}
        {visibleEntries.map((entry) => <AgentMemoryEntry key={agentId + ':' + entry.memory.id + ':' + entry.fingerprint} agentId={agentId}
          entry={entry} onSource={onSource} onUpdated={refresh} historyOnly={tab === 'history'} />)}
        {state.data?.nextCursor ? <button type="button" className="rooms-run-secondary" onClick={() => {
          setOlder(allEntries); setCursor(state.data!.nextCursor)
        }}>{t('roomsLoadMore')}</button> : null}
        {state.data && !visibleEntries.length ? <p className="rooms-run-note">
          {allEntries.length > 0 ? t('memoryFilterEmpty') : t('agentsMemoryEmpty')}
        </p> : null}
        {!state.data && !state.error ? <p role="status">{t('roomsLoading')}</p> : null}
        {state.error ? <p role="alert" className="rooms-run-error">{state.error}</p> : null}
      </>
    )}

    {markdownOpen ? <AgentMarkdownModal agentId={agentId} onClose={() => setMarkdownOpen(false)}
      onImported={(result) => {
        if (result.profileUpdated) onAgentUpdated?.(result.agent)
        if (result.memory.candidatesCreated > 0) setTab('pending')
        refresh()
      }} /> : null}
  </section>
}
