import {
  useEffect,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Loader2,
  Pin,
  PinOff,
  RotateCcw,
  Trash2
} from 'lucide-react'
import {
  KubaiBot as Bot,
  KubaiClipboardList as ClipboardList,
  KubaiFolderPlus as FolderPlus,
  KubaiGitBranch as GitBranch
} from '../icons/kubai-main-icons'
import type { NormalizedThread } from '../../agent/types'
import { formatRelativeTime } from '../../lib/format-relative-time'
import { threadDisplayUpdatedAt } from '../../lib/empty-thread-activation'
import type { SddDraftHistoryItem } from '../../sdd/sdd-draft-history'
import type { SddDraft } from '../../sdd/sdd-draft-store'
import { useChatStore } from '../../store/chat-store'
import { ActivityGlyph } from '../icons/ActivityGlyph'
import { SidebarActivityIndicator } from '../sidebar/SidebarActivityIndicator'
import { latestRunningTool, liveProgressTool, summarizeToolLiveAction, toolLiveAction } from './message-timeline-tool-action'
import { RisingTitleText } from './StreamedInlineText'
import { SidebarIconButton, SidebarTreeRow } from '../sidebar/SidebarPrimitives'
import type { SidebarThreadWorktreeRecord } from './sidebar-project-selectors'
import type { ScheduledThreadActivity } from '../../store/chat-store-types'
import type { SidebarDropPosition } from './sidebar-order'
import { cancelThreadPrewarm, requestThreadPrewarm } from '../../store/thread-detail-prewarm'
import { TaskGroupChevron, TaskGroupChip, TaskThreadChildren, useSidebarTaskGroup } from './SidebarTaskThreads'

const DRAFT_HISTORY_PAGE_SIZE = 3

export function SddDraftHistoryRows({
  items,
  activeDraftId,
  onOpen,
  onDelete,
  deletingDraftIds = {},
  error = '',
  t
}: {
  items: SddDraftHistoryItem[]
  activeDraftId: string
  onOpen: (draft: SddDraft) => void
  onDelete?: (draft: SddDraftHistoryItem) => void
  deletingDraftIds?: Record<string, boolean>
  error?: string
  t: (key: string, options?: Record<string, unknown>) => string
}): ReactElement | null {
  const itemKey = items.map((item) => item.id).join('\n')
  const [collapsed, setCollapsed] = useState(true)
  const [visibleCount, setVisibleCount] = useState(DRAFT_HISTORY_PAGE_SIZE)

  useEffect(() => {
    setCollapsed(true)
    setVisibleCount(DRAFT_HISTORY_PAGE_SIZE)
  }, [itemKey])

  if (items.length === 0) return null
  const visibleItems = items.slice(0, visibleCount)
  const remainingCount = Math.max(0, items.length - visibleItems.length)
  const nextCount = Math.min(DRAFT_HISTORY_PAGE_SIZE, remainingCount)

  return (
    <div className="mb-1.5 rounded-lg border border-transparent bg-[var(--ds-sidebar-row-hover)]/35 px-1 py-1">
      <SidebarTreeRow
        title={t('sddDraftHistoryTitle')}
        ariaLabel={collapsed ? t('sddDraftHistoryExpand') : t('sddDraftHistoryCollapse')}
        onClick={() => setCollapsed((current) => !current)}
        className="min-h-[28px]"
        buttonClassName="items-center gap-1.5 px-2 py-1.5"
      >
        {collapsed
          ? <ChevronRight className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />
          : <ChevronDown className="h-3 w-3 shrink-0 text-ds-faint" strokeWidth={2} />}
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-ds-faint">
          {t('sddDraftHistoryTitle')}
        </span>
        <span className="shrink-0 rounded-md bg-ds-card/70 px-1.5 py-0.5 text-[10.5px] text-ds-faint tabular-nums">
          {items.length}
        </span>
      </SidebarTreeRow>
      {error ? <div className="px-2 py-1 text-[11.5px] leading-4 text-red-600 dark:text-red-300">{error}</div> : null}
      {!collapsed ? (
        <div className="space-y-[2px] pt-1">
          {visibleItems.map((item) => (
            <SidebarTreeRow
              key={item.id}
              active={activeDraftId === item.id}
              activeVariant="outline"
              actionsVisibility={deletingDraftIds[item.id] ? 'visible' : 'hidden'}
              actionsLayout="overlay"
              actions={onDelete ? (
                <SidebarIconButton
                  onClick={() => onDelete(item)}
                  disabled={deletingDraftIds[item.id] === true}
                  tone="danger"
                  title={t('sddDraftHistoryDelete')}
                  ariaLabel={t('sddDraftHistoryDelete')}
                  stopPropagation
                >
                  {deletingDraftIds[item.id]
                    ? <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
                    : <Trash2 className="h-3 w-3" strokeWidth={1.9} />}
                </SidebarIconButton>
              ) : null}
              className="min-h-[32px]"
              buttonClassName="items-center gap-2 px-2 py-1.5"
              title={item.relativePath}
              ariaLabel={t('sddDraftHistoryOpen', { title: item.title })}
              onClick={() => onOpen(item)}
            >
              <span
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg border transition ${
                  activeDraftId === item.id
                    ? 'border-accent/25 bg-accent/10 text-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]'
                    : 'border-ds-border-muted bg-ds-card/70 text-ds-faint group-hover:border-accent/20 group-hover:bg-accent/10 group-hover:text-accent'
                }`}
                aria-hidden="true"
              >
                <ClipboardList className="h-4 w-4" strokeWidth={1.9} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-4 text-ds-ink">{item.title}</span>
                <span className="block truncate text-[11.5px] leading-4 text-ds-faint">{item.relativePath}</span>
              </span>
              <span className="shrink-0 rounded-md bg-ds-card/70 px-1.5 py-0.5 text-[10.5px] text-ds-faint transition group-hover:opacity-0 group-focus-within:opacity-0">
                {item.source === 'remembered' ? t('sddDraftHistoryRemembered') : t('sddDraftHistoryDisk')}
              </span>
            </SidebarTreeRow>
          ))}
        </div>
      ) : null}
      {!collapsed && remainingCount > 0 ? (
        <button
          type="button"
          data-cursor-spotlight-target
          onClick={() => setVisibleCount((count) => Math.min(items.length, count + DRAFT_HISTORY_PAGE_SIZE))}
          className="ml-1 mt-1 rounded-md px-2.5 py-1.5 text-[12.5px] text-ds-faint transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
        >
          {t('sddDraftHistoryShowMore', { count: nextCount })}
        </button>
      ) : null}
    </div>
  )
}

type ThreadRowProps = {
  layout?: 'conversation' | 'project' | 'folder'
  thread: NormalizedThread
  worktreeRecord?: SidebarThreadWorktreeRecord
  active: boolean
  deleting: boolean
  locale: string
  showRunning: boolean
  showUnread: boolean
  showFailed?: boolean
  showAwaitingInput?: boolean
  scheduledActivity?: ScheduledThreadActivity
  onSelect: () => void
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void
  onPreviewOpen: (
    event: ReactMouseEvent<HTMLDivElement>,
    worktreeRecord?: SidebarThreadWorktreeRecord
  ) => void
  onPreviewClose: () => void
  draggable?: boolean
  dragging?: boolean
  dropPosition?: SidebarDropPosition | null
  onDragStart?: (event: ReactDragEvent<HTMLDivElement>) => void
  onDragEnd?: (event: ReactDragEvent<HTMLDivElement>) => void
  onDragOver?: (event: ReactDragEvent<HTMLDivElement>) => void
  onDragLeave?: (event: ReactDragEvent<HTMLDivElement>) => void
  onDrop?: (event: ReactDragEvent<HTMLDivElement>) => void
  onPin: () => void
  onRename: () => void
  onArchive: () => void
  onDelete: () => void
  onRestore: () => void
}

export function ThreadRow({
  layout = 'conversation',
  thread,
  worktreeRecord,
  active,
  deleting,
  locale,
  showRunning,
  showUnread,
  showFailed = false,
  showAwaitingInput = false,
  scheduledActivity,
  onSelect,
  onContextMenu,
  onPreviewOpen,
  onPreviewClose,
  draggable = false,
  dragging = false,
  dropPosition = null,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  onPin,
  onArchive,
  onDelete,
  onRestore
}: ThreadRowProps): ReactElement {
  const { t } = useTranslation('common')
  const parentActivity = showAwaitingInput ? 'awaiting-input' : showFailed ? 'failed' : showRunning ? 'running'
    : scheduledActivity?.queued || thread.latestTurnStatus === 'queued' ? 'scheduled' : 'read'
  const taskGroup = useSidebarTaskGroup(thread.id, parentActivity)
  const showUnreadDot = showUnread && !showRunning
  const archived = thread.archived === true
  const pinned = thread.pinned === true
  const inProject = layout !== 'conversation'
  const running = parentActivity === 'running'
  const leadingActivity = inProject && running && !taskGroup
  const currentActivity = active && running && !taskGroup && !deleting
    ? <CurrentThreadActivity threadId={thread.id} /> : null
  const chipSpinner = inProject && !!taskGroup && (running || taskGroup.activity === 'running')
  // Actions may replace the timestamp, never the reason to open the thread.
  const groupAttention = taskGroup?.collapsed && (taskGroup.activity === 'awaiting-input' || taskGroup.activity === 'failed')
  const keepStatus = showAwaitingInput || showFailed || groupAttention || chipSpinner || taskGroup?.swarm?.tone === 'retry' || (!inProject && running)
  const showMeta = !inProject || taskGroup || (!leadingActivity && (
    showFailed || showUnreadDot || showAwaitingInput || scheduledActivity
  ))
  const worktreeBranch = worktreeRecord?.branch?.trim() || 'worktree'
  const worktreeLabel = worktreeRecord
    ? t('sidebarThreadWorktree', { branch: worktreeBranch })
    : ''
  // A New-session click that reused this empty thread counts as recent activity
  // in the row label, while the thread's real `updatedAt` stays untouched.
  const updatedLabel = formatRelativeTime(threadDisplayUpdatedAt(thread), locale)
  const scheduledTime = scheduledActivity?.nextRunAt
    ? (() => {
        const date = new Date(scheduledActivity.nextRunAt)
        return Number.isFinite(date.getTime())
          ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
          : ''
      })()
    : ''
  const scheduledLabel = scheduledActivity
    ? scheduledActivity.missedCount && scheduledActivity.missedCount > 0
      ? t('scheduledSend.sidebarMissed', { count: scheduledActivity.missedCount })
      : scheduledActivity.taskCount > 1
        ? t('sidebarThreadScheduledMultiple', {
            count: scheduledActivity.taskCount,
            time: scheduledTime || t('sidebarThreadScheduledTimePending')
          })
        : scheduledActivity.queued
          ? t('sidebarThreadScheduledQueued')
          : t('sidebarThreadScheduled', {
              time: scheduledTime || t('sidebarThreadScheduledTimePending')
            })
    : ''
  const ariaLabel = [
    thread.title,
    updatedLabel,
    pinned ? t('sidebarThreadPinned') : '',
    showAwaitingInput ? t('sidebarThreadAwaitingInput') : '',
    running ? t('sidebarThreadRunning') : '',
    taskGroup?.graphFirst ? taskGroup.swarm?.compact
      : groupAttention && taskGroup.activity !== parentActivity ? t(taskGroup.activity === 'failed' ? 'sidebarThreadFailed' : 'sidebarThreadAwaitingInput')
        : !running && taskGroup?.activity === 'running' ? t('sidebarThreadRunning')
          : taskGroup?.activity === 'scheduled' && !scheduledLabel ? t('sidebarThreadScheduledQueued') : '',
    showFailed ? t('sidebarThreadFailed') : '',
    showUnreadDot ? t('sidebarThreadUnread') : '',
    !showRunning && !showFailed && !showUnreadDot ? scheduledLabel : '',
    worktreeLabel
  ].filter(Boolean).join(' - ')

  return (<>
    <SidebarTreeRow
      active={active}
      actionsVisibility={deleting ? 'visible' : 'hidden'}
      actionsLayout="swap"
      actions={(
        <>
          {!archived ? (
            <SidebarIconButton
              onClick={onPin}
              disabled={deleting}
              tone="accent"
              title={pinned ? t('sidebarThreadUnpin') : t('sidebarThreadPin')}
              ariaLabel={pinned ? t('sidebarThreadUnpin') : t('sidebarThreadPin')}
              active={pinned}
              stopPropagation
              className="!h-[26px] !w-[26px]"
            >
              {pinned
                ? <PinOff className="h-3 w-3" strokeWidth={1.9} />
                : <Pin className="h-3 w-3" strokeWidth={1.9} />}
            </SidebarIconButton>
          ) : null}
          <SidebarIconButton
            onClick={archived ? onRestore : onArchive}
            disabled={deleting}
            tone="accent"
            title={archived ? t('sidebarThreadRestore') : t('sidebarThreadArchive')}
            ariaLabel={archived ? t('sidebarThreadRestore') : t('sidebarThreadArchive')}
            stopPropagation
            className="!h-[26px] !w-[26px]"
          >
            {deleting
              ? <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
              : archived
                ? <RotateCcw className="h-3 w-3" strokeWidth={1.9} />
                : <Archive className="h-3 w-3" strokeWidth={1.9} />}
          </SidebarIconButton>
          {(!inProject || archived) && (
            <SidebarIconButton
              onClick={onDelete}
              disabled={deleting}
              tone="danger"
              title={t('sidebarThreadDelete')}
              ariaLabel={t('sidebarThreadDelete')}
              stopPropagation
              className="!h-[26px] !w-[26px]"
            >
              <Trash2 className="h-3 w-3" strokeWidth={1.9} />
            </SidebarIconButton>
          )}
        </>
      )}
      className={`min-h-[34px] ${
        dragging ? 'opacity-55' : ''
      } ${
        dropPosition === 'before'
          ? "before:absolute before:inset-x-2 before:top-0 before:z-10 before:h-0.5 before:rounded-full before:bg-accent before:content-['']"
          : dropPosition === 'after'
            ? "after:absolute after:bottom-0 after:inset-x-2 after:z-10 after:h-0.5 after:rounded-full after:bg-accent after:content-['']"
            : ''
      }`}
      buttonClassName={inProject
        ? 'sidebar-project-thread items-center py-1.5 pr-3 group-hover:pr-2 group-focus-within:pr-2'
        : 'items-center gap-2 px-2.5 py-1.5'}
      disabled={deleting}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      ariaLabel={ariaLabel}
      title={[thread.title, thread.summary?.trim(), worktreeLabel].filter(Boolean).join('\n')}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onMouseEnter={(event) => {
        if (!active) requestThreadPrewarm(thread, { dwell: true })
        onPreviewOpen(event, worktreeRecord)
      }}
      onFocusCapture={() => {
        if (!active) requestThreadPrewarm(thread, { dwell: true })
      }}
      onMouseLeave={(event) => {
        cancelThreadPrewarm(thread.id)
        onPreviewClose()
      }}
      onBlurCapture={() => cancelThreadPrewarm(thread.id)}
    >
      {inProject ? (
        <span className={layout === 'project'
          ? 'sidebar-project-leading shrink-0'
          : 'sidebar-project-leading-folder shrink-0'}>
          {taskGroup ? <TaskGroupChevron group={taskGroup} /> : null}
          {leadingActivity && !deleting ? currentActivity ?? <ThreadRunningIndicator label={t('sidebarThreadRunning')} /> : null}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        {!inProject && taskGroup ? <TaskGroupChevron group={taskGroup} /> : null}
        {pinned ? <Pin className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.9} /> : null}
        {thread.workbenchOrigin ? (
          <span
            className="shrink-0"
            title={t('roomsWorkbenchFrom', { name: thread.workbenchOrigin.agentName || t('roomsLabel') })}
            aria-label={t('roomsWorkbenchFrom', { name: thread.workbenchOrigin.agentName || t('roomsLabel') })}
          >
            <Bot className="h-3.5 w-3.5 text-accent" strokeWidth={1.9} />
          </span>
        ) : null}
        {worktreeRecord ? (
          <span
            className="flex min-w-0 max-w-[42%] shrink items-center gap-1 rounded-md border border-ds-border-muted bg-ds-card/80 px-1.5 py-0.5 text-[10.5px] leading-4 text-ds-muted"
            title={worktreeLabel}
            aria-label={worktreeLabel}
          >
            <GitBranch className="h-3 w-3 shrink-0" strokeWidth={1.8} />
            <span className="truncate">{worktreeBranch}</span>
          </span>
        ) : null}
        <span className={`ds-type-ui min-w-0 flex-1 truncate ${
          active || running || showUnreadDot || showFailed || showAwaitingInput || groupAttention ? 'text-ds-ink' : 'text-ds-muted'
        } ${active ? 'font-medium' : showUnreadDot ? 'font-semibold' : 'font-normal'}`}>
          <RisingTitleText text={thread.title} />
        </span>
        {!deleting && showMeta && (
          <span className={`ml-auto flex shrink-0 items-center justify-end gap-1.5 transition ${
            taskGroup?.swarm ? 'min-w-0 max-w-[52%]' : inProject ? '' : 'min-w-[3.75rem]'
          } ${
            keepStatus
              ? 'group-hover:min-w-0 group-focus-within:min-w-0'
              : 'group-hover:hidden group-focus-within:hidden'
          }`}>
            {!inProject && !taskGroup?.swarm && (!taskGroup || taskGroup.collapsed) && (
              <span className="shrink-0 text-right ds-type-caption text-ds-faint tabular-nums group-hover:hidden group-focus-within:hidden">
                {updatedLabel}
              </span>
            )}
            {taskGroup ? <TaskGroupChip group={taskGroup} showRunning={chipSpinner} /> : null}
            {!(inProject && running) ? currentActivity ?? (
              <ThreadActivityIndicator
                running={running}
                failed={showFailed}
                unread={showUnreadDot}
                awaitingInput={showAwaitingInput}
                scheduled={!showRunning && !showFailed && !showUnreadDot ? scheduledActivity : undefined}
                unreadLabel={t(showRunning ? 'sidebarThreadRunning' : 'sidebarThreadUnread')}
                failedLabel={t('sidebarThreadFailed')}
                scheduledLabel={scheduledLabel}
                awaitingInputLabel={t('sidebarThreadAwaitingInput')}
              />
            ) : null}
          </span>
        )}
      </span>
    </SidebarTreeRow>
    {taskGroup ? <TaskThreadChildren parentId={thread.id} group={taskGroup} /> : null}
  </>)
}

/** Only the selected, running row observes a tool. Background rows never subscribe to blocks. */
function CurrentThreadActivity({ threadId }: { threadId: string }) {
  const { t } = useTranslation('common')
  const live = useChatStore(s => s.busy && s.activeThreadId === threadId && s.currentTurnId
    ? latestRunningTool(s.blocks, s.currentTurnId) : undefined)
  const tool = live && liveProgressTool(live)
  const action = tool ? toolLiveAction(tool) : 'working'
  const label = tool ? t('workingToolAction', { action: summarizeToolLiveAction(tool, t, action) }) : t('sidebarThreadRunning')
  return <ActivityGlyph action={action} size={16} label={label} />
}

export function ThreadRunningIndicator({
  label,
  className = ''
}: {
  label: string
  className?: string
}): ReactElement {
  return (
    <SidebarActivityIndicator
      activity="running"
      runningLabel={label}
      failedLabel={label}
      unreadLabel={label}
      awaitingInputLabel={label}
      className={className}
    />
  )
}

function ThreadActivityIndicator({
  running,
  failed,
  unread,
  scheduled,
  awaitingInput,
  unreadLabel,
  failedLabel,
  scheduledLabel,
  awaitingInputLabel
}: {
  running: boolean
  failed: boolean
  unread: boolean
  scheduled?: ScheduledThreadActivity
  awaitingInput: boolean
  unreadLabel: string
  failedLabel: string
  scheduledLabel: string
  awaitingInputLabel: string
}): ReactElement | null {
  const activity = awaitingInput
    ? 'awaiting-input'
    : running
      ? 'running'
      : failed
        ? 'failed'
        : unread
          ? 'unread'
          : 'idle'
  if (activity !== 'idle') {
    return (
      <SidebarActivityIndicator
        activity={activity}
        runningLabel={unreadLabel}
        failedLabel={failedLabel}
        unreadLabel={unreadLabel}
        awaitingInputLabel={awaitingInputLabel}
      />
    )
  }
  if (scheduled) {
    const missed = Boolean(scheduled.missedCount && scheduled.missedCount > 0)
    return (
      <span className="inline-flex" title={scheduledLabel}>
        <CalendarClock
          className={`h-3.5 w-3.5 shrink-0 ${missed ? 'text-amber-500' : 'text-ds-faint'}`}
          strokeWidth={1.8}
          role="img"
          aria-label={scheduledLabel}
        />
      </span>
    )
  }
  return null
}

export function SidebarEmpty({
  runtimeReady,
  hasWorkspace,
  onPickWorkspace,
  t
}: {
  runtimeReady: boolean
  hasWorkspace: boolean
  onPickWorkspace: () => void
  t: (key: string, options?: Record<string, unknown>) => string
}): ReactElement {
  if (!hasWorkspace && runtimeReady) {
    return (
      <button
        type="button"
        onClick={onPickWorkspace}
        className="mx-1 mt-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-lg px-2 py-1.5 text-left text-ds-muted transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
      >
        <FolderPlus className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{t('selectWorkspace')}</span>
      </button>
    )
  }
  return (
    <div className="mx-2 mt-2 rounded-lg px-2 py-2">
      <p className="text-[15px] font-medium text-ds-muted">{t('sidebarEmptyTitle')}</p>
      <p className="mt-1 text-[13px] leading-5 text-ds-faint">
        {runtimeReady ? t('sidebarEmptySub') : t('sidebarEmptySubOffline')}
      </p>
    </div>
  )
}

/**
 * Skeleton placeholder rows shown while the first thread inventory is still
 * loading. Uses a calm pulse so it reads as "loading", never as "no threads".
 */
export function SidebarThreadSkeleton(): ReactElement {
  return (
    <div
      aria-hidden="true"
      className="mx-1 mt-1 space-y-1"
    >
      {[0, 1, 2, 3].map((row) => (
        <div
          key={row}
          className="flex h-[34px] items-center gap-2 rounded-md px-2"
        >
          <div className="h-4 w-4 shrink-0 rounded-[5px] bg-ds-card/80 motion-safe:animate-pulse" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-2.5 w-3/4 rounded-full bg-ds-card/80 motion-safe:animate-pulse" />
            <div className="h-2 w-1/2 rounded-full bg-ds-card/60 motion-safe:animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  )
}
