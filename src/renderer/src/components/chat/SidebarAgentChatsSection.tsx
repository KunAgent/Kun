import { confirmDialog } from '../../lib/confirm-dialog'
import { useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  MoreHorizontal,
  X
} from 'lucide-react'
import { KubaiMessagePlus as MessageCirclePlus, KubaiSearch as Search } from '../icons/kubai-main-icons'
import { KUN_DEFAULT_AGENT_ID, type RoomSidebarEntry } from '@shared/rooms-api'
import { useChatStore } from '../../store/chat-store'
import { isConversationWorkspacePath } from '../../lib/workspace-path'
import { RoomPopover } from '../rooms/RoomPopover'
import { toggleRoomSidebarEntryArchived } from '../rooms/room-sidebar-actions'
import {
  conversationRemovalError,
  removalTargetFromEntry,
  removeConversation,
  restoreConversation,
  type ConversationRemoval,
  type ConversationRemovalTarget
} from '../rooms/agent-chat-removal'
import { ConversationRemovalDialog } from '../rooms/ConversationRemovalDialog'
import { useRoomSidebar } from '../rooms/useRoomSidebar'
import { roomRequestId, roomsRequest } from '../rooms/rooms-client'
import {
  leaveAgentConversation,
  openAgentConversation,
  openAgentConversationRoom,
  useAgentChatNavigationStore
} from '../rooms/agent-chat-navigation'
import { openAgentChatDialog } from '../rooms/agent-chat-picker'
import { loadCodingAgentCatalog } from '../rooms/coding-agent-client'
import { publishLatestPrivateConversation, publishRoomActivityCounts } from '../rooms/room-activity-counts'
import { ListExitRow } from '../sidebar/ListExitRow'
import { SidebarIconButton, SidebarSearchField } from '../sidebar/SidebarPrimitives'
import { useListExitMotion } from '../sidebar/use-list-exit-motion'
import { SidebarAgentChatRow } from './SidebarAgentChatRow'
import { SidebarAgentChatMenu, type SidebarAgentChatAction } from './SidebarAgentChatMenu'
import { SidebarConversationsSection } from './SidebarConversationsSection'
import { SidebarNewConversationMenu } from './SidebarNewConversationMenu'
import { SidebarAssistantRow } from '../assistants/SidebarAssistantRow'
import { assistantMailbox, startAssistantMailbox, useAssistantMailboxStore } from '../assistants/assistant-mailbox-store'
import { closeAssistantConversation, openAddAssistantDialog, openAssistantConversation, useAssistantNavigationStore } from '../assistants/assistant-navigation'
import { assistantSidebarItems, filterAssistantItems, mergeConversationItems, type AssistantSidebarItem } from '../assistants/assistant-sidebar'
import { useAssistantAttention } from '../assistants/useAssistantAttention'
import {
  AGENT_CHATS_COLLAPSED_COUNT,
  CONVERSATION_FILTERS,
  conversationHasUnread,
  conversationSidebarQuery,
  isListedConversation,
  visibleAgentChatEntries,
  type ConversationFilter,
  type ConversationListState
} from './sidebar-agent-chats'
import { ScrollRail } from '../ScrollRail'
import './sidebar-agent-chats.css'

type Props = ComponentProps<typeof SidebarConversationsSection> & {
  /** 对话 mode: the list owns the whole sidebar, shows every conversation and keeps search open. */
  fill?: boolean
}

const FILTER_LABEL_KEYS: Record<ConversationFilter, string> = {
  all: 'conversationFilterAll',
  unread: 'conversationFilterUnread',
  attention: 'conversationFilterAttention',
  group: 'conversationFilterGroups',
  assistants: 'conversationFilterAssistants'
}

/**
 * Code's conversation list: Agent private chats and group conversations in one
 * IM-style section above the projects. Opening an entry keeps the Code shell.
 */
export function SidebarAgentChatsSection({ fill = false, ...props }: Props): ReactElement {
  const { t } = props
  const { t: tc } = useTranslation('common')
  const route = useChatStore((state) => state.route)
  const codeEntry = useAgentChatNavigationStore(state => state.codeEntry)
  const [projectsCollapsed, setProjectsCollapsed] = useState(false)
  const runtimeOffline = useChatStore((state) => state.runtimeConnection === 'offline')
  const roomId = useAgentChatNavigationStore((state) => state.roomId)
  const error = useAgentChatNavigationStore((state) => state.error)
  const pending = useAgentChatNavigationStore((state) => state.pending)
  const assistantSelection = useAssistantNavigationStore((state) => state.selection)
  const readAt = useAssistantNavigationStore((state) => state.readAt)
  const assistantStatus = useAssistantMailboxStore((state) => state.status)
  const assistantsOn = assistantStatus?.availability === 'available'
  useEffect(() => { startAssistantMailbox() }, [])
  useAssistantAttention(assistantStatus)
  const selectedRoomId = route === 'agent-chat' && !assistantSelection ? roomId : null
  const [collapsedState, setCollapsed] = useState(false)
  const collapsed = fill ? false : collapsedState
  const [expanded, setExpanded] = useState(false)
  const [searchOpen, setSearchOpen] = useState(fill)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<ConversationFilter>('all')
  const [listState, setListState] = useState<ConversationListState>('active')
  const listScope = useRef('')
  listScope.current = JSON.stringify([listState, filter, search])
  const [busyEntries, setBusyEntries] = useState<Set<string>>(() => new Set())
  const [hiddenEntries, setHiddenEntries] = useState<Set<string>>(() => new Set())
  const itemExits = useListExitMotion<ReturnType<typeof mergeConversationItems>[number]>(
    (item) => (item.type === 'room' ? item.entry.id : item.key)
  )
  const clearItemExits = itemExits.clear
  const [actionError, setActionError] = useState('')
  const [removal, setRemoval] = useState<{ entry: RoomSidebarEntry; target: ConversationRemovalTarget; kind: ConversationRemoval } | null>(null)
  const [initializationError, setInitializationError] = useState('')
  const [initializationVersion, setInitializationVersion] = useState(0)
  const page = useRoomSidebar(conversationSidebarQuery(listState, filter, search), roomId ?? '', props.runtimeReady)
  const refresh = useRef(page.refresh)
  refresh.current = page.refresh
  useEffect(() => { publishRoomActivityCounts(page.entries) }, [page.entries])
  const unfilteredList = listState === 'active' && filter === 'all' && !search.trim()
  useEffect(() => { if (unfilteredList) publishLatestPrivateConversation(page.entries) }, [page.entries, unfilteredList])
  // Warm the coding-Agent list once after startup so the new-chat dialog opens filled.
  useEffect(() => {
    if (!props.runtimeReady) return
    const timer = setTimeout(() => { void loadCodingAgentCatalog().catch(() => undefined) }, 8_000)
    return () => clearTimeout(timer)
  }, [props.runtimeReady])
  useEffect(() => {
    if (!props.runtimeReady) { setInitializationError(''); return }
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const request = { action: 'initialize', clientRequestId: roomRequestId() }
    setInitializationError('')
    // Seed the default identity without selecting a chat or consuming onboarding.
    // A healthy HTTP listener can precede the initial configuration apply.
    // Retry the same idempotent operation once before presenting a failure.
    const initialize = (canRetry: boolean): void => {
      // Existing conversations can be read while the Rooms coordinator is
      // recovering its write lease. Do not turn a redundant bootstrap write
      // into an unavailable warning on every application launch.
      void roomsRequest<{ initialized: boolean }>('/v1/agents/chat-entry', 'GET')
        .then(async (entry) => {
          if (active && !entry.initialized) await roomsRequest('/v1/agents/chat-entry', 'POST', request)
        })
        .then(() => { if (active) refresh.current() }).catch((cause) => {
          if (!active) return
          if (canRetry) retry = setTimeout(() => initialize(false), 1000)
          else setInitializationError(cause instanceof Error ? cause.message : String(cause))
        })
    }
    initialize(true)
    return () => { active = false; clearTimeout(retry) }
  }, [props.runtimeReady, initializationVersion])
  useEffect(() => { setHiddenEntries(new Set()); setActionError(''); clearItemExits() }, [clearItemExits, listState, filter, search])
  useEffect(() => {
    if (!hiddenEntries.size) return
    const listed = new Set(page.entries.map((entry) => entry.id))
    if ([...hiddenEntries].every((id) => listed.has(id))) return
    setHiddenEntries(new Set([...hiddenEntries].filter((id) => listed.has(id))))
  }, [hiddenEntries, page.entries])
  const browsingAll = fill || expanded || listState !== 'active' || filter !== 'all'
  const listed = page.entries.filter((entry) => !hiddenEntries.has(entry.id) &&
    (listState === 'deleted' ? entry.deleted : !entry.deleted && entry.archived === (listState === 'archived')))
  const assistantItems = listState === 'active' ? filterAssistantItems(assistantSidebarItems(assistantStatus, readAt), filter, search) : []
  const roomEntries = filter === 'assistants' ? [] : visibleAgentChatEntries(listed, true, search, selectedRoomId, listState === 'deleted')
  const items = mergeConversationItems(roomEntries, assistantItems, {
    collapsed: !browsingAll && !search.trim(), limit: AGENT_CHATS_COLLAPSED_COUNT,
    selectedKey: route !== 'agent-chat' ? null : assistantSelection ? `${assistantSelection.kind}:${assistantSelection.id}` : selectedRoomId ? `room:${selectedRoomId}` : null
  })
  const renderedItems = itemExits.merge(listScope.current, items)
  const conversationCount = listed.filter(isListedConversation).length + assistantItems.length
  const unreadCount = listState === 'active' ? listed.filter((entry) => isListedConversation(entry) && conversationHasUnread(entry)).length
    + assistantItems.filter((item) => item.unread).length : 0
  const removeAssistant = async (itemKey: string, item: AssistantSidebarItem): Promise<void> => {
    const runRemove = item.selection.kind === 'enrollment'
      ? () => assistantMailbox.cancelEnrollment(item.selection.id)
      : await confirmDialog(tc('assistantMailboxRemoveConfirm', { name: item.name }), undefined, tc('assistantRemove'))
        ? () => assistantMailbox.revoke(item.selection.id)
        : null
    if (!runRemove) return
    itemExits.hold(itemKey)
    void runRemove().then(
      (status) => {
        if (status) itemExits.commit(itemKey)
        else itemExits.cancel(itemKey)
      },
      () => { itemExits.cancel(itemKey) }
    )
    if (assistantSelection?.id === item.selection.id) closeAssistantConversation()
  }
  const hasHistory = props.threads.some((thread) =>
    isConversationWorkspacePath(thread.workspace, props.conversationRoot) && !thread.archived)
  const openEntry = (entry: RoomSidebarEntry): void => {
    closeAssistantConversation()
    if (entry.roomId) openAgentConversationRoom(entry.roomId)
    else if (entry.agentId) void openAgentConversation(entry.agentId).catch(() => undefined)
  }
  const openNewChat = (): void => {
    setListState('active')
    setCollapsed(false)
    openAgentChatDialog('picker')
  }
  const actOnEntry = async (entry: RoomSidebarEntry, action: 'archive' | 'restore' | ConversationRemoval): Promise<void> => {
    if (!entry.roomId || busyEntries.has(entry.id)) return
    const scope = listScope.current
    setBusyEntries((current) => new Set([...current, entry.id]))
    setActionError('')
    itemExits.hold(entry.id)
    try {
      if (action === 'archive') await toggleRoomSidebarEntryArchived(entry)
      else if (action === 'restore') await restoreConversation(entry)
      else {
        const target = removalTargetFromEntry(entry)
        if (!target) throw new Error('Conversation not found')
        await removeConversation(target, action)
      }
      if (scope === listScope.current) {
        itemExits.commit(entry.id)
        setHiddenEntries((current) => new Set([...current, entry.id]))
      } else {
        itemExits.cancel(entry.id)
      }
      if (action !== 'restore' && !(action === 'archive' && entry.archived)) leaveAgentConversation(entry.roomId)
      setRemoval(null)
      page.refresh()
    } catch (cause) {
      itemExits.cancel(entry.id)
      setActionError(conversationRemovalError(cause, t))
    } finally {
      setBusyEntries((current) => { const next = new Set(current); next.delete(entry.id); return next })
    }
  }
  const onRowAction = (entry: RoomSidebarEntry, action: SidebarAgentChatAction): void => {
    setActionError('')
    if (action === 'info') { if (entry.roomId) openAgentConversationRoom(entry.roomId, { info: true }) }
    else if (action === 'pin') page.togglePin(entry)
    else if (action === 'archive' || action === 'restore') void actOnEntry(entry, action)
    else {
      const target = removalTargetFromEntry(entry)
      if (target) setRemoval({ entry, target, kind: action })
    }
  }
  // The removal dialog reports its own failure; the list only shows row action errors.
  const listActionError = removal ? '' : actionError
  const scopeLabel = listState !== 'active'
    ? t(listState === 'archived' ? 'roomsArchivedConversations' : 'roomsRecentlyDeleted')
    : filter !== 'all' ? tc(FILTER_LABEL_KEYS[filter]) : ''

  const projects = route === 'agent-chat' && !codeEntry && listState === 'active' && filter === 'all' && !search.trim()
    ? renderedItems.filter(({ item }) => item.type === 'room' && item.entry.projectPriority)
      .sort(({ item: a }, { item: b }) => a.type === 'room' && b.type === 'room' ? a.entry.projectPriority! - b.entry.projectPriority! : 0)
    : []
  const primary = renderedItems.filter(({ item }) => item.type === 'room' && item.entry.agentId === KUN_DEFAULT_AGENT_ID)
  const grouped = new Set([...primary, ...projects])
  const recent = renderedItems.filter(row => !grouped.has(row))
  const renderRow = ({ item, exiting }: typeof renderedItems[number]) => item.type === 'assistant' ? (
    <ListExitRow key={item.key} exiting={exiting}>
      <SidebarAssistantRow item={item.item}
        selected={!exiting && route === 'agent-chat' && assistantSelection?.kind === item.item.selection.kind && assistantSelection.id === item.item.selection.id}
        disabled={exiting || !props.runtimeReady} onOpen={() => openAssistantConversation(item.item.selection)}
        onRemove={() => removeAssistant(item.key, item.item)} />
    </ListExitRow>
  ) : ((entry) => (
    <ListExitRow key={entry.id} exiting={exiting}>
      <SidebarAgentChatRow entry={entry}
        selected={!exiting && Boolean(selectedRoomId && entry.roomId === selectedRoomId)}
        disabled={exiting || !props.runtimeReady || pending || entry.archived || entry.deleted || busyEntries.has(entry.id) || (!entry.roomId && !entry.agentId)}
        onOpen={() => openEntry(entry)} menu={<SidebarAgentChatMenu entry={entry}
          disabled={exiting || !props.runtimeReady || pending || busyEntries.has(entry.id)}
          onAction={(action) => onRowAction(entry, action)} />} />
    </ListExitRow>
  ))(item.entry)
  return <>
    <section className="sidebar-agent-chats ds-no-drag" data-fill={fill || undefined} data-browsing-all={browsingAll || undefined}
      data-collapsed={collapsed || undefined} aria-label={t('sidebarConversations')}>
      <div className="sidebar-agent-chats-header">
        <button type="button" aria-expanded={!collapsed} title={t('agentChatsDescription')}
          className="sidebar-agent-chats-title" onClick={() => setCollapsed(!collapsed)}>
          <span>{t('sidebarConversations')}</span>
          {unreadCount ? <span className="sidebar-agent-chats-count" aria-label={tc('conversationUnreadCount', { count: unreadCount })}>
            {unreadCount}</span> : null}
          {collapsed ? <ChevronRight size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
          {pending ? <LoaderCircle size={12} className="animate-spin" /> : null}
        </button>
        <div className="sidebar-agent-chats-actions">
          <SidebarIconButton title={t('agentChatsSearch')} active={searchOpen} disabled={!props.runtimeReady} className="h-6 w-6"
            onClick={() => { setCollapsed(false); setSearchOpen(!searchOpen); if (searchOpen) setSearch('') }}>
            <Search size={14} />
          </SidebarIconButton>
          <SidebarNewConversationMenu title={t('agentChatsStart')} disabled={!props.runtimeReady || pending}
            assistants={assistantsOn} onNewChat={openNewChat} onAddAssistant={openAddAssistantDialog} />
          <RoomPopover label={`${t('sidebarConversations')} · ${t('roomsMoreActions')}`} trigger={<MoreHorizontal size={14} />}
            disabled={!props.runtimeReady}
            className="sidebar-agent-chats-list-menu rooms-icon-button" align="end" width={232}>
            {(close) => <div className="rooms-menu-list sidebar-agent-chats-menu">
              <p className="sidebar-agent-chats-menu-label">{tc('conversationFilterLabel')}</p>
              {CONVERSATION_FILTERS.filter((value) => value !== 'assistants' || assistantsOn).map((value) => {
                const checked = listState === 'active' && filter === value
                return <button type="button" key={value} aria-pressed={checked}
                  onClick={() => { close(); setListState('active'); setFilter(value); setCollapsed(false) }}>
                  <span>{tc(FILTER_LABEL_KEYS[value])}</span>{checked ? <Check size={14} aria-hidden="true" /> : null}
                </button>
              })}
              <hr />
              <button type="button" onClick={() => { close(); openAgentChatDialog('directory') }}>{tc('agentDirectoryTitle')}</button>
              {(['archived', 'deleted'] as const).map((value) =>
                <button type="button" key={value} aria-pressed={listState === value} data-list-state={value}
                  onClick={() => { close(); setFilter('all'); setListState(value); setCollapsed(false) }}>
                  {t(value === 'archived' ? 'roomsArchivedConversations' : 'roomsRecentlyDeleted')}
                </button>)}
            </div>}
          </RoomPopover>
        </div>
      </div>
      {!collapsed ? <>
        {searchOpen ? <div className="sidebar-agent-chats-search"><SidebarSearchField value={search}
          onChange={setSearch} placeholder={t('agentChatsSearch')} clearLabel={t('clear')} /></div> : null}
        {scopeLabel ? <button type="button" className="sidebar-agent-chats-scope"
          onClick={() => { setListState('active'); setFilter('all') }}>
          <span>{scopeLabel}</span><X size={12} aria-hidden="true" />
        </button> : null}
        <div className="sidebar-agent-chats-list" data-kun-drag-scroll>
          <ScrollRail compact />
          {!props.runtimeReady ? <div role="status" aria-live="polite" data-agent-chats-waiting
            className="flex min-h-16 items-center justify-center gap-2 text-xs text-ds-faint">
            {!runtimeOffline ? <LoaderCircle size={14} className="animate-spin" /> : null}
            {t(runtimeOffline ? 'runtimeActionNeedsConnection' : 'waitingForKun')}
          </div> : <>
          {projects.length ? <>
            {primary.map(renderRow)}
            <button type="button" className="flex w-full items-center gap-1 px-3 py-2 text-xs text-ds-muted hover:text-ds-text"
              aria-expanded={!projectsCollapsed} onClick={() => setProjectsCollapsed(value => !value)}>
              {projectsCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}{tc('projectGroup')} · {projects.length}
            </button>
            {!projectsCollapsed && projects.map(renderRow)}
            {recent.length > 0 && <div className="px-3 py-2 text-xs text-ds-muted">{tc('projectRecent')}</div>}
            {recent.map(renderRow)}
          </> : renderedItems.map(renderRow)}
          {!renderedItems.length && !page.error ? <button type="button" className="sidebar-agent-chats-empty"
            onClick={listState === 'active' ? openNewChat : undefined} disabled={listState !== 'active' || !props.runtimeReady || page.busy || pending}>
            <MessageCirclePlus size={20} strokeWidth={1.5} />
            <span>{t(page.busy ? 'roomsLoading' : search.trim() || listState !== 'active' || filter !== 'all' ? 'roomsSearchNoResults' : 'agentChatsEmptyHint')}</span>
          </button> : null}
          {browsingAll && page.nextCursor ? <button type="button" className="sidebar-agent-chats-more"
            disabled={page.busy} onClick={page.more}>{t('roomsLoadMore')}</button> : null}
          {page.error || error || initializationError || listActionError ? <div role="alert" className="sidebar-agent-chats-error">
            <span>{listActionError || error || t('agentChatsUnavailable')}</span>
            {page.error || initializationError ? <button type="button" onClick={() => {
              page.refresh()
              if (initializationError) setInitializationVersion((version) => version + 1)
            }}>{t('roomsRefresh')}</button> : null}
          </div> : null}
          {hasHistory && listState === 'active' && filter === 'all' ? <SidebarConversationsSection {...props} activeThreadId={route === 'agent-chat' ? null : props.activeThreadId}
            titleKey="agentChatsLegacyHistory" /> : null}
          </>}
        </div>
        {!fill && props.runtimeReady && listState === 'active' && filter === 'all' && !search.trim() &&
          (conversationCount > AGENT_CHATS_COLLAPSED_COUNT || page.nextCursor) ? <button type="button"
          className="sidebar-agent-chats-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('agentChatsShowLess') : page.nextCursor ? t('agentChatsViewAll')
            : tc('conversationViewAll', { count: conversationCount })}
          {expanded ? null : <ChevronRight size={12} aria-hidden="true" />}
        </button> : null}
      </> : null}
    </section>
    {removal ? <ConversationRemovalDialog target={removal.target} removal={removal.kind}
      busy={busyEntries.has(removal.entry.id)} error={actionError}
      onCancel={() => { setRemoval(null); setActionError('') }}
      onConfirm={() => void actOnEntry(removal.entry, removal.kind)} /> : null}
  </>
}
