import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CircleAlert, RefreshCw } from 'lucide-react'
import type { AgentIdentity, Room } from '@shared/rooms-api'
import { RoomProjectSettings } from './RoomProjectSettings'
import { RoomProjectDetail } from './RoomProjectDetail'
import type { ProjectDraft } from './RoomProjectActions'
import type { ProjectFilter, ProjectInbox, ProjectSelection } from './room-project-inbox'
import './room-projects.css'

export function RoomProjectTray({ room, inbox, onOpen, expanded }: {
  room: Room; inbox: ProjectInbox; onOpen: () => void; expanded: boolean
}) {
  const { t } = useTranslation('common')
  const { counts, error } = inbox
  if (!room.project && !error && !counts.all) return null
  return <section className="rooms-handoff-tray room-project-bar" aria-label={t('roomsHandoffsTitle')}>
    <div className="rooms-handoff-surface">
      <button type="button" className="rooms-handoff-summary" aria-expanded={expanded} onClick={onOpen}>
        <strong>{t(room.project ? 'projectOverview' : 'roomsHandoffsTitle')}</strong>
        <span className="rooms-handoff-counts" role="status">
          {error ? <span data-tone="needs">{t('projectRecheck')}</span> : <>
            {room.project?.paused && <span>{t('projectPaused')}</span>}
            {counts.needs > 0 && <span data-tone="needs"><CircleAlert size={13} />{t('roomsHandoffsNeeds', { count: counts.needs })}</span>}
            {counts.running > 0 && <span>{t('roomsHandoffsRunning', { count: counts.running })}</span>}
            {counts.planned > 0 && <span>{t('roomsHandoffsPlanned', { count: counts.planned })}</span>}
            {!!counts.results && <span>{t('projectResultCount', { count: counts.results })}</span>}
            {!counts.all && room.project && !room.project.paused && <span>{room.project.goal}</span>}
          </>}
        </span>
        <ChevronRight size={15} aria-hidden="true" />
      </button>
    </div>
  </section>
}

const filters = ['all', 'needs', 'running', 'planned'] as const
export function RoomProjectPanel({ room, inbox, agent, onJump, onProfile, onWorkspace, onUpdated, onCreate, onDelegate }: {
  onDelegate: (draft: ProjectDraft) => void
  room: Room; inbox: ProjectInbox; agent?: AgentIdentity; onJump: (id: string, messageId?: string) => void
  onProfile: () => void; onWorkspace: () => void; onUpdated: () => Promise<void>; onCreate: () => void
}) {
  const { t } = useTranslation('common')
  const [tab, setTab] = useState(room.project ? 'overview' : 'tasks')
  const [filter, setFilter] = useState<ProjectFilter>('all')
  const [selection, setSelection] = useState<ProjectSelection>()
  const { counts, groups, sections, refresh, error } = inbox
  const active = tab === 'results' ? 'results' : filter
  const update = async () => { await Promise.all([refresh(), onUpdated()]) }
  const setting = room.project && (tab === 'overview' || tab === 'memory')
  const draft = (body: string) => window.dispatchEvent(new CustomEvent('kun-room-proposal-draft', { detail: { roomId: room.id, body } }))
  const selected = selection && groups?.some(g => g.roomId === selection.roomId)
  return <div className="room-project-panel">
    {selected && selection ? <RoomProjectDetail key={JSON.stringify(selection)} sourceId={room.id} selection={selection}
      onBack={() => setSelection(undefined)} onUpdated={update} onJump={onJump} /> : <>
      <div className="room-project-tabs">
        {(room.project ? ['overview', 'tasks', 'results', 'memory'] : ['tasks', 'results']).map(key =>
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{t(`projectTab_${key}`)}</button>)}
        <button aria-label={t('roomsRefresh')} title={t('roomsRefresh')} onClick={() => { setSelection(undefined); void update() }}><RefreshCw size={14} /></button>
      </div>
      {error && <p role="alert">{error}</p>}
      {setting ? <>
        {tab === 'overview' && <>
          <h3>{room.name}{room.project?.paused ? ` · ${t('projectPaused')}` : ''}</h3>
          <p>{t('projectProgress', { done: counts.results, total: counts.all })}</p>
          {counts.all > 0 && <progress max={counts.all} value={counts.results} aria-label={t('projectResults')} />}
          {counts.needs > 0 && <div className="room-project-actions"><button onClick={() => { setTab('tasks'); setFilter('needs') }}>
            {t('roomsHandoffsNeeds', { count: counts.needs })}<ChevronRight size={14} /></button></div>}
        </>}
        <RoomProjectSettings room={room} agent={agent} memory={tab === 'memory'} onProfile={onProfile} onWorkspace={onWorkspace} onUpdated={update} onStart={draft} />
      </> : <>
        {tab === 'tasks' && <div className="room-project-filters">
          {filters.map(key => <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>{t(`projectFilter_${key}`)} {counts[key]}</button>)}
        </div>}
        {!groups && !error && <p role="status">{t('roomsLoading')}</p>}
        {sections.map(({ group, rows }) => {
          const visible = rows.filter(({ category }) => active === 'all' || active === category)
          const shared = group.roomId !== room.id
          if (!visible.length && (!shared || active !== 'all')) return null
          return <section key={group.roomId} className="room-project-section">
            <div className="room-project-heading">
              <h3>{group.name}{group.priority && ` · P${group.priority}`}{group.paused && ` · ${t('projectPaused')}`}</h3>
              {shared && <div className="room-project-actions">
                {!group.paused && <button onClick={() => onDelegate({ roomId: group.roomId, name: group.name, revision: group.revision, body: '' })}>{t('projectDelegate')}</button>}
                <button onClick={() => onJump(group.roomId)}>{t('projectTalk')} <ChevronRight size={14} /></button>
              </div>}
            </div>
            {!visible.length && <p>{t('projectNoTasks')}</p>}
            {visible.map(({ link, category }) => <button key={link?.id ?? 'direct'} className="room-project-item" data-category={category}
              onClick={() => setSelection({ roomId: group.roomId, linkId: link?.id })}>
              <span><strong>{link?.title ?? t('projectDirect', { count: group.direct })}</strong>
                <small>{link ? t(link.acceptedAt ? 'projectAccepted' : `roomsWorkbenchStatus_${link.status}`) : t('projectFilter_needs')}</small></span>
              {link?.workspace && <small>{link.workspace}</small>}
              {link?.note && <p>{link.note}</p>}
            </button>)}
          </section>
        })}
        {groups && !counts[active] && !(active === 'all' && groups.length > 1) && <p>{t(active === 'results' ? 'projectNoResults' : 'projectNoTasks')}</p>}
        {!room.project && tab === 'tasks' && <div className="room-project-actions"><button onClick={onCreate}>＋ {t('projectCreate')}</button></div>}
      </>}
    </>}
  </div>
}
