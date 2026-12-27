import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RoomDirectImConnections } from './RoomDirectImConnections'
import {
  AlarmClock,
  BookUser,
  Brain,
  ChevronDown,
  CircleAlert,
  Clock,
  Cpu,
  Eraser,
  FolderOpen,
  Folders,
  IdCard,
  ListTodo,
  Menu,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  PanelRightOpen,
  PlugZap,
  Radar,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  UserX,
  X,
  type LucideIcon
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentDirectActivity, Room } from '@shared/rooms-api'
import { RoomAvatar } from './RoomAvatar'
import { RoomPopover } from './RoomPopover'
import { RailReopenButton, useRailCollapseStore } from '../workbench/rail-collapse'
import { isRemoteWeb } from '../../lib/remote-mobile'
import { RoomExecutionGates } from './RoomTaskGates'
import { agentPath, useAgentResource } from './agent-client'
import { roomPath, roomRequestId, roomsRequest } from './rooms-client'
import { AgentRecoveryNotice } from '../chat/AgentRecoveryNotice'
import { modelLabel, type AgentModels } from './AgentModelSettings'
import type { ConversationRemoval } from './agent-chat-removal'
import './rooms-direct.css'
import './conversation-manage.css'

export function useDirectChat(room: Room | null, onUpdated: () => Promise<void>) {
  const resource = useAgentResource<AgentDirectActivity>(room?.conversationKind === 'user_agent' ? roomPath(room.id) + '/direct' : null,
    true, room ? `${room.id}:${room.privateEpoch ?? 0}` : null)
  const [error, setError] = useState('')
  const failedStop = useRef<{ roomId: string; requestId: string } | null>(null)
  const scope = useRef(room?.id); scope.current = room?.id
  useEffect(() => {
    const pending = failedStop.current
    if (!pending || pending.roomId !== room?.id || resource.error) return
    const request = resource.data?.requests.find((item) => item.id === pending.requestId)
    // A transport error can follow a committed stop. Reconcile only from the
    // same request's authoritative cancellation, never by replaying the action.
    if (request?.status === 'cancelled' && resource.data?.active?.id !== pending.requestId) {
      failedStop.current = null
      setError('')
    }
  }, [room?.id, resource.data, resource.error, error])
  useEffect(() => { failedStop.current = null; setError('') }, [room?.id])
  const act = async (action: 'stop' | 'retry', target = resource.data?.active) => {
    if (!room || !target) return
    setError('')
    failedStop.current = null
    try { await roomsRequest(roomPath(room.id) + '/direct/' + target.id, 'POST', { clientRequestId: roomRequestId(), expectedRevision: target.revision, action }); resource.refresh() }
    catch (cause) {
      if (scope.current === room.id) {
        if (action === 'stop') failedStop.current = { roomId: room.id, requestId: target.id }
        setError(String(cause))
        resource.refresh()
      }
    }
  }
  const context = async (action: 'reset' | 'workspace') => {
    if (!room) return
    failedStop.current = null
    setError('')
    try {
      const selection = action === 'workspace' ? await window.kunGui.pickWorkspaceDirectory() : undefined
      if (selection?.canceled) return
      await roomsRequest(roomPath(room.id) + '/direct/context', 'POST', { action, path: selection?.path,
        expectedRevision: room.revision, clientRequestId: roomRequestId() })
      await onUpdated(); resource.refresh()
    } catch (cause) { if (scope.current === room.id) setError(String(cause)) }
  }
  const lookAround = async (focus?: string) => {
    if (!room) return
    setError('')
    try {
      await roomsRequest(roomPath(room.id) + '/direct/look-around', 'POST', {
        clientRequestId: roomRequestId(), ...(focus ? { focus } : {})
      })
      await onUpdated(); resource.refresh()
    } catch (cause) { if (scope.current === room.id) setError(String(cause)) }
  }
  const resumeHold = async () => {
    if (!room) return
    setError('')
    try {
      await roomsRequest(roomPath(room.id) + '/direct/resume-hold', 'POST', {})
      resource.refresh()
    } catch (cause) { if (scope.current === room.id) setError(String(cause)) }
  }
  const refresh = () => {
    if (scope.current !== room?.id) return
    failedStop.current = null
    setError('')
    resource.refresh()
  }
  return { ...resource, error: error || resource.error, refresh, act, context, lookAround, resumeHold }
}
/** Close affordance for transient bot notices; the dismissed identity stays hidden until the notice content changes. */
export function RoomNoticeDismiss({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useTranslation('common')
  return <button type="button" className="rooms-notice-dismiss" aria-label={t('roomsDismissNotice')} title={t('roomsDismissNotice')}
    onClick={onDismiss}><X size={14} aria-hidden="true" /></button>
}
export function RoomDirectHeader({ room, watchEntry, models, onSidebar, onSearch, onProfile, onInfo, onRemove, onModels, onFiles, onReminders, onReset, onConnect, onApps, onTasks, onLookAround, onSession, sessionOpen, sessionDisabled, embedded = false, onToggleLeftSidebar, onManageAgents, onMemory, memoryOpen = false, pendingMemoryCount = 0, onAutomations, automationsOpen = false, appsStatus }: {
  watchEntry?: ReactNode
  room: Room; models?: AgentModels | null; onSidebar: () => void; onSearch: () => void; onProfile: () => void; onModels: () => void
  onInfo?: () => void; onRemove?: (removal: ConversationRemoval) => void
  onFiles: () => void; onReminders: () => void; onReset: () => void; onConnect: () => void; onApps?: () => void; onTasks: () => void; onLookAround?: () => void
  onSession: () => void; sessionOpen: boolean; sessionDisabled: boolean
  embedded?: boolean; onToggleLeftSidebar?: () => void; onManageAgents?: () => void
  onMemory?: () => void; memoryOpen?: boolean; pendingMemoryCount?: number
  onAutomations?: () => void; automationsOpen?: boolean
  appsStatus?: { connected: number; needsAuth: number }
}) {
  const { t } = useTranslation('common')
  const member = room.members[0]
  // The right rail already carries these tools; the header stands in only while there is no rail.
  const railCollapsed = useRailCollapseStore((state) => state.collapsed)
  const showTools = !embedded || railCollapsed || isRemoteWeb()
  const loaded = useAgentResource<AgentModels>(
    models !== undefined || !member.participantAgentId ? null : agentPath(member.participantAgentId) + '/models'
  )
  const current = models ?? loaded.data
  // A coding Agent keeps its engine model; Kun's model settings do not apply.
  const engineModel = current?.agent?.executor?.model
  const coding = Boolean(engineModel)
  // Grouped like the Code menus: who the Agent is, where it works, then destructive actions.
  const menuItems: Array<{ id: string; icon: LucideIcon; label: string; run: () => void } | null> = [
    ...(onInfo ? [{ id: 'info', icon: IdCard, label: t('conversationViewAgentInfo'), run: onInfo }] : []),
    { id: 'profile', icon: BookUser, label: t('agentsProfileAndMemory'), run: onProfile },
    ...(coding ? [] : [{ id: 'models', icon: Cpu, label: t('directModels'), run: onModels }]),
    null,
    { id: 'files', icon: Folders, label: t('directFiles'), run: onFiles },
    { id: 'connect', icon: FolderOpen, label: t('directConnectProject'), run: onConnect },
    { id: 'tasks', icon: ListTodo, label: t('roomsTasks'), run: onTasks },
    { id: 'reminders', icon: AlarmClock, label: t('roomsReminders'), run: onReminders },
    ...(!coding && onLookAround ? [{ id: 'look_around', icon: Radar, label: t('roomsDirectLookAround'), run: onLookAround }] : []),
    ...(onApps ? [{ id: 'apps', icon: PlugZap, label: t('roomsAppsTitle'), run: onApps }] : []),
    null,
    { id: 'context', icon: Eraser, label: t('directNewContext'), run: onReset }
  ]
  return <header className="rooms-main-titlebar rooms-header direct-header">
    {embedded ? <button className="rooms-icon-button" aria-label={t('sidebarToggle')} onClick={onToggleLeftSidebar}><PanelLeft size={18} /></button>
      : <button className="rooms-icon-button rooms-sidebar-toggle" aria-label={t('roomsLabel')} onClick={onSidebar}><Menu size={18} /></button>}
    <button className="direct-chat-title" title={onInfo ? t('conversationViewAgentInfo') : undefined} onClick={onInfo ?? onProfile}><RoomAvatar member={member} label={member.displayName} size={36} /><span className="direct-chat-title-text"><strong>{member.displayName}</strong>{!embedded ? <small>{engineModel ?? modelLabel(current?.main)}</small> : null}</span></button>
    {embedded ? <button className="direct-workspace-control" onClick={onConnect} title={room.privateWorkspace ?? t('agentPrivateWorkspace')}>
      <FolderOpen size={14} /><span>{room.privateWorkspace?.replaceAll('\\', '/').split('/').at(-1) ?? t('agentPrivateWorkspace')}</span><ChevronDown size={14} /></button> : null}
    <div className="direct-header-spacer" />
    {watchEntry}
    {embedded && onApps && appsStatus && appsStatus.needsAuth > 0 ? (
      <button type="button" className="direct-connectors-pill is-attention"
        onClick={onApps} title={t('roomsAppsTitle')}>
        <PlugZap size={14} aria-hidden="true" />
        <span>{t('directHeaderAppsNeedsAuth', { count: appsStatus.needsAuth })}</span>
      </button>
    ) : null}
    {embedded && member.participantAgentId && typeof window !== 'undefined' && !window.kunGui?.isRemoteWeb &&
      typeof window.kunGui?.personalAgentIm === 'function' ? (
      <RoomDirectImConnections key={`${room.id}:${member.participantAgentId}`} roomId={room.id} name={member.displayName} />
    ) : null}
    {showTools && !coding && onMemory ? <button type="button" className="rooms-icon-button is-companion-toggle"
      data-header-tool="memory"
      aria-label={t('rightPanelAgentMemory')} title={t('rightPanelAgentMemory')}
      aria-pressed={memoryOpen} onClick={onMemory}>
      <Brain size={18} />
      {pendingMemoryCount > 0 ? <span className="direct-header-badge" aria-hidden="true">{pendingMemoryCount > 9 ? '9+' : pendingMemoryCount}</span> : null}
    </button> : null}
    {showTools && !coding && onAutomations ? <button type="button" className="rooms-icon-button is-companion-toggle"
      data-header-tool="automations"
      aria-label={t('rightPanelRoomAutomations')} title={t('rightPanelRoomAutomations')}
      aria-pressed={automationsOpen} onClick={onAutomations}>
      <Radar size={18} />
    </button> : null}
    {onManageAgents ? <button type="button" className="rooms-icon-button" aria-label={t('directManageAllAgents')} title={t('directManageAllAgents')} onClick={onManageAgents}><SlidersHorizontal size={18} /></button> : null}
    <button className="rooms-icon-button" aria-label={t('roomsSearchMessages')} onClick={onSearch}><Search size={18} /></button>
    {showTools ? <button type="button" className="rooms-icon-button is-session-toggle" aria-label={t('roomsViewAgentSession')}
      title={`${t('roomsViewAgentSession')} (${typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '') ? '⌘.' : 'Ctrl+.'})`}
      aria-pressed={sessionOpen} disabled={sessionDisabled} onClick={onSession}><PanelRight size={18} /></button> : null}
    <RoomPopover label={t('roomsMoreActions')} trigger={<MoreHorizontal size={16} />} align="end" width={256} maxHeight={560} className="rooms-icon-button">
      {(close) => <div className="rooms-menu-list conversation-menu">
        {menuItems.map((item, index) => item ? <button type="button" key={item.id} data-conversation-action={item.id}
          onClick={() => { close(); item.run() }}><item.icon size={16} aria-hidden="true" /><span>{item.label}</span></button>
          : <hr key={'separator-' + index} />)}
        {onRemove ? <>
          <hr />
          <button type="button" className="is-danger" data-conversation-action="conversation" onClick={() => { close(); onRemove('conversation') }}>
            <Trash2 size={16} aria-hidden="true" /><span>{t('conversationDeleteChat')}</span></button>
          {member.participantAgentId ? <button type="button" className="is-danger" data-conversation-action="agent"
            onClick={() => { close(); onRemove('agent') }}><UserX size={16} aria-hidden="true" /><span>{t('conversationDeleteAgent')}</span></button> : null}
        </> : null}
      </div>}
    </RoomPopover>
    {embedded ? <RailReopenButton /> : null}
  </header>
}
export function RoomDirectProgress({ room, state, onRun, openRunId, onModels, activityInTimeline = false, gatesInTimeline = false }: { room: Room; state: ReturnType<typeof useDirectChat>; onRun: (id: string) => void; openRunId?: string; onModels: () => void; activityInTimeline?: boolean; gatesInTimeline?: boolean }) {
  const { t } = useTranslation('common')
  const [dismissed, setDismissed] = useState('')
  useEffect(() => setDismissed(''), [room.id])
  const active = state.data?.active
  const latest = state.data?.requests[0]
  const settled = !active && latest && ['failed', 'cancelled', 'recovery_required'].includes(latest.status) ? latest : undefined
  const runId = active?.runId
  const queued = Math.max(0, (state.data?.pendingCount ?? 0) - 1)
  const failedKey = settled ? `failed:${settled.id}:${settled.status}:${settled.error ?? ''}` : ''
  // A failure already acknowledged when this visit first sees it was shown on
  // an earlier visit; reopening the chat must not raise it again. One seen
  // during this visit stays until dismissed.
  const arrival = useRef({ roomId: room.id, seenBefore: new Map<string, boolean>() })
  if (arrival.current.roomId !== room.id) arrival.current = { roomId: room.id, seenBefore: new Map() }
  if (settled && !arrival.current.seenBefore.has(failedKey)) {
    arrival.current.seenBefore.set(failedKey, settled.status === 'failed' && settled.failureAcknowledged === true)
  }
  const failed = settled && !arrival.current.seenBefore.get(failedKey) ? settled : undefined
  const errorKey = state.error ? `error:${state.error}` : ''
  // Seeing the failure here is the acknowledgement the sidebar's pending badge waits for.
  const acknowledging = useRef('')
  const refreshActivity = useRef(state.refresh); refreshActivity.current = state.refresh
  const unseenFailure = failed?.status === 'failed' && !failed.failureAcknowledged ? `${failed.id}:${failed.revision}` : ''
  useEffect(() => {
    if (!unseenFailure) return
    const requestId = unseenFailure.slice(0, unseenFailure.lastIndexOf(':'))
    const acknowledge = () => {
      if (acknowledging.current === unseenFailure || !document.hasFocus()) return
      acknowledging.current = unseenFailure
      void roomsRequest(`${roomPath(room.id)}/requests/${encodeURIComponent(requestId)}/acknowledge`, 'POST',
        { clientRequestId: roomRequestId() }).then(() => refreshActivity.current()).catch(() => { acknowledging.current = '' })
    }
    acknowledge()
    window.addEventListener('focus', acknowledge)
    return () => window.removeEventListener('focus', acknowledge)
  }, [room.id, unseenFailure])
  const recovery = !active && !room.deletedAt && !room.archivedAt ? state.data?.recovery : undefined
  const rateLimitHold = state.data?.rateLimitHold
  if (!active && !recovery && !rateLimitHold && !(failed && failedKey !== dismissed) && !(state.error && errorKey !== dismissed) && !room.privateWorkspace) return null
  return <div className="direct-progress">
    {room.privateWorkspace ? <p className="direct-project"><FolderOpen size={14} /><span title={room.privateWorkspace}>{room.privateWorkspace.split('/').at(-1)}</span></p> : null}
    {recovery && <AgentRecoveryNotice recovery={recovery}
      key={`${room.id}:${recovery.sourceTurnId}:${recovery.revision}:${recovery.roomRevision}:${recovery.readyAt}`}
      onContinue={async action => {
        const { sourceTurnId, revision, roomRevision, requestId } = recovery
        try { await roomsRequest(`${roomPath(room.id)}/direct/recover`, 'POST', { action, sourceTurnId, revision, roomRevision, requestId }) }
        finally { state.refresh() }
      }} />}
    {rateLimitHold && (!recovery || rateLimitHold.heldCount > 0) ? <div className="direct-rate-limit-hold" role="status">
      <Clock size={14} aria-hidden="true" />
      <span>
        <strong>{t('roomsDirectRateLimitHold', { time: new Date(rateLimitHold.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })}</strong>
        {rateLimitHold.heldCount > 0 ? ` · ${t('roomsDirectRateLimitHeldCount', { count: rateLimitHold.heldCount })}` : ''}
      </span>
      <button type="button" onClick={() => void state.resumeHold?.()}>{t('roomsDirectResumeHold')}</button>
    </div> : null}
    {active && !activityInTimeline ? <div className="direct-progress-line"><span className="rooms-typing-dots" aria-hidden="true"><span className="rooms-typing-dot" /><span className="rooms-typing-dot" /><span className="rooms-typing-dot" /></span><span role="status">{t(state.data?.approvals.length ? 'roomsState_needs_approval' : state.data?.userInputs.length ? 'roomsState_needs_input' : active.status === 'pending' ? 'directQueued' : active.status === 'recovery_required' ? 'directReconciling' : active.status === 'stopping' ? 'directStopping' : active.steer ? 'directSteered' : 'directResponding')}{queued ? ' · ' + t('directQueuedCount', { count: queued }) : ''}</span>
      {runId ? <button type="button" aria-pressed={openRunId === runId} className={openRunId === runId ? 'is-active' : ''} onClick={() => onRun(runId)}><PanelRightOpen size={14} />{t('roomsViewAgentSession')}</button> : null}</div> : null}
    {state.data && !gatesInTimeline ? <RoomExecutionGates detail={{ ...state.data, userInputs: [] }} onUpdated={async () => state.refresh()} /> : null}
    {!recovery && failed && failedKey !== dismissed ? <div className="direct-failed" role="status"><CircleAlert size={16} /><span>{directFailureText(failed, t)}</span>
      <RoomNoticeDismiss onDismiss={() => setDismissed(failedKey)} />
      <span className="direct-failed-actions">
        {failed.status !== 'recovery_required' ? <button type="button" className="is-primary" onClick={() => void state.act('retry', failed)}><RotateCcw size={14} />{t('directRetry')}</button> : null}
        <button type="button" onClick={onModels}>{t('directModels')}</button>
        {failed.runId ? <button type="button" aria-pressed={openRunId === failed.runId} className={'is-session' + (openRunId === failed.runId ? ' is-active' : '')} onClick={() => onRun(failed.runId!)}><PanelRightOpen size={14} />{t('directActivityViewProcess')}</button> : null}
      </span></div> : null}
    {state.error && errorKey !== dismissed ? <p role="alert" className="rooms-run-error is-dismissible"><span>{state.error}</span>
      <RoomNoticeDismiss onDismiss={() => setDismissed(errorKey)} /></p> : null}
  </div>
}
/**
 * The runtime records one generic English sentence for every failed private
 * turn; the cause lives in the Agent session. Show localized guidance for it
 * and keep any specific error the runtime did provide.
 */
export function directFailureText(failed: { status: string; error?: string }, t: (key: string) => string): string {
  if (failed.status === 'cancelled') return failed.error || t('directStopped')
  if (!failed.error) return t('directFailed')
  return failed.error.startsWith('The response failed.') ? t('directFailedPartial') : failed.error
}
export { RoomDirectFiles } from './RoomDirectFiles'
