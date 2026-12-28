import { MemoryExtractionQuickSettings } from '../memory/MemoryExtractionSettings'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { MemoryPanelTools } from './MemoryPanelTools'
import { useTranslation } from 'react-i18next'
import { ChevronDown, History, Pin, type LucideIcon } from 'lucide-react'
import {
  KubaiFileText as FileText,
  KubaiLibrary,
  KubaiSparkles as Sparkles
} from '../icons/kubai-main-icons'
import { KUN_DEFAULT_AGENT_ID, type AgentIdentity } from '@shared/rooms-api'
import { AgentCodeLearning } from './AgentCodeLearning'
import type { MemoryType } from '../../../../../kun/src/contracts/memory'
import { agentPath, useAgentResource } from './agent-client'
import { roomRequestId, roomsRequest } from './rooms-client'
import { AgentMemoryCandidates } from './AgentMemoryCandidates'
import { AgentMemoryEntry, type AgentMemoryListEntry } from './AgentMemoryEntry'
import { AgentMarkdownModal } from './AgentMarkdownModal'
import { AgentSoulQuickPanel } from './AgentSoulQuickPanel'

type Page = { memories: AgentMemoryListEntry[]; nextCursor?: string; available: boolean }
type TidyUpResponse = { reviewedCount: number; proposalsCreated: number; candidateIds: string[]; staleEvidenceCount?: number }
type Tab = 'overview' | 'pending' | 'history' | 'soul' | 'code'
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
  const panel = useRef<HTMLElement>(null)
  const showSoulTab = Boolean(agent)
  const codeRoom = agentId === KUN_DEFAULT_AGENT_ID && !agent?.executor ? roomId : undefined
  const [selectedTab, setTab] = useState<Tab>(initialTab)
  const tab = (selectedTab === 'code' && !codeRoom) || (selectedTab === 'soul' && !showSoulTab) ? 'overview' : selectedTab
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [teachText, setTeachText] = useState('')
  const [teachType, setTeachType] = useState<QuickTeachType>('preference')
  const [teachUniversal, setTeachUniversal] = useState(true)
  const [teachBusy, setTeachBusy] = useState(false)
  const [cursor, setCursor] = useState<string | undefined>()
  const [editingExtraction, setEditingExtraction] = useState(false)
  const [tidyBusy, setTidyBusy] = useState(false)
  const [tidyNote, setTidyNote] = useState('')
  const [tidyError, setTidyError] = useState('')
  const [markdownOpen, setMarkdownOpen] = useState(false)
  const state = useAgentResource<Page>(agentPath(agentId) + '/memories?include_deleted=' + (tab === 'history') +
    (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), active && (tab === 'overview' || tab === 'history'))
  const [older, setOlder] = useState<AgentMemoryListEntry[]>([])
  useEffect(() => { setTab(initialTab) }, [agentId, roomId, initialTab])
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0
    setOlder([]); setCursor(undefined)
  }, [agentId, roomId, tab])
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
      const summary = res.proposalsCreated > 0
        ? t('agentsMemoryTidyUpCreated', { count: res.proposalsCreated })
        : res.reviewedCount > 0 ? t('agentsMemoryTidyUpClean', { count: res.reviewedCount }) : t('agentsMemoryTidyUpNoChanges')
      setTidyNote(res.staleEvidenceCount
        ? `${summary} ${t('agentsMemoryTidyUpEvidenceSkipped', { count: res.staleEvidenceCount })}` : summary)
      if (res.proposalsCreated > 0) setTab('pending')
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

  const tabs: Tab[] = ['overview']
  if (codeRoom) tabs.push('code')
  tabs.push('pending')
  if (showSoulTab) tabs.push('soul')

  const TeachIcon = QUICK_TEACH_KINDS.find((item) => item.value === teachType)!.icon
  const name = agent?.name || (agentId === KUN_DEFAULT_AGENT_ID ? t('sidebarKun') : '')
  return <section ref={panel} className="agent-memory-panel memory-workspace" aria-label={t('agentsMemory')}>
    <div className="agent-memory-header-bar">
      <nav className="memory-section-tabs" aria-label={t('agentsMemory')}>
        {tabs.map((value) => <button type="button" key={value}
          aria-current={tab === value ? 'page' : undefined} onClick={() => setTab(value)}>
          {t(value === 'soul' ? 'memoryPanelSoul' : 'memoryTab_' + value)}
          {value === 'pending' && pendingCount > 0 ? <span className="memory-tab-badge" title={t('agentsMemoryPendingBadge', { count: pendingCount })}>{pendingCount > 99 ? '99+' : pendingCount}</span> : null}
        </button>)}
      </nav>
      <MemoryPanelTools>
        <button type="button" className="agent-memory-tool" aria-current={tab === 'history' ? 'page' : undefined}
          onClick={() => setTab('history')}>
          <History size={15} aria-hidden="true" />{t('memoryTab_history')}
        </button>
        {tab !== 'soul' ? (
          <button type="button" className="agent-memory-tool" title={t('agentsMemoryTidyUp')}
            disabled={tidyBusy || state.data?.available === false}
            onClick={() => void runTidyUp()}>
            <Sparkles size={14} aria-hidden="true" />
            <span>{t(tidyBusy ? 'agentsMemoryTidyUpRunning' : 'agentsMemoryTidyUp')}</span>
          </button>
        ) : null}
        <button type="button" className="agent-memory-tool" onClick={() => setMarkdownOpen(true)}>
          <FileText size={15} aria-hidden="true" />{t('agentsMarkdownButton')}
        </button>
      </MemoryPanelTools>
    </div>

    {active && tab !== 'soul' && tab !== 'history' && <MemoryExtractionQuickSettings
      editing={editingExtraction} setEditing={setEditingExtraction} />}
    {tidyBusy ? <p role="status" className="memory-status-banner">{t('agentsMemoryTidyUpRunning')}</p> : null}
    {tidyNote ? <p role="status" className="rooms-run-note memory-status-banner">{tidyNote}</p> : null}
    {tidyError ? <MemoryNotice message={tidyError} /> : null}

    {tab === 'code' && codeRoom ? (
      <AgentCodeLearning key={codeRoom} agentId={agentId} conversationId={codeRoom} active={active}
        onUpdated={refresh} onReview={() => setTab('pending')} />
    ) : tab === 'soul' && showSoulTab ? (
      <AgentSoulQuickPanel agentId={agentId} agent={agent} active={active}
        onAgentUpdated={(updated) => onAgentUpdated?.(updated)}
        onOpenMarkdown={() => setMarkdownOpen(true)} />
    ) : tab === 'pending' ? (
      <AgentMemoryCandidates key={roomId ?? agentId} editingExtraction={editingExtraction}
        changeModel={() => setEditingExtraction(true)} agentId={agentId} conversationId={roomId} active={active} onUpdated={refresh} />
    ) : (
      <>
        <h2 className="memory-panel-title">{tab === 'history' ? t('memoryTab_history')
          : name ? t('memoryPanelTitle', { name }) : t('agentsMemory')}</h2>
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
                <label className="memory-quick-kind">
                  <TeachIcon size={14} aria-hidden="true" />
                  <select value={teachType} disabled={teachBusy} aria-label={t('memoryPanelKind')}
                    onChange={(event) => setTeachType(event.target.value as QuickTeachType)}>
                    {QUICK_TEACH_KINDS.map((item) => <option key={item.value} value={item.value}>{t(item.key)}</option>)}
                  </select>
                  <ChevronDown size={13} aria-hidden="true" />
                </label>
                <div className="memory-quick-teach-submit">
                  {teachType === 'preference' ? (
                    <label className={`memory-quick-teach-universal${teachUniversal ? ' is-on' : ''}`}>
                      <input type="checkbox" checked={teachUniversal} disabled={teachBusy}
                        aria-label={t('agentsMemoryQuickTeachUniversal')} onChange={(e) => setTeachUniversal(e.target.checked)} />
                      <span title={t('agentsMemoryQuickTeachUniversal')}>{t('memoryPanelShared')}</span>
                    </label>
                  ) : null}
                  <button
                    type="submit"
                    className="rooms-run-primary inline-flex items-center gap-1"
                    disabled={teachBusy || !teachText.trim() || state.data?.available === false}
                  >
                    {t('memoryPanelSave')}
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
          entry={entry} conversationId={roomId} onSource={onSource} onUpdated={refresh} historyOnly={tab === 'history'}
          onCleanupPending={() => { setTidyError(''); setTidyNote(t('memoryImpactCleanupPending')) }} />)}
        {state.data?.nextCursor ? <button type="button" className="rooms-run-secondary" onClick={() => {
          setOlder(allEntries); setCursor(state.data!.nextCursor)
        }}>{t('roomsLoadMore')}</button> : null}
        {state.data && !visibleEntries.length ? <p className="rooms-run-note">
          {allEntries.length > 0 ? t('memoryFilterEmpty') : t('agentsMemoryEmpty')}
        </p> : null}
        {!state.data && !state.error ? <p role="status">{t('roomsLoading')}</p> : null}
        {state.error ? <MemoryNotice message={state.error} retry={state.refresh} /> : null}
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

function MemoryNotice({ message, retry }: { message: string; retry?: () => void }) {
  const { t } = useTranslation('common')
  return <div role="alert" className="memory-panel-notice">
    {t('memoryPanelError')}
    {retry ? <button type="button" onClick={retry}>{t('memoryReload')}</button> : null}
    <details><summary>{t('memoryPanelDetails')}</summary><code>{message}</code></details>
  </div>
}
