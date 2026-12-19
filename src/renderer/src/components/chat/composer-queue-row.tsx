import type { ReactElement } from 'react'
import { ArrowUpFromLine, CalendarClock, CircleAlert, Clock, GripVertical, Loader2, Send, Trash2 } from 'lucide-react'
import { KubaiRefresh as RotateCw, KubaiSquarePen as Pencil } from '../icons/kubai-main-icons'
import type { QueuedComposerMessage } from './FloatingComposerQueuedMessages'
import { QueuedMessageSummary } from './QueuedMessageSummary'
import { QueueRowMoreMenu, type QueueRowMenuItem } from './FloatingComposerQueueParts'
import {
  queuedComposerMessageDisplayText,
  queuedMessageStatus,
  queuedMessageSummary,
  type QueuedMessageRowState
} from './composer-queue-row-state'
import type { QueuedMessageReorder } from './composer-queue-reorder'
import { copyTextWithFeedback } from '../../lib/copy-text-with-feedback'
import css from './FloatingComposerQueuedMessages.module.css'

type Translate = (key: string, options?: Record<string, unknown>) => string

export type QueueRowActionKind = 'edit' | 'remove' | 'guide' | 'send-now'

/**
 * One queued message: grip (drag + keyboard reorder handle), the text on one
 * line, frozen-settings badges, attachments, delivery status, then the
 * actions. Actions always show on the first row and appear on hover or focus
 * for the others, laid over the trailing meta so the row never reflows.
 */
export function QueuedMessageRow({
  message,
  index,
  count,
  first,
  state,
  pausedCaptionShown,
  reorderEnabled,
  reorderHintId,
  reorder,
  busy,
  hasGuide,
  hasRestore,
  hasSendNow = false,
  onReschedule,
  exiting = false,
  onAction,
  t
}: {
  message: QueuedComposerMessage
  index: number
  count: number
  first: boolean
  state: QueuedMessageRowState
  pausedCaptionShown: boolean
  reorderEnabled: boolean
  reorderHintId: string
  reorder: QueuedMessageReorder
  /** The in-flight row action, if any (interlocks every row). */
  busy: { id: string; kind: QueueRowActionKind } | null
  hasGuide: boolean
  hasRestore: boolean
  hasSendNow?: boolean
  onReschedule?: (id: string) => void
  /** When exiting inside a <ListExitRow as="li">, render a <div> to keep <ul> > <li> valid. */
  exiting?: boolean
  onAction: (id: string, kind: QueueRowActionKind) => void
  t: Translate
}): ReactElement {
  const text = queuedComposerMessageDisplayText(message)
  const rowBusyKind = busy?.id === message.id ? busy.kind : null
  const interlocked = busy !== null
  const { dragState } = reorder
  const reorderLabel = t('queuedMessageReorderHandle', {
    index: index + 1,
    count,
    summary: queuedMessageSummary(message)
  })
  const menuItems: QueueRowMenuItem[] = [
    ...(reorderEnabled && index > 0 ? [{
      key: 'move-top' as const,
      label: t('queuedMessageMoveToTop'),
      onSelect: () => reorder.moveToTop(message.id)
    }] : []),
    {
      key: 'copy' as const,
      label: t('queuedMessageCopy'),
      onSelect: () => void copyTextWithFeedback(text, t)
    }
  ]

  const rowBody = (
    <>
      {state.scheduled ? (
        <span
          className={`${css.lead} ${state.missedSchedule ? css.leadWarning : css.leadScheduled}`}
          aria-hidden="true"
        >
          <CalendarClock size={14} strokeWidth={1.9} />
        </span>
      ) : reorderEnabled ? (
        <button
          type="button"
          className={css.grip}
          data-queued-message-drag-handle
          data-queued-message-drag-id={message.id}
          draggable
          aria-label={reorderLabel}
          aria-describedby={reorderHintId}
          title={reorderLabel}
          ref={(node) => reorder.registerHandle(message.id, node)}
          onKeyDown={(event) => reorder.onHandleKeyDown(event, message.id)}
          onDragStart={(event) => reorder.onHandleDragStart(event, message.id)}
          onDragEnd={reorder.onHandleDragEnd}
        >
          <GripVertical size={13} strokeWidth={1.7} aria-hidden="true" />
        </button>
      ) : count > 1 ? (
        <span className={`${css.grip} ${css.gripIdle}`} aria-hidden="true">
          <GripVertical size={13} strokeWidth={1.7} />
        </span>
      ) : state.failed ? (
        <span className={`${css.lead} ${css.leadFailed}`} aria-hidden="true">
          <CircleAlert size={14} strokeWidth={2} />
        </span>
      ) : null}

      <QueuedMessageSummary index={index} text={text} message={message}
        status={queuedMessageStatus(message, pausedCaptionShown, t)} />

      <span className={css.actions}>
        {state.scheduled && hasSendNow ? (
          <button
            type="button"
            className={css.nowAction}
            data-composer-send
            data-queued-message-action="send-now"
            aria-label={t('scheduledSend.sendNowLabel')}
            title={t('scheduledSend.sendNowHint')}
            disabled={interlocked || state.starting || Boolean(message.editIntent) || !message.deliveryTurnId}
            onClick={() => onAction(message.id, 'send-now')}
          >
            {rowBusyKind === 'send-now'
              ? <Loader2 className={css.spinner} size={12} aria-hidden="true" />
              : <Send size={12} strokeWidth={2.1} aria-hidden="true" />}
            <span>{t('scheduledSend.sendNow')}</span>
          </button>
        ) : null}
        {state.scheduled && onReschedule ? (
          <button
            type="button"
            className={css.iconAction}
            data-queued-message-action="reschedule"
            aria-label={t('scheduledSend.rescheduleAction')}
            title={t('scheduledSend.rescheduleAction')}
            disabled={interlocked || state.starting || Boolean(message.editIntent) || !message.deliveryTurnId}
            onClick={() => onReschedule(message.id)}
          >
            <Clock size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : null}
        {hasGuide ? (
          <button
            type="button"
            className={css.nowAction}
            data-composer-send
            data-queued-message-action="guide"
            aria-label={state.canGuide ? state.guideLabel : state.guideTitle}
            title={state.guideTitle}
            hidden={state.guideHidden}
            disabled={interlocked || !state.canGuide}
            onClick={() => onAction(message.id, 'guide')}
          >
            {rowBusyKind === 'guide'
              ? <Loader2 className={css.spinner} size={12} aria-hidden="true" />
              : state.recoverable
                ? <RotateCw size={12} strokeWidth={2} aria-hidden="true" />
                : <ArrowUpFromLine size={12} strokeWidth={2.2} aria-hidden="true" />}
            <span>{state.recoverable ? t('queuedMessageRetryShort') : t('composerQueue.now')}</span>
          </button>
        ) : null}
        {hasRestore ? (
          <button
            type="button"
            className={css.iconAction}
            data-queued-message-action="edit"
            aria-label={state.restoreLabel}
            title={state.restoreLabel}
            disabled={interlocked || !state.canRestore}
            onClick={() => onAction(message.id, 'edit')}
          >
            {rowBusyKind === 'edit'
              ? <Loader2 className={css.spinner} size={14} aria-hidden="true" />
              : <Pencil size={14} strokeWidth={1.8} aria-hidden="true" />}
          </button>
        ) : null}
        <button
          type="button"
          className={css.iconAction}
          data-queued-message-action="remove"
          aria-label={t('queuedMessageRemove')}
          title={t('queuedMessageRemove')}
          disabled={interlocked || state.removeBlocked}
          onClick={() => onAction(message.id, 'remove')}
        >
          {rowBusyKind === 'remove'
            ? <Loader2 className={css.spinner} size={14} aria-hidden="true" />
            : <Trash2 size={14} strokeWidth={1.8} aria-hidden="true" />}
        </button>
        <QueueRowMoreMenu
          label={t('queuedMessageMoreActions')}
          disabled={interlocked || exiting}
          items={menuItems}
        />
      </span>
    </>
  )

  if (exiting) {
    return (
      <div
        className={css.row}
        data-queued-message-id={message.id}
        data-delivery-state={message.deliveryState ?? 'pending'}
        data-first={first || undefined}
        data-plain={!reorderEnabled && count === 1 && !state.failed && !state.scheduled ? 'true' : undefined}
      >
        {rowBody}
      </div>
    )
  }

  return (
    <li
      className={css.row}
      data-queued-message-id={message.id}
      data-delivery-state={message.deliveryState ?? 'pending'}
      data-first={first || undefined}
      data-plain={!reorderEnabled && count === 1 && !state.failed && !state.scheduled ? 'true' : undefined}
      data-queue-dragging={dragState?.sourceId === message.id || undefined}
      data-drop-position={dragState?.targetId === message.id ? dragState.position : undefined}
      onDragOver={(event) => reorder.onRowDragOver(event, message.id)}
      onDragLeave={(event) => reorder.onRowDragLeave(event, message.id)}
      onDrop={(event) => reorder.onRowDrop(event, message.id)}
    >
      {rowBody}
    </li>
  )
}
