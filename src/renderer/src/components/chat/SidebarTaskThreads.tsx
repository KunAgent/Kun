import { createContext, useCallback, useContext, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CornerUpLeft,
  Split,
  Square,
  Trash2
} from 'lucide-react'
import { ActivityGlyph } from '../icons/ActivityGlyph'
import type { NormalizedThread } from '../../agent/types'
import { useActivityStore } from '../../store/activity-store'
import { SidebarActivityIndicator } from '../sidebar/SidebarActivityIndicator'
import { RisingTitleText } from './StreamedInlineText'
import { SidebarIconButton } from '../sidebar/SidebarPrimitives'
import { ListExitRow } from '../sidebar/ListExitRow'
import type { ListExitController, ListExitEntry } from '../sidebar/use-list-exit-motion'
import type { SidebarThreadActivity } from './sidebar-project-selectors'
import { agentActivityTone, loadCollapsedTaskGroups, saveCollapsedTaskGroups, taskGroupCounts, taskGroupOverview } from './sidebar-task-threads'
import { AgentIcon } from '../agent-icon'
import { SubagentIcon } from '../subagents/SubagentIcon'
import { SubagentActivityAvatar } from '../subagents/SubagentActivityAvatar'
import { CollaborationIcon } from '../workers/CollaborationIcon'
import { SidebarProjectExpansionControl } from './SidebarProjectExpansionControl'
import { collaborationLabel, sourceLabel } from '../workers/collaboration-label'
import { selectSidebarWorkerRows, type SidebarWorkerRow } from './sidebar-worker-rows'
import { useSidebarSwarm } from '../swarm/SwarmProvider'
import { AgentTreeNode, SwarmChip, SwarmRows, SwarmStatus } from '../swarm/SwarmRows'
import type { SwarmTree } from '../swarm/swarm-tree'

type SidebarTaskThreadsValue = {
  childrenByParent: Map<string, NormalizedThread[]>
  /** The sidebar's own activity rule (running, awaiting input, unread...) for one thread. */
  activityOf: (thread: NormalizedThread) => SidebarThreadActivity
  activeThreadId: string | null
  onSelect: (threadId: string) => void
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>, thread: NormalizedThread) => void
  onArchive: (thread: NormalizedThread) => void | Promise<void>
  onDelete: (thread: NormalizedThread) => void | Promise<void>
  threadExits?: ListExitController<NormalizedThread>
}

type TaskGroupState = {
  collapsed: ReadonlySet<string>
  setGroupCollapsed: (parentId: string, collapsed: boolean) => void
  /** Dispatched workers by parent thread; they are side threads the thread list omits. */
  workersByParent: ReadonlyMap<string, SidebarWorkerRow[]>
}

const TaskThreadsContext = createContext<(SidebarTaskThreadsValue & TaskGroupState) | null>(null)

export function SidebarTaskThreadsProvider({ value, children }: { value: SidebarTaskThreadsValue; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(loadCollapsedTaskGroups)
  const setGroupCollapsed = useCallback((parentId: string, collapsed: boolean) => setCollapsed((current) => {
    const next = new Set(current)
    if (collapsed) next.add(parentId)
    else next.delete(parentId)
    saveCollapsedTaskGroups(next)
    return next
  }), [])
  const activityRows = useActivityStore((state) => state.rows)
  const workersByParent = useMemo(() => selectSidebarWorkerRows(activityRows), [activityRows])
  const merged = useMemo(() => ({ ...value, collapsed, setGroupCollapsed, workersByParent }), [value, collapsed, setGroupCollapsed, workersByParent])
  return <TaskThreadsContext.Provider value={merged}>{children}</TaskThreadsContext.Provider>
}

export type SidebarTaskGroup = {
  swarm?: SwarmTree
  graphFirst: boolean
  activityCount: number
  children: NormalizedThread[]
  childEntries: ListExitEntry<NormalizedThread>[]
  workers: SidebarWorkerRow[]
  collapsed: boolean
  toggle: () => void
  activity: SidebarThreadActivity
  started: number
  total: number
}

/** Task sessions and dispatched workers nested under one parent row, or null when it has none (or no provider). */
export function useSidebarTaskGroup(parentId: string, parentActivity: SidebarThreadActivity = 'read'): SidebarTaskGroup | null {
  const context = useContext(TaskThreadsContext)
  const swarm = useSidebarSwarm(parentId)
  const tasks = context?.childrenByParent.get(parentId) ?? NO_THREADS
  const children = swarm ? tasks.filter(child => !swarm.childIds.has(child.id)) : tasks
  const childEntries = context?.threadExits
    ? context.threadExits.merge(`task:${parentId}`, children)
    : children.map((item) => ({ item, exiting: false }))
  const hasExitingChild = childEntries.some((entry) => entry.exiting)
  const listed = context?.workersByParent.get(parentId) ?? NO_WORKERS
  const workers = listed.filter(worker => !swarm?.childIds.has(worker.threadId) && !children.some(child => child.id === worker.threadId))
  const activities = [...childEntries.map((entry) => context!.activityOf(entry.item)), ...workers.map((worker) => worker.activity)]
  const { activity, graphFirst, othersLive } = taskGroupOverview(activities, swarm, parentActivity)
  const finished = !hasExitingChild && !othersLive && (swarm?.finished ?? true)
  const [disclosure, setDisclosure] = useState<{ id: string; finished: boolean; closed: boolean }>()
  const [expanded, setExpanded] = useState(false)
  // A finished group's manual expansion lasts only for this execution cycle.
  useEffect(() => { setExpanded(false) }, [finished, parentId])
  if (!context || (!childEntries.length && !workers.length && !swarm)) return null
  const activeChild = children.some((child) => child.id === context.activeThreadId) ||
    workers.some((worker) => worker.threadId === context.activeThreadId)
  // Keep the open conversation visible while working, not after it has ended.
  const collapsed = swarm
    ? disclosure?.id === swarm.id && disclosure.finished === finished ? disclosure.closed
      : finished || (!othersLive && context.activeThreadId !== parentId && !swarm.childIds.has(context.activeThreadId ?? ''))
    : finished ? context.collapsed.has(parentId) || !expanded
      : context.collapsed.has(parentId) && !activeChild && !hasExitingChild
  return {
    children, childEntries, workers, swarm, collapsed, toggle: () => {
      if (swarm) {
        setDisclosure({ id: swarm.id, finished, closed: !collapsed })
        return
      }
      context.setGroupCollapsed(parentId, !collapsed)
      setExpanded(finished && collapsed)
    },
    activity, graphFirst, activityCount: activities.filter(value => value === activity).length,
    ...taskGroupCounts(children)
  }
}

const NO_THREADS: NormalizedThread[] = []
const NO_WORKERS: SidebarWorkerRow[] = []

/** Disclosure arrow shown before a parent row's title. */
export function TaskGroupChevron({ group }: { group: SidebarTaskGroup }): ReactElement {
  const { t } = useTranslation('common')
  const label = group.collapsed ? t('taskSuggestion.sidebar.expand') : t('taskSuggestion.sidebar.collapse')
  return <span role="button" tabIndex={0} aria-label={label} title={label} aria-expanded={!group.collapsed}
    data-task-group-toggle
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => { event.stopPropagation(); group.toggle() }}
    onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); group.toggle() } }}
    className="-ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded text-ds-faint hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink">
    {group.collapsed ? <ChevronRight className="h-3 w-3" strokeWidth={2} aria-hidden /> : <ChevronDown className="h-3 w-3" strokeWidth={2} aria-hidden />}
  </span>
}

/** started/total chip; once collapsed it carries the most urgent child state. */
export function TaskGroupChip({ group, showRunning = false }: { group: SidebarTaskGroup; showRunning?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  if (group.swarm && group.graphFirst) return <SwarmChip tree={group.swarm} collapsed={group.collapsed} />
  if (group.swarm) {
    const n = group.activityCount
    const label = group.activity === 'failed' ? n ? t('swarmTree.failed', { n }) : t('sidebarThreadFailed')
      : group.activity === 'awaiting-input' ? n ? t('swarmTree.needsInput', { n }) : t('sidebarThreadAwaitingInput')
        : group.activity === 'running' ? n ? t('swarmTree.running', { n }) : t('sidebarThreadRunning')
          : group.activity === 'scheduled' && !n ? t('sidebarThreadScheduledQueued')
            : group.activity === 'unread' ? t('sidebarThreadUnread') : t('swarmTree.waiting')
    return <SwarmStatus chip tone={agentActivityTone(group.activity)} label={label} />
  }
  const tone = !group.collapsed ? 'text-ds-muted border-transparent'
    : group.activity === 'failed' ? 'text-ds-status-danger border-ds-status-danger bg-ds-danger-soft'
      : group.activity === 'awaiting-input' ? 'text-ds-status-warning border-ds-status-warning bg-[var(--ds-warning-soft)]'
        : 'text-ds-muted border-transparent'
  const onlyDelegates = !group.children.length && group.workers.length > 0 && group.workers.every((w) => w.origin === 'subagent')
  const GroupIcon = onlyDelegates ? SubagentIcon : group.workers.length ? CollaborationIcon : Split
  const icon = group.collapsed && group.activity === 'failed' ? <CircleAlert className="h-2.5 w-2.5" strokeWidth={2.4} aria-hidden />
    : group.collapsed && group.activity === 'awaiting-input' ? <ActivityGlyph action="waiting" size={12} />
      : showRunning ? <ActivityGlyph action="working" size={12} label={t('sidebarThreadRunning')} />
        : group.collapsed && group.activity === 'read' ? <CircleCheck className="h-2.5 w-2.5" strokeWidth={2.4} aria-hidden />
          : <GroupIcon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
  const workersOnly = !group.children.length
  const running = group.workers.filter((worker) => worker.activity === 'running').length
  const totalItems = group.children.length + group.workers.length
  const failedItems = group.collapsed && group.activity === 'failed'
    ? group.workers.filter((worker) => worker.activity === 'failed').length +
      group.children.filter((child) => child.status === 'failed' || child.latestTurnStatus === 'failed').length
    : 0
  const label = group.collapsed
    ? (failedItems > 0 && failedItems < totalItems ? `${failedItems}/${totalItems}` : totalItems)
    : workersOnly ? (running || group.workers.length) : `${group.started}/${group.total}`
  const title = workersOnly ? collaborationLabel(group.workers.map(worker => worker.origin), t)
    : t('taskSuggestion.sidebar.count', { started: group.started, total: group.total })
  return <span title={title} data-task-group-chip data-tone={agentActivityTone(group.activity)}
    className={`inline-flex shrink-0 items-center gap-[3px] rounded-md border px-[5px] text-[10.5px] leading-4 tabular-nums ${tone} ${
      showRunning || (group.collapsed && (group.activity === 'awaiting-input' || group.activity === 'failed'))
        ? '' : 'group-hover:hidden group-focus-within:hidden'
    }`}>
    {icon}
    {label}
  </span>
}

function TaskThreadRow({ thread, parentId, context }: {
  thread: NormalizedThread
  parentId: string
  context: SidebarTaskThreadsValue
}): ReactElement {
  const { t } = useTranslation('common')
  const active = context.activeThreadId === thread.id
  const activity = context.activityOf(thread)
  const indicator = activity === 'running' || activity === 'failed' || activity === 'awaiting-input' || activity === 'unread' ? activity : null
  return <div role="treeitem" aria-selected={active} data-task-thread-row={thread.id}
    className={`group relative flex min-h-[30px] min-w-0 cursor-pointer items-center gap-1.5 rounded-[9px] border px-2 py-1 text-[12.5px] leading-[18px] text-ds-ink transition
      before:absolute before:-left-2.5 before:top-1/2 before:w-2 before:border-t before:border-ds-border before:content-[''] ${
      active ? 'border-[var(--ds-sidebar-row-ring)] bg-[var(--ds-sidebar-row-active)]' : 'border-transparent hover:bg-[var(--ds-sidebar-row-hover)]'
    } ${activity === 'read' && !active ? 'text-ds-muted' : ''}`}
    onClick={() => context.onSelect(thread.id)}
    onContextMenu={(event) => context.onContextMenu(event, thread)}
    title={thread.title}>
    <span className={`min-w-0 flex-1 truncate ${activity === 'unread' && !active ? 'font-semibold' : ''}`}><RisingTitleText text={thread.title} /></span>
    <span className="flex shrink-0 items-center">
      {indicator ? <SidebarActivityIndicator activity={indicator} runningLabel={t('sidebarThreadRunning')}
        failedLabel={t('sidebarThreadFailed')} unreadLabel={t('sidebarThreadUnread')} awaitingInputLabel={t('sidebarThreadAwaitingInput')} /> : null}
    </span>
    <span className="-my-1 -mr-1 hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex">
      <SidebarIconButton title={t('taskSuggestion.session.back')} onClick={() => context.onSelect(parentId)} stopPropagation className="h-6 w-6">
        <CornerUpLeft className="h-3 w-3" strokeWidth={1.9} />
      </SidebarIconButton>
      <SidebarIconButton title={t('sidebarThreadArchive')} onClick={() => void context.onArchive(thread)} stopPropagation className="h-6 w-6">
        <Archive className="h-3 w-3" strokeWidth={1.9} />
      </SidebarIconButton>
      <SidebarIconButton title={t('sidebarThreadDelete')} tone="danger" onClick={() => void context.onDelete(thread)} stopPropagation className="h-6 w-6">
        <Trash2 className="h-3 w-3" strokeWidth={1.9} />
      </SidebarIconButton>
    </span>
  </div>
}

/** The nested rows under an expanded parent, joined by a tree line. */
export function TaskThreadChildren({ parentId, group }: { parentId: string; group: SidebarTaskGroup }): ReactElement | null {
  const context = useContext(TaskThreadsContext)
  if (!context || group.collapsed) return null
  const tree = group.swarm && <SwarmRows tree={group.swarm} parentId={parentId} />
  if (tree && !group.childEntries.length && !group.workers.length) return tree
  return <>{group.graphFirst && tree}<div role="group" data-task-thread-children={parentId}>
    {group.childEntries.length > 0 && <div className="relative ml-[17px] mt-0.5 flex flex-col gap-0.5 pl-2.5 before:absolute before:bottom-3 before:left-0 before:top-0 before:border-l before:border-ds-border before:content-['']">
    {group.childEntries.map(({ item: child, exiting }) => (
      <ListExitRow key={child.id} exiting={exiting} gap={2}>
        <TaskThreadRow thread={child} parentId={parentId} context={context} />
      </ListExitRow>
    ))}
    </div>}
    {group.workers.length ? <WorkerRows key={parentId} workers={group.workers} labelled={group.children.length > 0} context={context} /> : null}
  </div>{!group.graphFirst && tree}</>
}

const WORKER_STATUS_LABEL: Partial<Record<SidebarThreadActivity, string>> = {
  failed: 'sidebarThreadFailed', 'awaiting-input': 'sidebarThreadAwaitingInput', running: 'sidebarThreadRunning'
}

const INITIAL_WORKERS = 3
const WORKER_BATCH = 5

function WorkerRows({ workers, labelled, context }: { workers: SidebarWorkerRow[]; labelled: boolean; context: SidebarTaskThreadsValue }): ReactElement {
  const { t } = useTranslation('common')
  const [limit, setLimit] = useState(INITIAL_WORKERS)
  const hidden = workers.slice(limit)
  const failed = hidden.filter(worker => worker.activity === 'failed').length
  const nextCount = Math.min(WORKER_BATCH, hidden.length)
  const showMore = () => setLimit(limit + nextCount)
  const GroupIcon = workers.every((worker) => worker.origin === 'subagent') ? SubagentIcon : CollaborationIcon
  return <div className="swarm-tree" data-agent-tree>
    {labelled || workers.length > 1 || workers[0]?.origin === 'subagent' ? <div data-worker-group-label className="flex h-[22px] items-center gap-1.5 pl-8 text-[11px] text-ds-faint">
      <GroupIcon size={15} strokeWidth={1.9} aria-hidden />{collaborationLabel(workers.map(worker => worker.origin), t)}
    </div> : null}
    {workers.slice(0, limit).map((worker) => {
      const active = context.activeThreadId === worker.threadId
      const label = t(WORKER_STATUS_LABEL[worker.activity] ?? 'taskSuggestion.sidebar.workerDone')
      const source = sourceLabel(worker.origin, t)
      const note = worker.activity === 'running' && worker.detail ? worker.detail : source
      const avatar = <span aria-hidden className="flex h-[18px] w-[18px] shrink-0 items-center justify-center">
        {worker.origin === 'subagent'
          ? <SubagentActivityAvatar unitId={worker.unitId} threadId={worker.threadId} size={18} />
          : <AgentIcon harnessId={worker.harnessId} size={16} />}
      </span>
      return <div key={worker.unitId} role="treeitem" aria-selected={active} data-worker-row={worker.unitId} className="swarm-branch">
        <div className="swarm-row flex items-center" data-selected={active}>
        <AgentTreeNode name={worker.title} avatar={avatar} selected={active} tone={agentActivityTone(worker.activity)}
          title={`${source} · ${worker.title} · ${label}`} label={label} note={note} onOpen={() => context.onSelect(worker.threadId)} />
        {(worker.origin === 'team' || worker.turnId) && (worker.activity === 'running' || worker.activity === 'awaiting-input') ? <span className="mr-1 shrink-0">
          <SidebarIconButton title={t(worker.origin === 'subagent' ? 'subagentStopAction' : 'taskSuggestion.sidebar.workerStop')} tone="danger" stopPropagation className="h-6 w-6"
            onClick={() => {
              void import('../../agent/registry').then(async ({ getProvider }) => {
                const provider = getProvider()
                if (worker.origin === 'team') await provider.controlTeamWorker?.(worker.unitId, 'stop')
                else if (worker.turnId) await provider.interruptTurn(worker.threadId, worker.turnId)
              }).catch(() => undefined)
            }}>
            <Square className="h-3 w-3" strokeWidth={1.9} />
          </SidebarIconButton>
        </span> : null}
        </div>
      </div>
    })}
    {workers.length > INITIAL_WORKERS ? <div className="flex flex-wrap items-center justify-between gap-x-1 pl-8 pr-2">
      <SidebarProjectExpansionControl nextThreadCount={nextCount} canLoadMore={false} loading={false}
        canCollapse={limit > INITIAL_WORKERS} onShowMore={showMore} onLoadMore={showMore}
        onCollapse={() => setLimit(INITIAL_WORKERS)} t={t} />
      {failed > 0 ? <span className="text-[11.5px] text-ds-status-danger">{t('dispatchIntent.group.failed', { count: failed })}</span> : null}
    </div> : null}
  </div>
}
