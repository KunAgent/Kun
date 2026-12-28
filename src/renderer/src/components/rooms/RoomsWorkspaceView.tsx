// Loaded first, as the retired Rooms sidebar did, so later surfaces still win.
import './rooms-polish.css'
import { AgentModelSettings, type AgentModels } from './AgentModelSettings'
import { useDirectChat, RoomDirectHeader, RoomDirectProgress, RoomDirectFiles, RoomNoticeDismiss } from './RoomDirectChat'
import './rooms-direct.css'
import { RoomUserAvatarEditor } from './RoomUserAvatarEditor'
import { RemoteWardrobeDropCard } from './RoomWardrobeDropCard'
import { useRoomUserProfileSync } from './room-user-profile'
import './rooms-init-im.css'
import { AgentHandoffPanel } from './AgentHandoffPanel'
import { AgentDirectory } from './AgentDirectory'
import { AgentMemoryPanel } from './AgentMemoryPanel'
import { RoomDirectEmptyWelcome } from './RoomDirectEmptyWelcome'
import { RoomInlineMemoryBar } from './RoomInlineMemoryBar'
import { useRoomCompanionState } from './useRoomCompanionState'
import { agentPath, useAgentResource } from './agent-client'
import { KUN_DEFAULT_AGENT_ID, type AgentIdentity } from '@shared/rooms-api'
import { roomRequestId, roomsRequest } from './rooms-client'
import { useEffect, useMemo, useState, useRef, type ReactElement, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { MessagesSquare } from 'lucide-react'
import { isRemoteWeb } from '../../lib/remote-mobile'
import type { RoomContentOpenTarget, RoomContentReference, RoomMessage, SendRoomMessage } from '@shared/rooms-api'
import { useChatStore } from '../../store/chat-store'
import { RoomSettings, roomButtonClass } from './RoomSettings'
import { RoomComposer } from './RoomComposer'
import { RoomDirectModelPicker } from './RoomDirectModelPicker'
import { RoomHeader } from './RoomHeader'
import { RoomMemberDetails } from './RoomMemberDetails'
import { roomsClient } from './rooms-client'
import { isPatrolRoom, PatrolDraft, proposePatrol } from './RoomGitHubPatrol'
import { healthProposal, RoomHealthDraft, type HealthDraft } from './RoomHealthDraft'
import { patrolProposal } from '@shared/github-patrol'
import { useRooms } from './useRooms'
import './rooms.css'
import './rooms-chat-surface.css'
import './rooms-code-surface.css'
import { RoomTimeline } from './RoomTimeline'
import { RoomTaskStrip } from './RoomTaskStrip'
import { RoomOverview } from './RoomOverview'
import { useRoomTopics } from './useRoomTopics'
import {
  continueRoomTopic,
  RoomPeerActivity,
  RoomPeerSummary
} from './RoomPeerActivity'
import { isKunDirect } from './kun-direct'
import { KunTurnStatus } from './KunTurnStatus'
import './kun-direct.css'
import { RoomAgentActivity, directActivityLabelKey, groupActivity } from './RoomAgentActivity'
import { useRoomReplyAwaiting } from './use-room-reply-awaiting'
import { RoomPendingSendRow } from './RoomPendingSendRow'
import { useRoomPendingSends, type RoomPendingAttachment } from './useRoomPendingSends'
import { roomRespondingMemberIds, roomWaitingMemberIds } from './room-receipt-helpers'
import { RoomRunInspector } from './RoomRunInspector'
import { RoomAgentSession } from './RoomAgentSession'
import { RoomDrawerNavigation, useRoomDrawerNavigation } from './RoomDrawerNavigation'
import { RoomDrawerTask } from './RoomDrawerTask'
import { RoomReplyThread } from './RoomReplyThread'
import { RoomReminderList } from './RoomReminderList'
import { KunDailyPanel, KunDailySettings } from './KunDailyPanel'
import { RoomAutomationsPanel } from './RoomAutomationsPanel'
import { RoomContentPreview } from './RoomContentPreview'
import { RoomRunSummary } from './RoomRunSummary'
import { useRoomPresentationPreferences } from './room-presentation-preferences'
import { openRoomContentTarget } from './room-content-navigation'
import { registerRoomThreadOpener } from './workbench-navigation'
import { otherUserInputAnswers, RoomChoiceCard, submitRoomUserInput, type ChoiceResult } from './RoomChoiceCard'
import { RoomChoiceDock, RoomChoiceReceipt } from './RoomChoiceDock'
import { RoomApprovalDock } from './RoomApprovalDock'
import { SessionWatchEntry } from './SessionWatchHost'
import { useWatchLanguage } from './watch-language-entry'
import { RoomHandoffTray } from './RoomHandoffTray'
import { RoomProjectPanel, RoomProjectTray } from './RoomProjectPanel'
import { askProjectChoice, projectHandoffDrafts, RoomProjectHandoff, type ProjectDraft } from './RoomProjectActions'
import { RoomProjectCreate } from './RoomProjectCreate'
import { projectCreationGoal, projectSurface, useProjectInbox } from './room-project-inbox'
import { RoomExcalidrawConsumer } from './useRoomExcalidrawConsumer'
import { RoomExcalidrawPanel } from './RoomExcalidrawPanel'
import { RoomAppsPanel } from './RoomAppsPanel'
import { useRoomExcalidrawStore, roomExcalidrawBoard } from './room-excalidraw-store'
import { RoomWorkbenchRightPanel } from './RoomWorkbenchRightPanel'
import { RoomAgentBrowserStatus } from './RoomAgentBrowser'
import { AgentDetails } from './AgentDetails'
import { AGENT_MEMORY_TAB, KUN_DAILY_TAB, ROOM_AUTOMATIONS_TAB, ROOM_COLLABORATION_TAB, useRoomWorkbenchPanel } from './useRoomWorkbenchPanel'
import { AGENT_CHAT_SELECTED_KEY, openAgentConversation, openAgentConversationRoom, useAgentChatNavigationStore } from './agent-chat-navigation'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import { roomWorkbenchScopeKey } from './room-surface-selection'
import { useRoomActivityCounts } from './room-activity-counts'
import { openAgentChatDialog } from './agent-chat-picker'
import { AgentInfoBoard } from './AgentInfoBoard'
import { GroupInfoBoard } from './GroupInfoBoard'
import { removalTargetFromRoom } from './agent-chat-removal'
import { useConversationInfoBoard } from './useConversationInfoBoard'
import { useConversationRemoval } from './useConversationRemoval'
import './conversation-info.css'

const surface = 'agent-chat'

/**
 * One Code conversation: an Agent private chat, a group or an Agent pair
 * transcript. The conversation list lives in the Code sidebar; this view keeps
 * the selected room's history, composer and shared right panel.
 */
export function RoomsWorkspaceView({
  onOpenThread,
  onOpenContentTarget,
  onOpenPlugins = () => undefined,
  initialRoomId,
  onToggleLeftSidebar = () => undefined
}: {
  onOpenThread: (id: string, turnId?: string) => void | Promise<void>
  onOpenContentTarget?: (target: RoomContentOpenTarget) => void | Promise<void>
  onOpenPlugins?: () => void
  initialRoomId?: string
  onToggleLeftSidebar?: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  useEffect(() => registerRoomThreadOpener(onOpenThread), [onOpenThread])
  const state = useRooms('group', false, { initialSelectedId: initialRoomId,
    selectionKey: AGENT_CHAT_SELECTED_KEY, scope: 'all' })
  const panelScope = roomWorkbenchScopeKey(state.selectedId, state.room)
  const panel = useRoomWorkbenchPanel(panelScope)
  const openCollaboration = panel.openCollaboration
  const closePanelTab = panel.closeTab
  const panelScopeRef = useRef(panelScope)
  panelScopeRef.current = panelScope
  const [appsOpen, setAppsOpen] = useState(false)
  const [choiceReplies, setChoiceReplies] = useState<Record<string, ChoiceResult>>({})
  useRoomUserProfileSync()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const navigationTarget = useAgentChatNavigationStore((value) => value.target)
  const [busy, setBusy] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [health, setHealth] = useState<HealthDraft>()
  const [patrolDraft, setPatrolDraft] = useState<{ roomId: string; requestId: string; config: NonNullable<ReturnType<typeof patrolProposal>>['draft'] }>()
  const [jumpMessageId, setJumpMessageId] = useState<string | null>(null)
  const { messages } = state
  const room = state.room?.id === state.selectedId ? state.room : null
  const { selectedId } = state
  const taskCounts = useRoomActivityCounts((value) => room ? value.counts[room.id] : undefined)
  const infoBoard = useConversationInfoBoard(panel, panelScope, Boolean(room && room.conversationKind !== 'agent_agent'))
  const openInfoBoard = infoBoard.open
  const removal = useConversationRemoval()
  const selectedRoomRef = useRef(selectedId)
  selectedRoomRef.current = selectedId
  const topicState = useRoomTopics(selectedId)
  const drawerState = useRoomDrawerNavigation(selectedId)
  const drawer = useMemo(() => ({ ...drawerState, open: (target: Parameters<typeof drawerState.open>[0], replace = false) => {
    drawerState.open(target, replace)
    openCollaboration()
  } }), [drawerState, openCollaboration])
  const openDrawer = drawer.open
  const topFrameKey = drawer.frames.at(-1)?.key
  const currentFrame = useRef(topFrameKey); currentFrame.current = topFrameKey
  const currentPanel = useRef(panel.state); currentPanel.current = panel.state
  const currentContent = useRef(panel.contentTarget?.key); currentContent.current = panel.contentTarget?.key
  useEffect(() => {
    if (topFrameKey !== undefined) openCollaboration()
    else closePanelTab(ROOM_COLLABORATION_TAB)
  }, [topFrameKey, openCollaboration, closePanelTab])
  useEffect(() => {
    const open = () => openDrawer({ kind: 'profile' })
    window.addEventListener('kun-room-user-avatar', open)
    return () => window.removeEventListener('kun-room-user-avatar', open)
  }, [openDrawer])
  const presentation = useRoomPresentationPreferences()
  const [dismissedNotices, setDismissedNotices] = useState<Record<string, string>>({})
  useEffect(() => setDismissedNotices({}), [selectedId])
  const dismissNotice = (key: string, value: string): void =>
    setDismissedNotices((current) => ({ ...current, [key]: value }))

  useEffect(() => {
    setSearchOpen(false)
    setChoiceReplies({})
  }, [selectedId])

  const perform = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    state.setError('')
    try {
      await action()
      await state.refresh()
    } catch (cause) {
      state.setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const pin = async (message: RoomMessage): Promise<boolean> => {
    state.setError('')
    try {
      await roomsClient.pinMessage(message.roomId, message.id, `pin-${message.id}`)
      await state.refresh()
      return true
    } catch (cause) {
      state.setError(cause instanceof Error ? cause.message : String(cause))
      return false
    }
  }
  // Every conversation kind opens in Code; the stage remounts for a new room.
  const chooseRoom = (id: string, target?: { runId?: string; messageId?: string }): void => {
    if (!mounted.current || useChatStore.getState().route !== surface) return
    openAgentConversationRoom(id, target)
  }
  const openAgent = async (agentId: string) => {
    try { await openAgentConversation(agentId) }
    catch (cause) { if (mounted.current && useChatStore.getState().route === surface) state.setError(String(cause)) }
  }
  useEffect(() => {
    if (navigationTarget && room?.id === navigationTarget.roomId) {
      if (navigationTarget.runId) drawer.open({ kind: 'run', runId: navigationTarget.runId })
      if (navigationTarget.messageId) setJumpMessageId(navigationTarget.messageId)
      if (navigationTarget.info) openInfoBoard()
      useAgentChatNavigationStore.setState({ target: null })
    }
  }, [navigationTarget, room?.id, drawer, openInfoBoard])
  const direct = useDirectChat(room, state.refresh)
  const privateChat = room?.conversationKind === 'user_agent'
  const agentId = privateChat ? room?.members[0]?.participantAgentId : undefined
  const agentProfile = useAgentResource<{ agent: AgentIdentity }>(agentId ? agentPath(agentId) : null)
  const [modelUpdating, setModelUpdating] = useState(false)
  useEffect(() => setModelUpdating(false), [room?.id])
  const agentModels = useAgentResource<AgentModels>(agentId && room ? agentPath(agentId) + '/models?room_id=' + encodeURIComponent(room.id) : null)
  const setupPending = agentProfile.data?.agent.setup?.status === 'pending'
  const kun = isKunDirect(room)
  const isExternalAgent = Boolean(agentProfile.data?.agent.executor)
  const desktopKun = kun && !isRemoteWeb() && !isExternalAgent
  // Keep locally accepted answers out of the dock while the activity snapshot catches up.
  const choiceInputs = privateChat ? (direct.data?.userInputs ?? []).filter(input => !choiceReplies[input.id]) : []
  const answering = desktopKun && choiceInputs.length > 0
  const openRun = (runId: string): void => { drawer.open({ kind: 'run', runId }); panel.openCollaboration() }
  // A private conversation is one Agent session; its viewer shows every turn, not one run.
  const openSession = (): void => { drawer.open({ kind: 'session' }); panel.openCollaboration() }
  const topDrawerTarget = drawer.frames.at(-1)?.target
  const openRunId = topDrawerTarget?.kind === 'run' ? topDrawerTarget.runId : undefined
  const collaborationVisible = panel.state.expanded && panel.state.activeId === ROOM_COLLABORATION_TAB
  const activeOpenRunId = collaborationVisible ? openRunId : undefined
  const sessionOpen = (topDrawerTarget?.kind === 'session' || topDrawerTarget?.kind === 'run') && collaborationVisible
  const toggleRun = (runId: string): void => {
    if (activeOpenRunId === runId) drawer.close()
    else openRun(runId)
  }
  const collaborationTitle = topDrawerTarget && topDrawerTarget.kind !== 'section' ? t({
    agent: topDrawerTarget.kind === 'agent' && topDrawerTarget.agentId ? 'agentsProfileAndMemory' : 'agentsCreate',
    projects: room?.project ? 'projectOverview' : 'roomsHandoffsTitle', handoffs: 'agentsHandoffs', task: 'roomsTasks', reply: 'roomsReplyThreadTitle', run: 'roomsAgentSession',
    content: 'roomsReplyContentTitle', session: 'roomsAgentSession', files: 'directFiles', models: 'directModels', reminders: 'roomsReminders',
    settings: 'roomsSettings', directory: 'agentsDirectory', profile: 'roomsMyAvatar'
  }[topDrawerTarget.kind]) : undefined
  const activeRunId = privateChat ? direct.data?.active?.runId : undefined
  const liveActivityOpen = Boolean(
    activeRunId &&
    collaborationVisible &&
    (openRunId === activeRunId || topDrawerTarget?.kind === 'session')
  )
  const latestRunId = activeRunId ?? (privateChat ? direct.data?.requests[0]?.runId : undefined)
  const codeEntry = useAgentChatNavigationStore(value => value.codeEntry)
  const route = useChatStore(value => value.route)
  const projects = projectSurface(route, codeEntry, room, isExternalAgent)
  const inbox = useProjectInbox(projects ? room?.id : undefined, projects === 'kun')
  const [createGoal, setCreateGoal] = useState<string>()
  const [handoff, setHandoff] = useState<{ sourceId: string; drafts: ProjectDraft[] }>()
  const [discussion, setDiscussion] = useState<{ roomId: string; inputId: string; question: string; answer: string }>()
  const pendingChoiceId = !desktopKun && projects && !setupPending ? choiceInputs[0]?.id : undefined
  const discussing = useRef<AbortController | null>(null)
  useEffect(() => {
    setDiscussion(undefined)
    return () => discussing.current?.abort()
  }, [pendingChoiceId, room?.id, projects])
  useEffect(() => { setHandoff(undefined) }, [room?.id, projects])
  const restoreDraft = (body?: string) => {
    if (room && body?.trim()) window.dispatchEvent(new CustomEvent('kun-room-proposal-draft', { detail: { roomId: room.id, body } }))
  }
  const projectOpen = topDrawerTarget?.kind === 'projects' && collaborationVisible
  const openProjects = () => drawer.open({ kind: 'projects' }, true)
  useEffect(() => {
    if (!projects) {
      if (drawer.frames.some(frame => frame.target.kind === 'projects')) drawer.close()
      setCreateGoal(undefined)
    }
  }, [projects, drawer])
  const sessionRefreshKey = [direct.data?.active?.id, direct.data?.active?.status, direct.data?.requests[0]?.id,
    direct.data?.requests[0]?.status, direct.data?.requests[0]?.revision].join(':')
  const companion = useRoomCompanionState({
    roomId: room?.id,
    agentId,
    enabled: Boolean(privateChat && agentId && !isExternalAgent),
    appsEnabled: Boolean(privateChat),
    refreshKey: sessionRefreshKey
  })
  const [memoryInitialTab, setMemoryInitialTab] = useState<'overview' | 'pending' | 'soul'>('overview')
  useEffect(() => setMemoryInitialTab('overview'), [room?.id])
  const memoryOpen = panel.state.expanded && panel.state.activeId === AGENT_MEMORY_TAB
  const dailyOpen = panel.state.expanded && panel.state.activeId === KUN_DAILY_TAB
  // The Code entry can share this room. Never carry the personal queue into it.
  const hasDailyTab = panel.state.tabs.includes(KUN_DAILY_TAB)
  useEffect(() => {
    if (projects !== 'kun' && hasDailyTab) closePanelTab(KUN_DAILY_TAB)
  }, [projects, hasDailyTab, closePanelTab])
  const automationsOpen = panel.state.expanded && panel.state.activeId === ROOM_AUTOMATIONS_TAB
  const openMemoryPanel = (initialTab: 'overview' | 'pending' | 'soul' = 'overview'): void => {
    setMemoryInitialTab(initialTab)
    panel.openTab(AGENT_MEMORY_TAB)
  }
  const toggleMemoryPanel = (): void => {
    if (memoryOpen) panel.collapse()
    else openMemoryPanel('overview')
  }
  const openAutomationsPanel = (): void => panel.openTab(ROOM_AUTOMATIONS_TAB)
  const toggleAutomationsPanel = (): void => {
    if (automationsOpen) panel.collapse()
    else openAutomationsPanel()
  }
  const toggleSession = (): void => {
    if (sessionOpen) drawer.close()
    else openSession()
  }
  const toggleSessionRef = useRef(toggleSession)
  toggleSessionRef.current = toggleSession
  useEffect(() => {
    if (!privateChat) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key !== '.') return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      toggleSessionRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [privateChat])
  const openTask = (taskId: string): void => { drawer.open({ kind: 'task', taskId }); panel.openCollaboration() }
  const openMember = (memberId: string, rootRequestId?: string): void => { drawer.open({ kind: 'section', section: 'members', memberId, rootRequestId }); panel.openCollaboration() }
  const openContent = (reference: RoomContentReference, messageId?: string): void => {
    if (privateChat) { drawer.close(); panel.previewContent(reference, messageId) }
    else { drawer.open({ kind: 'content', reference, messageId }); panel.openCollaboration() }
  }
  const steeredSendIds = useMemo(() => new Set(
    (direct.data?.requests ?? [])
      .filter((entry) => entry.steer && ['pending', 'running', 'stopping'].includes(entry.status))
      .map((entry) => entry.clientRequestId)
      .filter((id): id is string => Boolean(id))
  ), [direct.data?.requests])
  const pendingSends = useRoomPendingSends(room?.id, messages, steeredSendIds)
  const replyAwaiting = useRoomReplyAwaiting(Boolean(direct.data?.active) || roomRespondingMemberIds(topicState.topics).length > 0, messages)
  const waitingForReply = pendingSends.pending.some((item) => item.state === 'sent' || item.state === 'steered') || replyAwaiting.awaiting
  const watchLanguage = useWatchLanguage(room, isExternalAgent)
  const send = async (message: SendRoomMessage, attachments?: RoomPendingAttachment[]): Promise<void> => {
    if (!room) return
    if (answering) throw new Error(t('directChoicePending'))
    const pending = choiceInputs[0]
    if (pendingChoiceId) {
      const question = message.body.trim()
      if (!question || question.length > 2000 || attachments?.length || message.attachmentIds.length ||
        message.references?.length || message.replyToMessageId || message.taskId || message.rootRequestId || choiceInputs.length > 1) {
        throw new Error(t('projectDiscussTextOnly'))
      }
      const request = new AbortController()
      discussing.current?.abort()
      discussing.current = request
      const answer = await askProjectChoice(room.id, { roomId: room.id }, pendingChoiceId, question, request.signal)
      if (!request.signal.aborted) setDiscussion({ roomId: room.id, inputId: pendingChoiceId, question, answer })
      return
    }
    if (privateChat && pending && message.body.trim()) {
      await submitRoomUserInput(pending.id, { answers: otherUserInputAnswers(pending, message.body) })
      setChoiceReplies((current) => ({ ...current, [pending.id]: { cancelled: false, summary: message.body.trim() } }))
      await Promise.all([state.refresh(), direct.refresh(), topicState.refresh()])
      return
    }
    const watch = watchLanguage.send(message, attachments)
    if (watch) return watch
    if (isPatrolRoom(room) && !attachments?.length && !message.attachmentIds?.length && !message.replyToMessageId) {
      const local = !isExternalAgent && healthProposal(message.body)
      if (local) {
        setHealth({ ...local, roomId: room.id, text: message.body, requestId: message.clientRequestId })
        return
      }
      const proposal = patrolProposal(message.body, Intl.DateTimeFormat().resolvedOptions().timeZone)
      if (proposal) {
        if (proposal.needsReview) setPatrolDraft({ roomId: room.id, requestId: message.clientRequestId, config: proposal.draft })
        else { await proposePatrol(room.id, message.clientRequestId, proposal.draft); await state.refresh() }
        return
      }
    }
    if (projects === 'kun' && !attachments?.length && !message.attachmentIds.length && !message.replyToMessageId &&
      !message.references?.length && !message.rootRequestId && !message.taskId && message.executionIntent === 'auto') {
      const goal = projectCreationGoal(message.body)
      if (goal && goal.length <= 4000) { setCreateGoal(goal); return }
      const drafts = projectHandoffDrafts(message.body, inbox.groups)
      if (drafts.length) { setHandoff({ sourceId: room.id, drafts }); return }
    }
    pendingSends.enqueue(message, attachments)
    try {
      await roomsClient.send(room.id, message)
      pendingSends.markSent(message.clientRequestId)
      replyAwaiting.markSent()
    } catch (cause) {
      pendingSends.markFailed(
        message.clientRequestId,
        cause instanceof Error ? cause.message : String(cause)
      )
      throw cause
    }
    await Promise.all([state.refresh(), topicState.refresh()])
  }
  const retryPendingSend = (clientRequestId: string): void => {
    if (answering) { state.setError(t('directChoicePending')); return }
    const message = pendingSends.retry(clientRequestId)
    if (message) void send(message).catch(() => undefined)
  }
  const respondingIds = useMemo(() => privateChat ? [] : roomRespondingMemberIds(topicState.topics),
    [privateChat, topicState.topics])
  const waitingIds = useMemo(() => privateChat ? [] : roomWaitingMemberIds(topicState.topics),
    [privateChat, topicState.topics])
  const predictionActivity = {
    ready: !state.loading && (privateChat ? Boolean(direct.data) : !topicState.loading && !topicState.error),
    responding: busy || waitingForReply || Boolean(privateChat && (direct.data?.active || direct.data?.pendingCount ||
      direct.data?.approvals.length || choiceInputs.length)),
    direct: privateChat ? direct.data ?? undefined : undefined,
    topics: privateChat ? undefined : topicState.topics
  }
  const directActivityKey = privateChat ? directActivityLabelKey(direct.data, waitingForReply) : null
  const activity = room ? (directActivityKey ? { label: t(directActivityKey) }
    : room.conversationKind === 'group' ? groupActivity(room, respondingIds, waitingIds, waitingForReply, t) : null) : null
  const showActivity = Boolean(activity && messages.at(-1)?.status !== 'streaming' &&
    !(privateChat && (choiceInputs.length || direct.data?.approvals.length)))
  const kunActivity = kun && activity && !choiceInputs.length && !direct.data?.approvals.length
    ? { label: activity.label, runId: activeRunId, startedAt: direct.data?.activity?.startedAt } : undefined
  const pending = kun ? pendingSends.pending.filter(item => !messages.some(message => message.clientRequestId === item.clientRequestId)) : pendingSends.pending
  const latestActiveRunMessage = privateChat && activeRunId && messages.at(-1)?.originRunId === activeRunId
    ? messages.at(-1) : undefined
  const skipSetup = async (): Promise<void> => {
    if (!agentId || !setupPending) return
    await roomsRequest('/v1/agents/' + encodeURIComponent(agentId) + '/setup', 'POST', {
      clientRequestId: roomRequestId(), action: 'skip'
    })
    await Promise.all([agentProfile.refresh(), direct.refresh(), state.refresh()])
  }
  const openExcalidraw = useRoomExcalidrawStore((state) => state.open)
  const openExcalidrawBoard = openExcalidraw && room && openExcalidraw.roomId === room.id
    ? roomExcalidrawBoard(openExcalidraw.roomId, openExcalidraw.boardId)
    : undefined

  return (
    <div
      data-rooms-workspace
      data-room-surface={surface}
      data-room-id={room?.id}
      data-private-chat={privateChat || undefined}
      data-kun-direct={kun || undefined}
      data-kun-process={kun && sessionOpen || undefined}
      data-chat-layout={presentation.layout}
      style={{ '--rooms-list-width': `${presentation.listWidth}px`, '--rooms-detail-width': `${presentation.detailWidth}px` } as CSSProperties}
      className="rooms-workspace ds-no-drag relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-ds-main"
    >
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {state.error && dismissedNotices.room !== state.error ? (
          <div
            role="alert"
            className="flex items-center gap-2 border-b border-ds-border p-3 text-sm text-red-500"
          >
            <span className="min-w-0 flex-1 break-words">{state.error}</span>
            <button
              className={roomButtonClass}
              onClick={() => {
                void state.refreshList()
                void state.refresh()
              }}
            >
              {t('roomsRefresh')}
            </button>
            <RoomNoticeDismiss onDismiss={() => dismissNotice('room', state.error)} />
          </div>
        ) : null}
        {state.loading ? (
          <div className="grid flex-1 place-content-center text-sm text-ds-muted">
            {t('roomsLoading')}
          </div>
        ) : room ? (
          <>
            {kun && !isExternalAgent && !room.archivedAt && !room.deletedAt ? watchLanguage.receipt : null}
            {!privateChat ? <><RoomPeerSummary
              topics={topicState.topics}
              loading={topicState.loading}
              onOpen={() => drawer.section('discussion')}
              onTasks={() => drawer.section('tasks')}
              taskCounts={taskCounts}
            />
            {showActivity ? <div className="agent-collaboration-strip"><button type="button" onClick={() => drawer.open({ kind: 'handoffs' })}>{t('agentsHandoffs')}</button>
            </div> : null}</> : null}
            {!messages.length && privateChat && !direct.data?.active && !choiceInputs.length && !pendingSends.pending.length && !waitingForReply ? (
              <RoomDirectEmptyWelcome
                room={room}
                setupPending={setupPending}
                isExternal={isExternalAgent}
                memoryCount={companion.memoryCount}
                onSkipSetup={() => void skipSetup()}
                onOpenMemory={!isExternalAgent && agentId ? () => openMemoryPanel('overview') : undefined}
                onOpenAutomations={openAutomationsPanel}
                onConnectProject={() => void direct.context('workspace')}
                onQuickPatrol={!isExternalAgent ? () => void direct.lookAround() : undefined}
              />
            ) : <RoomTimeline
              key={room.id + '-timeline'}
              kunActivity={kunActivity}
              pendingId={kun && !activeRunId ? pending.at(-1)?.clientRequestId : undefined}
              searchOpen={searchOpen}
              onSearchClose={() => setSearchOpen(false)}
              onMember={openMember}
              onRun={toggleRun}
              openRunId={activeOpenRunId}
              onHandoff={(selectedId) => drawer.open({ kind: 'handoffs', selectedId })}
              onReplyThread={(message) => drawer.open({ kind: 'reply', messageId: message.displayThreadRootId ?? message.id })}
              onOpenContent={openContent}
              onOpenMemory={!isExternalAgent && agentId ? () => openMemoryPanel('overview') : undefined}
              room={room}
              messages={messages}
              tasks={state.tasks}
              cursor={state.messageCursor}
              moreBusy={state.moreBusy}
              loadEarlier={state.loadEarlier}
              onPin={pin}
              onTask={openTask}
              jumpMessageId={jumpMessageId}
              onJumped={() => setJumpMessageId(null)}
              hideEmpty={Boolean(choiceInputs.length || pendingSends.pending.length || showActivity || direct.data?.approvals.length)}
              afterMessages={<>
                <RemoteWardrobeDropCard roomId={room.id} />
                {!desktopKun && choiceInputs.filter((input) => !messages.some((message) => message.clientRequestId === input.id)).map((input) =>
                  <RoomChoiceCard confirmSelection={Boolean(projects)} key={input.id} input={input} setupPending={setupPending} onUpdated={async () => { await direct.refresh(); await state.refresh() }} onSkipSetup={skipSetup} />)}
                {setupPending && !choiceInputs.length ? <button type="button" className="direct-choice-skip" onClick={() => void skipSetup()}>{t('directSkipSetup')}</button> : null}
                {pending.map((item) =>
                  <RoomPendingSendRow key={item.clientRequestId} item={item} onRetry={retryPendingSend} onDismiss={pendingSends.dismiss} />)}
                {kunActivity && !messages.some(message => activeRunId && message.originRunId === activeRunId && message.authorKind === 'member' && message.presentationKind !== 'choice') ?
                  <div className="kun-awaiting"><strong>{room.members[0]?.displayName ?? room.name}</strong>
                    <KunTurnStatus roomId={room.id} runId={activeRunId} activity={kunActivity} openRunId={activeOpenRunId} onRun={toggleRun} />
                  </div> : null}
                {!kun && showActivity && activity ? <RoomAgentActivity room={room} memberId={activity.memberId} label={activity.label}
                  startedAt={privateChat ? direct.data?.activity?.startedAt : undefined}
                  runId={activeRunId}
                  attached={Boolean(latestActiveRunMessage)}
                  latestRunMessageAt={latestActiveRunMessage?.createdAt}
                  onSession={activeRunId ? () => (liveActivityOpen ? drawer.close() : openRun(activeRunId)) : undefined}
                  sessionOpen={liveActivityOpen} /> : null}
              </>}
              renderChoice={(message) => {
                const input = choiceInputs.find(item => item.id === message.clientRequestId)
                const result = choiceReplies[message.clientRequestId ?? '']
                if (desktopKun) return input ? null : <RoomChoiceReceipt prompt={message.body} result={result} />
                return <RoomChoiceCard confirmSelection={Boolean(projects)} input={input} title={message.body}
                  resolvedAnswer={result?.summary} setupPending={setupPending}
                  onUpdated={async () => { await direct.refresh(); await state.refresh() }} onSkipSetup={skipSetup} />
              }}
            />}
            {privateChat ? <RoomAgentBrowserStatus roomId={room.id} activity={direct.data} error={direct.error}
              selectedRunId={openRunId} onReveal={() => panel.openTab(BUILTIN_RIGHT_PANEL_IDS.browser)}
              onOpen={() => { drawer.close(); panel.openTab(BUILTIN_RIGHT_PANEL_IDS.browser) }} /> : null}
            {privateChat ? <RoomDirectProgress room={room} state={direct} onRun={toggleRun} openRunId={activeOpenRunId} onModels={() => drawer.open({ kind: 'models' })} activityInTimeline gatesInTimeline /> : null}
            {privateChat && room && agentId && !isExternalAgent ? (
              <RoomInlineMemoryBar
                agentId={agentId}
                roomId={room.id}
                workspaceLabel={(direct.data?.workspace.path ?? room.privateWorkspace)?.replaceAll('\\', '/').split('/').filter(Boolean).at(-1)}
                candidates={companion.candidates}
                onUpdated={companion.refreshMemory}
                onOpenReview={() => openMemoryPanel('pending')}
                onOpenMemory={() => openMemoryPanel('overview')}
              />
            ) : null}
            {room.conversationKind !== 'agent_agent' ? (
              <RoomApprovalDock
                room={room}
                privateChat={privateChat}
                directApprovals={direct.data?.approvals ?? []}
                tasks={state.tasks}
                onUpdated={async () => { await Promise.all([direct.refresh(), state.refresh()]) }}
              />
            ) : null}
            {room.conversationKind === 'agent_agent' ? <p className="agent-conversation-note">{t('agentsPairReadOnly')}</p> : <>
              {health?.roomId === room.id && !isExternalAgent && isPatrolRoom(room) &&
                <RoomHealthDraft key={`${health.requestId}:${room.privateWorkspace ?? ''}`} draft={health}
                  workspace={room.privateWorkspace} connect={() => void direct.context('workspace')} close={() => setHealth(undefined)} />}
              {patrolDraft?.roomId === room.id ? <PatrolDraft key={patrolDraft.requestId} initial={patrolDraft.config}
                onCancel={() => setPatrolDraft(undefined)} onPropose={async config => {
                  await proposePatrol(room.id, patrolDraft.requestId, config)
                  setPatrolDraft(undefined)
                  await state.refresh()
                }} /> : null}
              {projects ? <RoomProjectTray room={room} inbox={inbox} expanded={projectOpen}
                onOpen={projectOpen ? drawer.close : openProjects} />
                : privateChat ? <RoomHandoffTray roomId={room.id} onJumpMessage={setJumpMessageId} /> : null}
              {pendingChoiceId && <div className="room-project-explanation is-inline" role="status">
                {discussion?.inputId === pendingChoiceId && discussion.roomId === room.id && <>
                  <strong>{discussion.question}</strong><p>{discussion.answer}</p>
                </>}
                <small>{t(choiceInputs.length > 1 ? 'projectDiscussTextOnly' : 'projectDiscussHint')}</small>
              </div>}
              {answering && <RoomChoiceDock key={room.id} inputs={choiceInputs}
                discussionRoomId={projects && !setupPending ? room.id : undefined}
                onStop={direct.data?.active ? () => direct.act('stop') : undefined}
                stopping={direct.data?.active?.status === 'stopping'}
                onSkipSetup={setupPending ? skipSetup : undefined}
                onAnswered={async (id, result) => {
                  if (!mounted.current || selectedRoomRef.current !== room.id) return
                  setChoiceReplies(current => ({ ...current, [id]: result }))
                  await Promise.all([direct.refresh(), state.refresh(), topicState.refresh()])
                }} />}
              <RoomComposer projectAssistant={projects === 'kun'} suspended={answering}
                compactControls
                onVoiceSetup={() => useChatStore.getState().openSettings('speechToText')}
                modelUpdating={modelUpdating}
                modelControl={privateChat ? <RoomDirectModelPicker key={room.id} room={room} agentRevision={agentModels.data?.agent.revision} onBusyChange={setModelUpdating}
                  onModels={() => drawer.open({ kind: 'models' })}
                  onSaved={async () => { agentModels.refresh(); await state.refresh() }} /> : undefined}
              key={room.id + '-composer'}
              room={room}
              tasks={state.tasks}
              predictionSource={{ ...predictionActivity, messages }}
              topicChoices={topicState.topics.map((topic) => ({
                rootRequestId: topic.rootRequestId,
                title: topic.title
              }))}
              onSend={send} responding={Boolean(direct.data?.active)} onStop={() => void direct.act('stop')}
              onConnectProject={privateChat ? () => void direct.context('workspace') : undefined}
            />
          </>}
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center text-ds-muted">
            <MessagesSquare size={36} />
            <p>{t('roomsEmpty')}</p>
            <button type="button" className={roomButtonClass} onClick={() => drawer.open({ kind: 'directory' })}>{t('directManageAllAgents')}</button>
            <button
              className={roomButtonClass}
              onClick={() => openAgentChatDialog('picker')}
            >
              {t('roomsSidebarNew')}
            </button>
          </div>
        )}
      {/* Keep the room header after the scrollable timeline in DOM order (visually
          pinned first via .rooms-header { order: -1 }) so scrolled no-drag regions
          cannot mask window dragging in Electron 44/45 (electron/electron#55476). */}
      {privateChat && room ? <RoomDirectHeader room={room}
        watchEntry={desktopKun && !room.archivedAt && !room.deletedAt ? <SessionWatchEntry key={room.id} roomId={room.id} /> : null}
        models={agentModels.data} onSidebar={onToggleLeftSidebar} onSearch={() => setSearchOpen(!searchOpen)}
        onProfile={() => isExternalAgent ? drawer.open({ kind: 'agent', agentId }) : openMemoryPanel('soul')} onModels={() => drawer.open({ kind: 'models' })}
        onFiles={() => { drawer.close(); panel.openTab(BUILTIN_RIGHT_PANEL_IDS.files) }} onReminders={openAutomationsPanel}
        onReset={() => void direct.context('reset')} onConnect={() => void direct.context('workspace')}
        onApps={() => setAppsOpen(true)}
        onTasks={projects ? openProjects : () => drawer.section('tasks')} onLookAround={() => void direct.lookAround()} onSession={toggleSession} sessionOpen={sessionOpen} sessionDisabled={false}
        onMemory={!isExternalAgent && agentId ? toggleMemoryPanel : undefined} memoryOpen={memoryOpen} pendingMemoryCount={companion.candidates.length}
        onAutomations={toggleAutomationsPanel} automationsOpen={automationsOpen} appsStatus={companion.appsStatus}
        embedded onToggleLeftSidebar={onToggleLeftSidebar}
        onInfo={infoBoard.toggle} onRemove={(kind) => removal.request(removalTargetFromRoom(room), kind)} /> : <RoomHeader room={room} busy={busy} searchOpen={searchOpen}
        onSidebar={onToggleLeftSidebar}
        onSearch={() => setSearchOpen((value) => !value)}
        onApps={() => setAppsOpen(true)}
        onDetails={() => drawer.section('discussion')}
        onHandoffs={() => drawer.open({ kind: 'handoffs' })}
        onMembers={() => drawer.section('members')}
        onSettings={() => drawer.open({ kind: 'settings' })}
        onInfo={room?.conversationKind === 'group' ? infoBoard.open : undefined}
        onRemove={room?.conversationKind === 'group' ? () => removal.request(removalTargetFromRoom(room), 'group') : undefined}
        onUpdate={(patch) => { if (room) void perform(async () => {
          const result = await roomsClient.update(room, patch)
          state.saved(result.room)
        }) }}
      />}
      {privateChat && room ? <RoomExcalidrawConsumer roomId={room.id} runId={direct.data?.active?.runId} /> : null}
      {openExcalidrawBoard && privateChat ? <RoomExcalidrawPanel boardId={openExcalidrawBoard.boardId}
        workspaceRoot={openExcalidrawBoard.workspaceRoot} title={openExcalidrawBoard.title}
        onClose={() => useRoomExcalidrawStore.getState().closeBoard()} /> : null}
      </section>
      <RoomWorkbenchRightPanel room={room} directWorkspace={direct.data?.workspace.path}
        directActivity={direct.data} directError={direct.error} selectedRunId={openRunId}
        onRefreshDirect={direct.refresh} onCurrentBrowser={drawer.close} onOpenContent={openContent}
        contentPreviewTitle={panel.contentTarget?.reference.titleSnapshot}
        collaborationTitle={collaborationTitle}
        memory={privateChat && room && agentId && !isExternalAgent ? (
          <AgentMemoryPanel
            key={agentId}
            agentId={agentId}
            roomId={room.id}
            agent={agentProfile.data?.agent ?? null}
            initialTab={memoryInitialTab}
            pendingCount={companion.candidates.length}
            active={memoryOpen}
            onSource={(sourceRoomId, messageId) => {
              if (sourceRoomId === room.id && messageId) {
                setJumpMessageId(messageId)
                panel.collapse()
              } else {
                chooseRoom(sourceRoomId, { messageId })
              }
            }}
            onAgentUpdated={() => { agentProfile.refresh(); companion.refreshMemory() }}
            onMemoriesChanged={companion.refreshMemory}
          />
        ) : undefined}
        memoryTitle={t('rightPanelAgentMemory')}
        memoryBadgeCount={companion.candidates.length}
        daily={projects === 'kun' && room ? <KunDailyPanel key={`${room.id}:${room.privateEpoch}:${room.privateContextGeneration}`}
          roomId={room.id} active={dailyOpen} onSettings={openAutomationsPanel} onCollapse={panel.collapse} /> : undefined}
        automations={privateChat && room ? (
          <RoomAutomationsPanel
            key={room.id}
            room={room}
            active={automationsOpen}
            dailySettings={projects === 'kun' && automationsOpen ? <KunDailySettings
              key={`${room.id}:${room.privateEpoch}:${room.privateContextGeneration}`} roomId={room.id} /> : undefined}
            isExternal={isExternalAgent}
            onConnectProject={() => void direct.context('workspace')} onPatrol={(focus) => direct.lookAround(focus)}
          />
        ) : undefined}
        automationsTitle={t('rightPanelRoomAutomations')}
        infoTitle={t(privateChat ? 'conversationInfoAgentTitle' : 'conversationInfoGroupTitle')}
        info={!room || room.conversationKind === 'agent_agent' ? undefined : privateChat
          ? <AgentInfoBoard room={room} active={infoBoard.active} agent={agentProfile.data?.agent ?? null} models={agentModels.data ?? null}
            activity={direct.data ?? null} onEditProfile={() => drawer.open({ kind: 'agent', agentId, tab: 'profile' })}
            onModels={() => drawer.open({ kind: 'models' })} onNewContext={() => void direct.context('reset')}
            onLookAround={() => void direct.lookAround()}
            onWorkspace={() => void direct.context('workspace')}
            onOpenMemory={!isExternalAgent && agentId ? () => openMemoryPanel('overview') : undefined}
            onOpenAutomations={openAutomationsPanel}
            onRemove={(kind) => removal.request(removalTargetFromRoom(room), kind)} />
          : <GroupInfoBoard room={room} responding={respondingIds} waiting={waitingIds}
            onSettings={() => drawer.open({ kind: 'settings' })} onMembers={() => drawer.section('members')}
            onMemberDetails={(memberId) => openMember(memberId)} onMessageAgent={(id) => void openAgent(id).catch(() => undefined)}
            onRemove={() => removal.request(removalTargetFromRoom(room), 'group')} />}
        contentPreview={room && panel.contentTarget ? (() => {
          const content = panel.contentTarget
          const isCurrent = () => mounted.current && selectedRoomRef.current === room.id && panelScopeRef.current === panelScope &&
            currentContent.current === content.key && currentPanel.current.expanded && currentPanel.current.activeId === BUILTIN_RIGHT_PANEL_IDS.file &&
            useChatStore.getState().route === surface
          return <RoomContentPreview key={content.key} room={room} reference={content.reference} messageId={content.messageId}
            variant="workbench" onFiles={() => { if (isCurrent()) panel.openTab(BUILTIN_RIGHT_PANEL_IDS.files) }}
            onOpenCode={onOpenThread} onOpenTarget={(value) => {
              if (!isCurrent()) return
              return onOpenContentTarget ? onOpenContentTarget(value) : openRoomContentTarget(value, onOpenThread, room.id, isCurrent)
            }} onOpenSource={(source) => {
              if (!isCurrent() || room.conversationKind !== 'user_agent' || source.roomId !== room.id ||
                source.participantAgentId !== room.members[0]?.participantAgentId) return
              if (source.messageId) { setJumpMessageId(source.messageId); drawer.close(); panel.collapse() }
              else openRun(source.runId)
            }} />
        })() : undefined}
        runId={openRunId ?? latestRunId} messages={messages} panel={panel}
        onCollaborationOpen={() => privateChat ? openSession() : drawer.section('members')}
        onCollaborationClose={drawer.close}
        onAddReference={(reference) => window.dispatchEvent(new CustomEvent('kun-room-file-reference', {
          detail: { roomId: selectedId, reference, workspace: direct.data?.workspace }
        }))}
        collaboration={drawer.frames.length ? <RoomDrawerNavigation embedded
          active={panel.state.expanded && panel.state.activeId === ROOM_COLLABORATION_TAB}
          key={(room?.id ?? 'agents') + '-details'} frames={drawer.frames}
        onBack={drawer.back} onClose={drawer.close} onSection={drawer.section}
        render={(target, key, active) => {
          if (target.kind === 'agent') return <AgentDetails key={key} agentId={target.agentId} initialTab={target.tab} active={active}
            onSaved={(agent) => {
              void agentProfile.refresh()
              if (!target.agentId) { void openAgent(agent.id).catch(() => undefined) }
              else { drawer.replaceTop({ kind: 'agent', agentId: agent.id }); void Promise.all([state.refresh(), direct.refresh()]) }
            }}
            onOpen={(id) => void openAgent(id).catch(() => undefined)} onConversation={chooseRoom}
            onRun={(roomId, runId) => chooseRoom(roomId, { runId })}
            onSource={(roomId, messageId) => chooseRoom(roomId, { messageId })} />
          if (target.kind === 'directory') return <AgentDirectory key={key} onOpen={(id) => void openAgent(id).catch(() => undefined)}
            onDetails={(agentId) => drawer.open({ kind: 'agent', agentId })} onCreate={() => drawer.open({ kind: 'agent' })} />
          if (target.kind === 'profile') return <RoomUserAvatarEditor key={key} variant="panel" onClose={drawer.back} />
          if (!room) return null
          if (target.kind === 'projects') return projects ? <RoomProjectPanel key={key} room={room} inbox={inbox} agent={agentProfile.data?.agent}
            onDelegate={draft => setHandoff({ sourceId: room.id, drafts: [draft] })}
            onUpdated={async () => { await Promise.all([state.refresh(), direct.refresh()]) }}
            onProfile={() => drawer.open({ kind: 'agent', agentId, tab: 'profile' })} onCreate={() => setCreateGoal('')}
            onWorkspace={() => void direct.context('workspace')} onJump={(id, messageId) => {
              if (id === room.id && messageId) setJumpMessageId(messageId)
              else chooseRoom(id, messageId ? { messageId } : undefined)
            }} /> : null
          if (target.kind === 'handoffs') return <AgentHandoffPanel key={key} room={room} messages={messages} topics={topicState.topics}
            active={active} selectedId={target.selectedId} onOpenPair={(id) => { chooseRoom(id) }}
            onSource={chooseRoom} onRun={(roomId, runId) => chooseRoom(roomId, { runId })} />
          if (target.kind === 'session') return <RoomAgentSession key={key} roomId={room.id} active={active}
            refreshKey={sessionRefreshKey} onOpenRun={openRun} />
          if (target.kind === 'run') return <RoomRunInspector key={key} roomId={room.id} runId={target.runId} active={active} onOpenRun={openRun} />
          if (target.kind === 'task') return <RoomDrawerTask key={key} roomId={room.id} taskId={target.taskId} tasks={state.tasks}
            onClose={drawer.back} onRun={openRun} onOpenThread={onOpenThread} onUpdated={() => void state.refresh()} />
          if (target.kind === 'reply') return <RoomReplyThread key={key} room={room} messageId={target.messageId} tasks={state.tasks} active={active}
            predictionActivity={predictionActivity}
            onSend={send} onPin={pin} onTask={openTask} onRun={openRun} onMember={openMember} onOpenContent={openContent} />
          if (target.kind === 'content') {
            const isCurrent = () => mounted.current && selectedRoomRef.current === room.id && panelScopeRef.current === panelScope &&
              currentFrame.current === key && currentPanel.current.expanded && currentPanel.current.activeId === ROOM_COLLABORATION_TAB &&
              useChatStore.getState().route === surface
            return <RoomContentPreview key={key} room={room} reference={target.reference} messageId={target.messageId}
              onOpenCode={onOpenThread} onOpenTarget={(value) => {
                if (!isCurrent()) return
                return onOpenContentTarget ? onOpenContentTarget(value) : openRoomContentTarget(value, onOpenThread, room.id, isCurrent)
              }} onOpenSource={(source) => {
                if (!isCurrent() || room.conversationKind !== 'user_agent' || source.roomId !== room.id ||
                  source.participantAgentId !== room.members[0]?.participantAgentId) return
                if (source.messageId) { setJumpMessageId(source.messageId); drawer.close(); panel.collapse() }
                else openRun(source.runId)
              }} />
          }
          if (target.kind === 'files') return <RoomDirectFiles key={key} room={room} onOpen={(reference) => openContent(reference)} />
          if (target.kind === 'reminders') return room ? (
            room.conversationKind === 'user_agent'
              ? <RoomAutomationsPanel key={key} room={room} active={active} isExternal={Boolean(agentProfile.data?.agent.executor)}
                  onConnectProject={() => void direct.context('workspace')} onPatrol={(focus) => direct.lookAround(focus)} />
              : <RoomReminderList key={key} room={room} active={active} />
          ) : null
          if (target.kind === 'models') return agentId ? <AgentModelSettings key={key} agentId={agentId} room={room} variant="panel"
            onClose={drawer.back} onSaved={() => { agentModels.refresh(); void state.refresh() }} /> : null
          if (target.kind === 'settings') return <RoomSettings key={room.id} room={room} variant="panel"
            onClose={drawer.back} onSaved={(value) => { state.saved(value); drawer.back() }} />
          if (target.section === 'discussion') return <RoomPeerActivity room={room} {...topicState} onUpdated={topicState.refresh}
            onMember={openMember} onOpenRun={openRun} onContinue={(rootRequestId) => { continueRoomTopic(room.id, rootRequestId); drawer.close() }} />
          if (target.section === 'overview') return <><RoomRunSummary roomId={room.id} topics={topicState.topics} />
            <RoomOverview room={room} rules={state.rules} onUpdated={state.refresh}
              onTask={openTask} onMessage={(id) => { setJumpMessageId(id); drawer.close() }} /></>
          if (target.section === 'members') return <RoomMemberDetails room={room} selectedMemberId={target.memberId ?? null}
            rootRequestId={target.rootRequestId} topics={topicState.topics.map((topic) => ({ rootRequestId: topic.rootRequestId, title: topic.title }))}
            onOpenAgent={(id) => void openAgent(id).catch(() => undefined)} onAgentDetails={(agentId) => drawer.open({ kind: 'agent', agentId })}
            onSelectMember={(memberId) => drawer.open({ kind: 'section', section: 'members', memberId })} onRun={openRun}
            onUpdated={() => void state.refresh()} />
          return <RoomTaskStrip key={key} stacked room={room} tasks={state.tasks} selectedId={null} onTask={openTask}
            cursor={state.taskCursor} moreBusy={state.moreBusy} loadMore={state.loadMoreTasks} />
        }} /> : null} />
      {appsOpen ? <RoomAppsPanel showX={privateChat && agentId === KUN_DEFAULT_AGENT_ID && !isExternalAgent}
        onClose={() => { setAppsOpen(false); companion.refreshApps() }} onOpenPlugins={() => { setAppsOpen(false); onOpenPlugins() }} /> : null}
      {projects === 'kun' && handoff && handoff.sourceId === room?.id && <RoomProjectHandoff
        sourceId={room.id} drafts={handoff.drafts} groups={inbox.groups} onUpdated={inbox.refresh}
        onClose={remaining => { setHandoff(undefined); restoreDraft(remaining) }}
        onOpen={(id, messageId) => { setHandoff(undefined); chooseRoom(id, { messageId }) }} />}
      {projects === 'kun' && createGoal !== undefined && <RoomProjectCreate initialGoal={createGoal}
        onClose={() => { setCreateGoal(undefined); restoreDraft(createGoal) }} onCreated={id => {
          if (!mounted.current || useAgentChatNavigationStore.getState().codeEntry || selectedRoomRef.current !== room?.id) return
          setCreateGoal(undefined); chooseRoom(id)
        }} />}
      {removal.dialog}
    </div>
  )
}
