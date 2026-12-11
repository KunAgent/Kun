import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { AlarmClock, ChevronDown, ChevronRight, Loader2, ShieldAlert } from 'lucide-react'
import { KubaiClock as Clock, KubaiSparkles as Sparkles } from '../icons/kubai-main-icons'
import type { RoomSidebarWorkbenchTask } from '@shared/rooms-api'
import { openAgentConversationRoom } from '../rooms/agent-chat-navigation'
import { openWorkbenchThread } from '../rooms/workbench-navigation'

const ATTENTION_STATUSES = new Set(['needs_attention', 'awaiting_confirmation', 'plan_ready', 'recovery_required'])

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return ''
  return new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function taskNeedsAttention(task: RoomSidebarWorkbenchTask, nowMs: number): boolean {
  if (!ATTENTION_STATUSES.has(task.status)) return false
  if (task.snoozedUntil && Date.parse(task.snoozedUntil) > nowMs) return false
  return true
}

function taskStatusLabel(task: RoomSidebarWorkbenchTask, nowMs: number, t: (key: string) => string): string {
  if (task.snoozedUntil && Date.parse(task.snoozedUntil) > nowMs) return t('roomsSidebarTaskSnoozed')
  if (task.status === 'needs_attention' || task.status === 'recovery_required') return t('roomsSidebarTaskNeedsYou')
  if (task.status === 'awaiting_confirmation') return t('roomsSidebarTaskConfirm')
  if (task.status === 'plan_ready') return t('roomsSidebarTaskPlanReady')
  if (task.status === 'waiting') {
    const time = formatShortTime(task.waitUntil)
    return time ? `${t('roomsSidebarTaskWaiting')} ${time}` : t('roomsSidebarTaskWaiting')
  }
  return t('roomsSidebarTaskRunning')
}

function taskTone(task: RoomSidebarWorkbenchTask, nowMs: number): 'attention' | 'running' | 'waiting' | 'snoozed' {
  if (task.snoozedUntil && Date.parse(task.snoozedUntil) > nowMs) return 'snoozed'
  if (ATTENTION_STATUSES.has(task.status)) return 'attention'
  if (task.status === 'waiting') return 'waiting'
  return 'running'
}

/**
 * Orca-inspired collapsible Chat Tree showing derived Code/Work tasks directly
 * beneath the parent Agent conversation in the sidebar.
 */
export function SidebarAgentChatTree({
  roomId,
  tasks,
  parentSelected,
  disabled
}: {
  roomId: string
  tasks: readonly RoomSidebarWorkbenchTask[]
  parentSelected: boolean
  disabled: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
  const nowMs = Date.now()
  const hasAttention = tasks.some((task) => taskNeedsAttention(task, nowMs))
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null)
  const expanded = manualExpanded ?? (parentSelected || hasAttention)

  if (!tasks.length) return null

  const openTask = (task: RoomSidebarWorkbenchTask): void => {
    if (task.threadId && task.surface === 'code' && ['running', 'queued', 'needs_attention', 'waiting', 'recovery_required'].includes(task.status)) {
      void openWorkbenchThread(task.threadId).then((opened) => {
        if (!opened) openAgentConversationRoom(roomId, task.messageId ? { messageId: task.messageId } : undefined)
      })
      return
    }
    openAgentConversationRoom(roomId, task.messageId ? { messageId: task.messageId } : undefined)
  }

  return (
    <div className="sidebar-agent-chat-tree" data-expanded={expanded || undefined}>
      <button
        type="button"
        className="sidebar-agent-chat-tree-toggle"
        aria-expanded={expanded}
        aria-label={t('roomsSidebarTasksToggle', { count: tasks.length })}
        disabled={disabled}
        onClick={() => setManualExpanded(!expanded)}
      >
        {expanded ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
        <span>{t('roomsWorkbenchActive', { count: tasks.length })}</span>
      </button>
      {expanded ? (
        <ul className="sidebar-agent-chat-tree-list" role="list">
          {tasks.map((task) => {
            const tone = taskTone(task, nowMs)
            const badge = taskStatusLabel(task, nowMs, t)
            return (
              <li key={task.id}>
                <button
                  type="button"
                  className="sidebar-agent-chat-tree-row"
                  data-tone={tone}
                  data-status={task.status}
                  disabled={disabled}
                  title={task.attentionSummary ? `${task.title} — ${task.attentionSummary}` : task.title}
                  onClick={() => openTask(task)}
                >
                  <span className="sidebar-agent-chat-tree-icon" aria-hidden="true">
                    {tone === 'attention' ? <ShieldAlert size={12} /> :
                      tone === 'snoozed' ? <AlarmClock size={12} /> :
                        tone === 'waiting' ? <Clock size={12} /> :
                          task.status === 'plan_ready' ? <Sparkles size={12} /> :
                            <Loader2 size={12} className="animate-spin" />}
                  </span>
                  <span className="sidebar-agent-chat-tree-title">{task.title}</span>
                  <span className="sidebar-agent-chat-tree-badge">{badge}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
