import type { TFunction } from 'i18next'
import { KubaiPanelRight as PanelRightOpen } from '../icons/kubai-main-icons'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDirectActivity, Room } from '@shared/rooms-api'
import { RoomAvatar } from './RoomAvatar'
import { roomWaitingReceipt } from './room-receipt-helpers'
import { isToolStep, stepGroup, type RoomToolStep } from './room-turn-steps'
import { useRoomRunSteps } from './useRoomRunSteps'
import './rooms-experience.css'

type DirectData = Pick<AgentDirectActivity, 'active' | 'approvals' | 'userInputs' | 'activity'> | null | undefined

export function directActivityLabelKey(data: DirectData, awaiting: boolean): string | null {
  const active = data?.active
  if (!active) return awaiting ? 'directQueued' : null
  if (data.approvals.length) return 'roomsState_needs_approval'
  if (data.userInputs.length) return 'roomsState_needs_input'
  if (active.status === 'pending') return 'directQueued'
  if (active.status === 'recovery_required') return 'directReconciling'
  if (active.status === 'stopping') return 'directStopping'
  if (active.steer) return 'directSteered'
  if (data.activity?.kind === 'reading') return 'directReading'
  if (data.activity?.kind === 'searching') return 'directSearching'
  if (data.activity?.kind === 'command') return 'directRunningCommand'
  if (data.activity?.kind === 'waiting_model') return 'directWaitingModel'
  return 'directResponding'
}

export function groupActivity(room: Room, typingIds: string[], waitingIds: string[], awaiting: boolean, t: TFunction):
  { memberId?: string; label: string } | null {
  const name = (id: string) => room.members.find((member) => member.id === id)?.displayName ?? id
  if (typingIds.length) {
    const names = typingIds.slice(0, 2).map(name).join(t('roomsTyping_sep'))
    const more = typingIds.length > 2 ? t('roomsTyping_and') + t('roomsTyping_nMore', { count: typingIds.length - 2 }) : ''
    return { memberId: typingIds[0], label: names + more + t(typingIds.length > 1 ? 'roomsTyping_are' : 'roomsTyping_is') }
  }
  if (!awaiting) return null
  if (waitingIds.length) return { memberId: waitingIds[0], label: roomWaitingReceipt(t, waitingIds.map(name)) }
  return { label: t('roomsReceipt_fallback') }
}

function shortStepSubject(step: RoomToolStep): string {
  const raw = (step.target ?? step.label ?? step.toolName).trim()
  if (!raw) return ''
  if (stepGroup(step) === 'edit' || stepGroup(step) === 'read') {
    const parts = raw.replaceAll('\\', '/').split('/').filter(Boolean)
    if (parts.length > 2) return parts.slice(-2).join('/')
  }
  return raw
}

/**
 * Transient IM activity strip, separate from persisted RoomMessage records.
 * When `onSession` is provided, the entire strip acts as the toggle for the
 * right-hand Agent session inspector so progress and inspection stay bound to
 * the live reply instead of floating as a separate button.
 */
export function RoomAgentActivity({
  room,
  memberId,
  label,
  startedAt,
  runId,
  attached = false,
  latestRunMessageAt,
  onSession,
  sessionOpen = false
}: {
  room: Room
  memberId?: string
  label: string
  startedAt?: string
  runId?: string
  attached?: boolean
  latestRunMessageAt?: string
  onSession?: () => void
  sessionOpen?: boolean
}) {
  const { t } = useTranslation('common')
  const { data: stepsData } = useRoomRunSteps(room.id, runId)
  const effectiveStart = startedAt ?? stepsData?.run.startedAt
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!effectiveStart) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [effectiveStart])

  const toolSteps = useMemo(() => (stepsData?.steps ?? []).filter(isToolStep), [stepsData?.steps])
  const runningStep = useMemo(() => [...toolSteps].reverse().find((step) => step.status === 'running'), [toolSteps])
  const completedSteps = useMemo(
    () => toolSteps.filter((step) => step.status === 'done' || step.status === 'failed'),
    [toolSteps]
  )
  const detail = runningStep ? (runningStep.target ?? runningStep.label ?? '') : ''
  const heading = detail ? label.replace(/[….]+$/u, '') : label
  const elapsed = effectiveStart ? Math.max(0, Math.floor((now - Date.parse(effectiveStart)) / 1000)) : 0
  const elapsedText = elapsed >= 1 && Number.isFinite(elapsed)
    ? `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`
    : ''
  const metaParts: string[] = []
  if (toolSteps.length > 0) metaParts.push(t('directActivityStep', { count: toolSteps.length }))
  if (elapsedText) metaParts.push(elapsedText)

  // Avoid duplicating the live step list when RoomTurnTrail already expanded it right above.
  const latestMs = latestRunMessageAt ? Date.parse(latestRunMessageAt) : Number.NaN
  const hasTrailAbove = Boolean(
    attached &&
    Number.isFinite(latestMs) &&
    toolSteps.some((step) => Date.parse(step.startedAt) >= latestMs)
  )
  const recentDone = completedSteps.slice(-2)
  const earlierCount = Math.max(0, completedSteps.length - recentDone.length)
  const showTrail = !hasTrailAbove && recentDone.length > 0

  const member = room.members.find((item) => item.id === memberId)
    ?? room.members.find((item) => !item.removedAt && item.participantAgentId) ?? room.members[0]

  const content = (
    <>
      <span className="rooms-agent-activity-top" role="status" aria-live="polite">
        <span className="rooms-agent-activity-spinner" aria-hidden="true" />
        <span className="rooms-agent-activity-title">{heading}</span>
        {detail ? <span className="rooms-agent-activity-detail" title={detail}>{detail}</span> : null}
        {metaParts.length ? <span className="rooms-agent-activity-meta">{metaParts.join(' · ')}</span> : null}
        {onSession ? (
          <span className={'rooms-agent-activity-cta' + (sessionOpen ? ' is-active' : '')}>
            <PanelRightOpen size={13} aria-hidden="true" />
            <span>{t(sessionOpen ? 'directActivityViewing' : 'directActivityViewProcess')}</span>
          </span>
        ) : null}
      </span>
      {showTrail ? (
        <span className="rooms-agent-activity-trail" aria-hidden="true">
          {recentDone.map((step) => {
            const subject = shortStepSubject(step)
            return (
              <span key={step.id} className={`rooms-agent-activity-chip is-${step.status}`}>
                <span className="rooms-agent-activity-chip-mark">{step.status === 'failed' ? '✕' : '✓'}</span>
                <span className="rooms-agent-activity-chip-text">
                  {t(`directStepVerb_${stepGroup(step)}`)}
                  {subject ? ` ${subject}` : ''}
                </span>
              </span>
            )
          })}
          {earlierCount > 0 ? (
            <span className="rooms-agent-activity-chip is-more">
              {t('directActivityEarlier', { count: earlierCount })}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  )

  return (
    <div className={`rooms-agent-activity rooms-message-row rooms-message-member${attached ? ' is-attached' : ''}`}>
      {attached ? (
        <span className="rooms-message-avatar-spacer" aria-hidden="true" />
      ) : (
        <RoomAvatar member={member} id={member?.id ?? 'agent'} label={member?.displayName ?? ''} />
      )}
      <div className="rooms-message-content">
        {onSession ? (
          <button
            type="button"
            className={'rooms-agent-activity-card rooms-agent-activity-session' + (sessionOpen ? ' is-active' : '')}
            aria-pressed={sessionOpen}
            title={t('roomsViewAgentSession')}
            onClick={onSession}
          >
            {content}
          </button>
        ) : (
          <div className="rooms-agent-activity-card">
            {content}
          </div>
        )}
      </div>
    </div>
  )
}
