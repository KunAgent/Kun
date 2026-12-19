import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ApprovalPolicy, ApprovalReviewer, SandboxMode } from '@shared/app-settings'
import { ListExitRow } from '../sidebar/ListExitRow'
import { useListExitMotion } from '../sidebar/use-list-exit-motion'
import { QueueCaption, QueueExpander, QueuePausedCaption } from './FloatingComposerQueueParts'
import { QueuedMessageRow, type QueueRowActionKind } from './composer-queue-row'
import {
  queuedMessageRowState,
  visibleQueuedMessages,
  type QueueGuidanceTarget
} from './composer-queue-row-state'
import { useQueuedMessageReorder, type QueueDropPosition } from './composer-queue-reorder'
import { ScheduledSendRescheduleDialog, type ScheduledSendSelection } from './ScheduledSendPopover'
import css from './FloatingComposerQueuedMessages.module.css'

export { canGuideQueuedComposerMessage } from './composer-queue-row-state'

/** Rows shown before the "n more" disclosure folds the rest away. */
export const QUEUE_COLLAPSED_ROW_LIMIT = 3

export type QueuedComposerMessage = {
  id: string
  text: string
  deliveryState?: 'pending' | 'paused' | 'starting' | 'in_flight' | 'failed'
  editIntent?: 'cancelling' | 'restoring'
  steeringRequest?: { operationId: string; turnId: string }
  deliveryTurnId?: string
  deliveryUserMessageItemId?: string
  waitForRuntimeAdmission?: boolean
  displayText?: string
  errorCode?: string
  errorMessage?: string
  guidanceEligible?: boolean
  mode?: string
  agentSurface?: 'code' | 'write' | 'design'
  model?: string
  reasoningEffort?: string
  approvalPolicy?: ApprovalPolicy
  sandboxMode?: SandboxMode
  approvalReviewer?: ApprovalReviewer
  attachmentIds?: readonly string[]
  attachments?: readonly { name?: string; kind?: 'image' | 'document' }[]
  fileReferences?: readonly unknown[]
  composerContexts?: readonly unknown[]
  subagentResume?: unknown
  messageSource?: unknown
  guiPlan?: unknown
  guiDesignCanvas?: boolean
  guiDesignMode?: boolean
  guiDesignArtifact?: unknown
  designProfile?: unknown
  designDocumentTarget?: unknown
  designImagePlacementTarget?: unknown
  writeContext?: unknown
  composerRestoreBlockReason?: import('../../store/queued-message-edit').QueueEditBlockReason
  composerRestoreEligible?: boolean
  scheduledFor?: string
  scheduleTimeZone?: string
  scheduleMissedPolicy?: 'pause' | 'send_immediately'
  scheduleMissedAt?: string
}

type Props = {
  messages: QueuedComposerMessage[]
  running?: boolean
  /** turn/graph: guidance joins the run; deferred: after its current step; unsupported: next turn only. */
  guidanceTarget?: QueueGuidanceTarget
  onRemove: (id: string) => void
  onGuide?: (id: string) => void | Promise<unknown>
  onSendScheduledNow?: (id: string) => void | Promise<unknown>
  onReschedule?: (id: string, input: ScheduledSendSelection) => void | Promise<unknown>
  onRestoreToComposer?: (id: string) => boolean | void | Promise<boolean | void>
  onReorder?: (id: string, targetId: string, position: QueueDropPosition) => void
  /** Resume a queue parked by an interrupt; shown on the paused caption. */
  onResume?: () => void | Promise<unknown>
}

/**
 * The queue section at the bottom of the composer activity tray, right above
 * the input. The tray owns the surface and the hairline above; this renders
 * the caption (or the paused notice), the rows, and an "n more" disclosure
 * once more than three messages wait.
 */
export function FloatingComposerQueuedMessages({
  messages,
  running = false,
  guidanceTarget = 'turn',
  onRemove,
  onGuide,
  onSendScheduledNow,
  onReschedule,
  onRestoreToComposer,
  onReorder,
  onResume
}: Props): ReactElement | null {
  const { t } = useTranslation('common')
  const queue = useMemo(() => visibleQueuedMessages(messages), [messages])
  const [collapsed, setCollapsed] = useState(true)
  const [busy, setBusy] = useState<{ id: string; kind: QueueRowActionKind } | null>(null)
  const [resuming, setResuming] = useState(false)
  const [rescheduleTargetId, setRescheduleTargetId] = useState<string | null>(null)
  const [rescheduling, setRescheduling] = useState(false)
  const rowExits = useListExitMotion<QueuedComposerMessage>((message) => message.id)
  const listId = useId()
  const reorderHintId = useId()
  const interactionActive = busy !== null || rescheduling
  const reorderEnabled = Boolean(onReorder && queue.length > 1 && !interactionActive &&
    !queue.some((message) => message.editIntent || message.deliveryState === 'starting' || Boolean(message.scheduledFor)))
  const reorder = useQueuedMessageReorder({
    queue,
    enabled: reorderEnabled,
    busy: interactionActive,
    onReorder,
    onRevealIndex: (index) => {
      if (index >= QUEUE_COLLAPSED_ROW_LIMIT) setCollapsed(false)
    },
    t
  })

  useEffect(() => {
    if (queue.length === 0) setCollapsed(true)
  }, [queue])

  const pausedCount = queue.filter((message) => !message.scheduledFor && message.deliveryState === 'paused' && !message.editIntent).length
  const scheduledCount = queue.filter((message) => Boolean(message.scheduledFor)).length
  const rescheduleTarget = rescheduleTargetId
    ? queue.find((message) => message.id === rescheduleTargetId) ?? null
    : null
  const showPausedCaption = pausedCount > 0
  const foldable = queue.length > QUEUE_COLLAPSED_ROW_LIMIT
  const expanded = !foldable || !collapsed
  const rows = expanded ? queue : queue.slice(0, QUEUE_COLLAPSED_ROW_LIMIT)
  const renderedRows = rowExits.merge('composer-queue', rows)
  if (renderedRows.length === 0) return null
  const queueTitle = t('queuedMessagesTitle', { count: queue.length })

  const runAction = (id: string, kind: QueueRowActionKind): void => {
    if (busy || rescheduling) return
    const action = kind === 'guide'
      ? () => onGuide?.(id)
      : kind === 'send-now'
        ? () => onSendScheduledNow?.(id)
        : kind === 'edit'
          ? () => onRestoreToComposer?.(id)
          : () => onRemove(id)
    setBusy({ id, kind })
    rowExits.hold(id)
    void Promise.resolve()
      .then(action)
      .then(
        (result) => {
          if ((kind === 'edit' || kind === 'guide' || kind === 'send-now') && result === false) rowExits.cancel(id)
          else rowExits.commit(id)
        },
        () => { rowExits.cancel(id) }
      )
      .finally(() => setBusy(null))
  }

  const resume = (): void => {
    if (!onResume || busy || resuming) return
    setResuming(true)
    void Promise.resolve()
      .then(onResume)
      .catch(() => undefined)
      .finally(() => setResuming(false))
  }

  return (
    <div
      className={css.dock}
      data-composer-stack-item="queue"
      data-composer-queue
      data-queue-dock
      data-queued-message-count={queue.length}
      data-busy-message-id={busy?.id}
      data-queue-paused={showPausedCaption || undefined}
      data-queue-reorder-enabled={reorderEnabled || undefined}
    >
      {showPausedCaption ? (
        <QueuePausedCaption
          count={pausedCount}
          running={running}
          busy={resuming || interactionActive}
          onResume={onResume ? resume : undefined}
        />
      ) : (
        <QueueCaption
          count={queue.length}
          scheduledCount={scheduledCount}
          running={running}
          confirming={queue.some((message) => message.deliveryState === 'starting')}
          showDragHint={reorderEnabled}
        />
      )}

      <span id={reorderHintId} className={css.assistiveText}>
        {t('queuedMessageReorder')}
      </span>
      <span className={css.assistiveText} role="status" aria-live="polite" aria-atomic="true">
        {reorder.announcement}
      </span>

      <ul
        id={listId}
        className={css.list}
        aria-label={queueTitle}
        data-queue-expanded={expanded || undefined}
      >
        {renderedRows.map(({ item: message, exiting }, index) => (
          <ListExitRow key={message.id} as="li" exiting={exiting}>
            <QueuedMessageRow
              message={message}
              index={index}
              count={queue.length}
              first={!exiting && index === 0}
              state={queuedMessageRowState(message, {
                running,
                guidanceTarget,
                pausedCaptionShown: showPausedCaption,
                hasGuide: Boolean(onGuide),
                hasRestore: Boolean(onRestoreToComposer)
              }, t)}
              pausedCaptionShown={showPausedCaption}
              reorderEnabled={reorderEnabled && !exiting}
              reorderHintId={reorderHintId}
              reorder={reorder}
              busy={busy}
              hasGuide={Boolean(onGuide)}
              hasRestore={Boolean(onRestoreToComposer)}
              hasSendNow={Boolean(onSendScheduledNow)}
              onReschedule={onReschedule ? (id) => setRescheduleTargetId(id) : undefined}
              exiting={exiting}
              onAction={runAction}
              t={t}
            />
          </ListExitRow>
        ))}
      </ul>

      {foldable ? (
        <QueueExpander
          hiddenCount={queue.length - QUEUE_COLLAPSED_ROW_LIMIT}
          expanded={expanded}
          disabled={interactionActive}
          controls={listId}
          onToggle={() => setCollapsed((value) => !value)}
        />
      ) : null}

      <ScheduledSendRescheduleDialog
        open={Boolean(rescheduleTarget && onReschedule)}
        initialScheduledFor={rescheduleTarget?.scheduledFor}
        initialMissedPolicy={rescheduleTarget?.scheduleMissedPolicy}
        approvalPolicy={rescheduleTarget?.approvalPolicy}
        busy={rescheduling}
        onClose={() => {
          if (!rescheduling) setRescheduleTargetId(null)
        }}
        onConfirm={(selection) => {
          if (!rescheduleTarget || !onReschedule || rescheduling) return
          setRescheduling(true)
          void Promise.resolve()
            .then(() => onReschedule(rescheduleTarget.id, selection))
            .finally(() => {
              setRescheduling(false)
              setRescheduleTargetId(null)
            })
        }}
      />
    </div>
  )
}

