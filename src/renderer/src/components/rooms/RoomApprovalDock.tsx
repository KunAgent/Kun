import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, ShieldAlert } from 'lucide-react'
import type { Room, RoomTask } from '@shared/rooms-api'
import type { RoomApprovalView } from '@shared/room-approval-presentation'
import { RoomApprovalCard } from './RoomApprovalCard'
import { roomsClient } from './rooms-client'
import { subscribeRoomEvents } from './useRoomEvents'
import './rooms-approval-dock.css'

type GroupApprovalEntry = {
  taskId: string
  taskTitle: string
  memberName: string
  approval: RoomApprovalView
}

/**
 * Sticky approval & confirmation dock anchored above the composer.
 * Consolidates pending direct approvals and group task approvals so they never
 * scroll out of view. Handed-off tasks have their own tray.
 */
export function RoomApprovalDock({
  room,
  privateChat,
  directApprovals,
  tasks,
  onUpdated
}: {
  room: Room
  privateChat: boolean
  directApprovals: readonly RoomApprovalView[]
  tasks: readonly RoomTask[]
  onUpdated: () => Promise<void>
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [collapsed, setCollapsed] = useState(false)
  const [groupApprovals, setGroupApprovals] = useState<GroupApprovalEntry[]>([])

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

  const totalCount = privateChat ? directApprovals.length : groupApprovals.length
  if (totalCount === 0) return null

  const handleUpdated = async (): Promise<void> => {
    await Promise.all([onUpdated(), refreshGroupApprovals()])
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
        </div>
      ) : null}
    </section>
  )
}
