import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, ExternalLink, ShieldAlert } from 'lucide-react'
import type { Room, RoomTask, WorkbenchLinkEntry } from '@shared/rooms-api'
import type { RoomApprovalView } from '@shared/room-approval-presentation'
import { RoomApprovalCard } from './RoomApprovalCard'
import { roomsClient } from './rooms-client'
import { subscribeRoomEvents } from './useRoomEvents'
import { workbenchClient } from './workbench-client'
import { openWorkbenchLinkTarget, workbenchOpenTarget } from './workbench-navigation'
import './rooms-approval-dock.css'

const DOCK_WORKBENCH_STATUSES = ['needs_attention', 'awaiting_confirmation', 'plan_ready'] as const

type GroupApprovalEntry = {
  taskId: string
  taskTitle: string
  memberName: string
  approval: RoomApprovalView
}

/**
 * Sticky approval & confirmation dock anchored above the composer.
 * Consolidates pending direct approvals, group task approvals, and non-snoozed
 * workbench confirmations so high-priority gates never scroll out of view.
 */
export function RoomApprovalDock({
  room,
  privateChat,
  directApprovals,
  tasks,
  onUpdated,
  onJumpMessage
}: {
  room: Room
  privateChat: boolean
  directApprovals: readonly RoomApprovalView[]
  tasks: readonly RoomTask[]
  onUpdated: () => Promise<void>
  onJumpMessage: (messageId: string) => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [collapsed, setCollapsed] = useState(false)
  const [groupApprovals, setGroupApprovals] = useState<GroupApprovalEntry[]>([])
  const [workbenchItems, setWorkbenchItems] = useState<WorkbenchLinkEntry[]>([])

  const attentionTaskIds = useMemo(
    () => privateChat ? [] : tasks
      .filter((task) => task.status === 'needs_approval' || task.status === 'needs_input')
      .map((task) => task.id),
    [privateChat, tasks]
  )
  const attentionTaskKey = attentionTaskIds.join(',')

  const refreshGroupApprovals = useCallback(async (signal?: AbortSignal) => {
    if (privateChat || !attentionTaskIds.length) {
      setGroupApprovals([])
      return
    }
    const collected: GroupApprovalEntry[] = []
    await Promise.all(attentionTaskIds.slice(0, 8).map(async (taskId) => {
      try {
        const detail = await roomsClient.task(room.id, taskId, signal)
        if (signal?.aborted) return
        for (const approval of detail.approvals ?? []) {
          collected.push({
            taskId,
            taskTitle: detail.task.title,
            memberName: detail.task.memberSnapshot.displayName,
            approval
          })
        }
      } catch { /* ignore transient task detail errors */ }
    }))
    if (!signal?.aborted) setGroupApprovals(collected)
  }, [attentionTaskIds, privateChat, room.id])

  const refreshWorkbench = useCallback(async (signal?: AbortSignal) => {
    if (!privateChat) {
      setWorkbenchItems([])
      return
    }
    try {
      const page = await workbenchClient.list(room.id, DOCK_WORKBENCH_STATUSES, signal)
      if (signal?.aborted) return
      const now = Date.now()
      setWorkbenchItems(page.links.filter((link) =>
        link.kind !== 'watch' && !(link.snoozedUntil && Date.parse(link.snoozedUntil) > now)
      ))
    } catch {
      if (!signal?.aborted) setWorkbenchItems([])
    }
  }, [privateChat, room.id])

  useEffect(() => { setCollapsed(false) }, [room.id])

  useEffect(() => {
    const controller = new AbortController()
    void refreshGroupApprovals(controller.signal)
    if (privateChat) return () => controller.abort()
    const off = subscribeRoomEvents((event) => {
      if (event.roomId === room.id && /^(task\.|request\.|room\.)/.test(event.kind)) {
        void refreshGroupApprovals()
      }
    })
    return () => { controller.abort(); off() }
  }, [attentionTaskKey, privateChat, refreshGroupApprovals, room.id])

  useEffect(() => {
    const controller = new AbortController()
    void refreshWorkbench(controller.signal)
    if (!privateChat) return () => controller.abort()
    const off = subscribeRoomEvents((event) => {
      if (event.roomId === room.id && event.kind === 'workbench.link.updated') {
        void refreshWorkbench()
      }
    })
    return () => { controller.abort(); off() }
  }, [privateChat, refreshWorkbench, room.id])

  const totalCount = (privateChat ? directApprovals.length + workbenchItems.length : groupApprovals.length)
  if (totalCount === 0) return null

  const handleUpdated = async (): Promise<void> => {
    await Promise.all([onUpdated(), refreshGroupApprovals(), refreshWorkbench()])
  }

  return (
    <section className="room-approval-dock" aria-label={t('roomsApprovalDockTitle', { count: totalCount })}>
      <button
        type="button"
        className="room-approval-dock-header"
        aria-expanded={!collapsed}
        aria-label={t('roomsApprovalDockToggle')}
        onClick={() => setCollapsed((value) => !value)}
      >
        <span className="room-approval-dock-title">
          <ShieldAlert size={14} aria-hidden="true" />
          <strong>{t('roomsApprovalDockTitle', { count: totalCount })}</strong>
        </span>
        {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
      </button>
      {!collapsed ? (
        <div className="room-approval-dock-body">
          {privateChat ? directApprovals.map((approval) => (
            <RoomApprovalCard key={approval.id} approval={approval} onUpdated={handleUpdated} />
          )) : groupApprovals.map((entry) => (
            <div key={entry.approval.id} className="room-approval-dock-group-item">
              <p className="room-approval-dock-meta">{entry.memberName} · {entry.taskTitle}</p>
              <RoomApprovalCard approval={entry.approval} onUpdated={handleUpdated} />
            </div>
          ))}
          {privateChat ? workbenchItems.map((link) => {
            const target = workbenchOpenTarget(link)
            const openDirectly = Boolean(target && link.status === 'needs_attention')
            return (
              <div key={link.id} className="room-approval-dock-workbench" data-status={link.status}>
                <div className="room-approval-dock-workbench-copy">
                  <strong>{link.request.title}</strong>
                  <span>{t(`roomsWorkbenchStatus_${link.status}`)}{link.attention?.summary ? ` · ${link.attention.summary}` : ''}</span>
                </div>
                <button
                  type="button"
                  className="room-approval-dock-jump"
                  onClick={() => {
                    if (openDirectly) void openWorkbenchLinkTarget(link)
                    else if (link.messageId) onJumpMessage(link.messageId)
                  }}
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>{t('roomsApprovalDockJump')}</span>
                </button>
              </div>
            )
          }) : null}
        </div>
      ) : null}
    </section>
  )
}
