import { trackProduct } from '../../product-analytics/client'
import { noteAnalyticsRoomRendered } from '../../product-analytics/presentation'
import { RoomPopover } from './RoomPopover'
import { useLayoutEffect, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  Copy,
  MoreHorizontal,
  Pin,
  Radar,
  Reply,
  Webhook
} from 'lucide-react'
import { KubaiBellRing as BellRing, KubaiMoon as Moon, KubaiSun as Sun } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { Room, RoomContentReference, RoomMember, RoomMessage, RoomTask } from '@shared/rooms-api'
import { RoomAvatar } from './RoomAvatar'
import { RoomEmojiPicker } from './RoomEmojiPicker'
import { RoomMessageBody } from './RoomMessageBody'
import { RoomMessageRunButton } from './RoomMessageRunButton'
import { RoomMessageInteractions } from './RoomMessageInteractions'
import { RoomProposalCard } from './RoomProposalCard'
import { RoomAppConnectionCard } from './RoomAppConnectionCard'
import { RoomPatrolProposal, RoomPatrolEvent } from './RoomGitHubPatrol'
import { RoomWorkbenchTaskCard } from './RoomWorkbenchTaskCard'
import { roomPath, roomRequestId, roomsRequest } from './rooms-client'
import { useFocusModeStore } from '../../store/focus-mode-store'
import { RoomTurnClock, RoomTurnResult, RoomTurnTrail } from './RoomTurnParts'
import { RoomTurnMemoryPill } from './RoomTurnMemoryPill'
import type { RoomTurnPosition } from './room-turn-steps'
import './rooms-reminders.css'
import './rooms-polish.css'
import { noteRoomMessageRendered } from './room-im-response-metrics'

function classifyReminderNote(body: string): {
  kind: 'trigger' | 'patrol' | 'routine' | 'reminder'
  tag?: string
  text: string
} {
  const extMatch = /^\[外部事件触发\s*·\s*([^\]]+)\]\s*([\s\S]*)$/.exec(body)
    ?? /^只读巡视（([^）]+)）：\s*([\s\S]*)$/.exec(body)
  if (extMatch) {
    return { kind: 'trigger', tag: extMatch[1].trim(), text: extMatch[2].trim() || body }
  }
  const patrolMatch = /^只读巡视：\s*([\s\S]*)$/.exec(body)
  if (patrolMatch) {
    return { kind: 'patrol', text: patrolMatch[1].trim() || body }
  }
  const routineMatch = /^\[(早间简报|阶段巡视|晚间复盘)\]\s*([\s\S]*)$/.exec(body)
  if (routineMatch) {
    return { kind: 'routine', tag: routineMatch[1].trim(), text: routineMatch[2].trim() || body }
  }
  return { kind: 'reminder', text: body }
}

const roles = {
  coordinator: 'roomsCoordinator',
  developer: 'roomsDeveloper',
  reviewer: 'roomsReviewer',
  diagnostician: 'roomsDiagnostician'
} as const

export function RoomMessageRow({
  message,
  room,
  idPrefix = 'room-message',
  member,
  task,
  referencedMessage,
  onReply,
  onThread,
  onPin,
  onTask,
  onViewReply,
  onMember,
  onRun,
  openRunId,
  onHandoff,
  onOpenContent,
  onOpenMemory,
  continuation = false,
  turn
}: {
  message: RoomMessage
  room?: Room
  idPrefix?: string
  member?: RoomMember
  task?: RoomTask
  referencedMessage?: RoomMessage
  onReply: (message: RoomMessage) => void
  onThread?: (message: RoomMessage) => void
  onPin: (message: RoomMessage) => void | Promise<boolean>
  onTask: (id: string) => void
  onViewReply: (id: string) => void
  onMember?: (id: string, rootRequestId?: string) => void
  onRun?: (id: string) => void
  openRunId?: string
  onHandoff?: (id: string) => void
  onOpenContent?: (reference: RoomContentReference, messageId?: string) => void
  onOpenMemory?: () => void
  continuation?: boolean
  /** Private chat only: this Agent message's place in its turn. */
  turn?: RoomTurnPosition
}) {
  const { t } = useTranslation('common')
  const focusMode = useFocusModeStore((state) => state.enabled)
  useLayoutEffect(() => { noteRoomMessageRendered(message); noteAnalyticsRoomRendered(message) }, [message])
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [reactBusy, setReactBusy] = useState(false)
  const [pinBusy, setPinBusy] = useState(false), [pinned, setPinned] = useState(false)
  const pin = async () => {
    if (pinBusy) return
    setPinBusy(true); setCopyError('')
    try { if (await onPin(message) === true) setPinned(true) }
    catch (cause) { setCopyError(String(cause)) }
    finally { setPinBusy(false) }
  }
  const system = message.authorKind === 'system'
  // The avatar opens the author's member card; focus mode hides the avatar, so
  // the name keeps that entry instead of leaving the row without one.
  const authorId = message.authorMemberId && member && !member.removedAt ? message.authorMemberId : undefined
  const openAuthor = authorId && onMember ? () => onMember(authorId, message.rootRequestId) : undefined
  const progressPrefix = message.taskId ? `progress-${message.taskId}-` : ''
  const legacyTaskProgress = Boolean(message.taskId &&
    message.id.startsWith(progressPrefix) &&
    /^(0|[1-9]\d*)$/.test(message.id.slice(progressPrefix.length)))
  const canInspectRun = Boolean(message.originRunId ||
    (message.authorKind === 'member' && !message.handoffId && (!message.taskId || legacyTaskProgress)))
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.body)
      if (message.authorKind === 'member') trackProduct({ name: 'result_action', properties: { mode: 'room', action: 'copy' } })
      setCopied(true)
      setCopyError('')
    } catch (cause) {
      setCopyError(String(cause))
    }
  }
  const sendReaction = async (emoji: string) => {
    if (!room) return
    setReactBusy(true)
    try {
      await roomsRequest(`${roomPath(room.id)}/messages/${encodeURIComponent(message.id)}/reactions`, 'PUT',
        { clientRequestId: roomRequestId(), emoji, active: true })
    } catch (cause) {
      setCopyError(String(cause))
    } finally {
      setReactBusy(false)
    }
  }
  return (
    <article
      id={idPrefix + '-' + message.id}
      data-room-message-id={message.id}
      tabIndex={0}
      onContextMenu={(event) => {
        event.preventDefault()
        event.currentTarget.querySelector<HTMLButtonElement>('.rooms-message-more')?.click()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
          event.preventDefault()
          event.currentTarget.querySelector<HTMLButtonElement>('.rooms-message-more')?.click()
        }
      }}
      className={`rooms-message-row rooms-message-${message.authorKind}${continuation ? ' rooms-message-continuation' : ''}`}
    >
      {continuation ? <span className="rooms-message-avatar-spacer" aria-hidden="true" /> : !system ? (
        <RoomAvatar
          member={member}
          id={message.authorMemberId ?? message.authorKind}
          label={message.authorLabelSnapshot}
          onClick={openAuthor}
        />
      ) : null}
      <div className="rooms-message-content">
        <div className="rooms-message-meta">
          {focusMode && !continuation && openAuthor ? (
            <button type="button" className="rooms-message-author" onClick={openAuthor}>
              {message.authorLabelSnapshot}
            </button>
          ) : (
            <strong>{message.authorLabelSnapshot}</strong>
          )}
          {member && !system ? (
            <span className="rooms-message-role">{member.agentTitle || t(roles[member.role])}</span>
          ) : null}
          <time
            dateTime={message.createdAt}
            title={new Date(message.createdAt).toLocaleString()}
          >
            {new Date(message.createdAt).toLocaleTimeString([], {
              hourCycle: 'h23',
              hour: '2-digit',
              minute: '2-digit'
            })}
          </time>
          {turn?.first ? <RoomTurnClock roomId={message.roomId} runId={turn.runId} /> : null}
        </div>
        {turn ? <RoomTurnTrail roomId={message.roomId} runId={turn.runId} since={turn.since} until={message.createdAt} /> : null}
        <div
          className={`rooms-message-bubble${message.attachmentIds.length ? ' rooms-message-wide' : ''}`}
        >
          {message.replyToMessageId ? (
            <button
              type="button"
              className="rooms-message-reference"
              onClick={() => onViewReply(message.replyToMessageId!)}
              aria-label={t('roomsViewReply')}
            >
              <Reply size={13} aria-hidden="true" />
              <span>
                <strong>
                  {referencedMessage?.authorLabelSnapshot ??
                    t('roomsReferencedMessage')}
                </strong>
                <span>
                  {referencedMessage?.body.replace(/\s+/g, ' ').slice(0, 160) ||
                    t('roomsViewReply')}
                </span>
              </span>
            </button>
          ) : null}
          {message.presentationKind !== 'poll' && message.presentationKind !== 'reminder' && message.presentationKind !== 'app_connection' && (message.presentationKind !== 'workbench_task' || !room) && (message.presentationKind !== 'proposal' || !room) ? <RoomMessageBody
            room={room}
            publicMessage={message.status !== 'streaming'}
            messageId={message.id}
            references={message.references}
            onOpenContent={onOpenContent}
            onMember={onMember ? (id) => onMember(id, message.rootRequestId) : undefined}
            body={message.body}
            collapsible={message.authorKind === 'member' && message.status !== 'streaming'}
            attachmentIds={message.attachmentIds}
          /> : null}
          {message.presentationKind === 'reminder' ? (() => {
            const badge = classifyReminderNote(message.body)
            const Icon = badge.kind === 'trigger' ? Webhook
              : badge.kind === 'patrol' ? Radar
                : badge.tag === '早间简报' ? Sun
                  : badge.tag === '晚间复盘' ? Moon
                    : badge.kind === 'routine' ? Radar
                      : BellRing
            const title = badge.kind === 'trigger'
              ? t('roomsInboundTriggerBadge', { source: badge.tag })
              : badge.kind === 'patrol'
                ? t('roomsPatrolMessageBadge')
                : badge.kind === 'routine'
                  ? badge.tag!
                  : t('roomsReminderFired')
            return <div className={`rooms-reminder-fired is-${badge.kind}`} role="note" aria-label={title}>
              <Icon size={15} aria-hidden="true" />
              <div>
                <strong>{title}</strong>
                <p>{badge.text}</p>
              </div>
            </div>
          })() : null}
          {room && message.presentationKind === 'proposal' ? <RoomProposalCard room={room} message={message} /> : null}
          {room && message.presentationKind === 'app_connection' ? <RoomAppConnectionCard message={message} /> : null}
          {room && message.presentationKind === 'github_patrol' ? <RoomPatrolProposal message={message} /> : null}
          {room && message.presentationKind === 'github_patrol_event' ? <RoomPatrolEvent room={room} message={message} /> : null}
          {room && message.presentationKind === 'workbench_task' ? <RoomWorkbenchTaskCard room={room} message={message} /> : null}
          {room ? <RoomMessageInteractions room={room} message={message} onMember={onMember ? (id) => onMember(id, message.rootRequestId) : undefined} /> : null}
        </div>
        <div className="rooms-message-footer">
          {message.handoffId && onHandoff ? <button type="button" className="rooms-run-link" onClick={() => onHandoff(message.handoffId!)}>{t('agentsViewHandoff')}</button> : null}
          {message.replyCount ? <button type="button" className="rooms-reply-count" onClick={() => (onThread ?? onReply)(message)}><Reply size={13} />{t('roomsReplyCount', { count: message.replyCount })}</button> : null}
          {message.taskId ? (
            <button
              type="button"
              className="rooms-message-task"
              onClick={() => onTask(message.taskId!)}
            >
              <ArrowUpRight size={13} aria-hidden="true" />
              <span>{task?.title ?? t('roomsDetails')}</span>
            </button>
          ) : null}
          {continuation ? <time className="rooms-message-continuation-time" dateTime={message.createdAt}
            title={new Date(message.createdAt).toLocaleString()}>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</time> : null}
          <div className="rooms-message-actions" role="toolbar" aria-label={t('roomsMoreActions')}>
            {room ? <RoomEmojiPicker reactions disabled={reactBusy || Boolean(room.archivedAt)} onChoose={(emoji) => void sendReaction(emoji)} /> : null}
            <button
              type="button"
              disabled={room?.conversationKind === 'agent_agent'}
              title={t('roomsReply')}
              aria-label={t('roomsReply')}
              onClick={() => onReply(message)}
            >
              <Reply size={14} />
            </button>
            <button
              type="button"
              title={t(copied ? 'roomsCopiedMessage' : 'roomsCopyMessage')}
              aria-label={t(copied ? 'roomsCopiedMessage' : 'roomsCopyMessage')}
              onClick={() => void copy()}
              onBlur={() => setCopied(false)}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
            <RoomPopover label={t('roomsMoreActions')} trigger={<MoreHorizontal size={14} />} className="rooms-message-more" align="end" width={230}>
              {(close) => <div className="rooms-menu-list">
                {onThread ? <button type="button" onClick={() => { close(); onThread(message) }}><Reply size={15} />{t('roomsOpenDiscussionThread')}</button> : null}
                <button type="button" disabled={pinBusy || pinned} onClick={() => { close(); void pin() }}><Pin size={15} />{t(pinned ? 'roomsPinnedAsRule' : 'roomsPinMessage')}</button>
                {onRun && canInspectRun ? <RoomMessageRunButton message={message} onRun={(id) => { close(); onRun(id) }} /> : null}
              </div>}
            </RoomPopover>
          </div>
        </div>
        {turn?.last ? <>
          <RoomTurnTrail roomId={message.roomId} runId={turn.runId} since={message.createdAt} />
          <RoomTurnResult roomId={message.roomId} runId={turn.runId} openRunId={openRunId} onRun={onRun} />
          <RoomTurnMemoryPill roomId={message.roomId} runId={turn.runId}
            agentId={room?.members[0]?.participantAgentId} onOpenMemory={onOpenMemory} />
        </> : null}
        {pinned ? <p role="status" className="rooms-message-feedback">{t('roomsPinnedAsRule')}</p> : null}
        {copyError ? (
          <p role="alert" className="rooms-message-error">
            {copyError}
          </p>
        ) : null}
      </div>
    </article>
  )
}
