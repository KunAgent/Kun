import { useCallback, useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CalendarClock, Clock, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ApprovalPolicy } from '@shared/app-settings'
import type { ScheduleMissedPolicy } from '../../store/chat-store-types'
import { useComposerPickerPopover } from './use-composer-picker-popover'
import {
  SCHEDULED_SEND_MAX_AHEAD_MS,
  SCHEDULED_SEND_MIN_LEAD_MS,
  buildScheduledSendPresets,
  computeScheduledCountdown,
  dateFromLocalDateTimeInput,
  localTimeZone,
  toLocalDateTimeInputValue,
  validateScheduledSendDate,
  type ScheduledSendPresetId
} from './scheduled-send-presets'

export type ScheduledSendSelection = {
  scheduledFor: string
  scheduleTimeZone: string
  scheduleMissedPolicy: ScheduleMissedPolicy
}

const POPOVER_WIDTH = 316
const POPOVER_ESTIMATED_HEIGHT = 340

function approvalPolicyMayRequirePrompt(policy?: ApprovalPolicy): boolean {
  return policy === 'always' || policy === 'on-request' || policy === 'untrusted' || policy === 'suggest'
}

type PanelProps = {
  mode: 'create' | 'reschedule'
  initialScheduledFor?: string
  initialMissedPolicy?: ScheduleMissedPolicy
  approvalPolicy?: ApprovalPolicy
  busy?: boolean
  onCancel: () => void
  onConfirm: (selection: ScheduledSendSelection) => void
}

function ScheduledSendPanel({
  mode,
  initialScheduledFor,
  initialMissedPolicy = 'pause',
  approvalPolicy,
  busy = false,
  onCancel,
  onConfirm
}: PanelProps): ReactElement {
  const { t } = useTranslation('common')
  const now = useMemo(() => new Date(), [])
  const presets = useMemo(() => buildScheduledSendPresets(now), [now])
  const defaultInputValue = useMemo(() => {
    if (initialScheduledFor) {
      const parsed = new Date(initialScheduledFor)
      if (Number.isFinite(parsed.getTime()) && parsed.getTime() > now.getTime() + SCHEDULED_SEND_MIN_LEAD_MS) {
        return toLocalDateTimeInputValue(parsed)
      }
    }
    return toLocalDateTimeInputValue(presets[0]!.date)
  }, [initialScheduledFor, now, presets])

  const [dateTimeValue, setDateTimeValue] = useState(defaultInputValue)
  const [selectedPreset, setSelectedPreset] = useState<ScheduledSendPresetId | null>(
    initialScheduledFor ? null : '30m'
  )
  const [autoSendOnMissed, setAutoSendOnMissed] = useState(initialMissedPolicy === 'send_immediately')
  const timeZone = useMemo(() => localTimeZone(), [])
  const inputId = useId()

  const minValue = useMemo(
    () => toLocalDateTimeInputValue(new Date(now.getTime() + SCHEDULED_SEND_MIN_LEAD_MS)),
    [now]
  )
  const maxValue = useMemo(
    () => toLocalDateTimeInputValue(new Date(now.getTime() + SCHEDULED_SEND_MAX_AHEAD_MS)),
    [now]
  )

  const parsedDate = useMemo(() => dateFromLocalDateTimeInput(dateTimeValue), [dateTimeValue])
  const validationError = useMemo(() => validateScheduledSendDate(parsedDate, new Date()), [parsedDate])
  const countdownText = useMemo(() => {
    if (!parsedDate || validationError) return ''
    const parts = computeScheduledCountdown(parsedDate, new Date())
    if (parts.kind === 'soon') return t('scheduledSend.countdownSoon')
    if (parts.kind === 'minutes') return t('scheduledSend.countdownMinutes', { minutes: parts.minutes })
    if (parts.kind === 'hours') {
      return parts.minutes > 0
        ? t('scheduledSend.countdownHoursMinutes', { hours: parts.hours, minutes: parts.minutes })
        : t('scheduledSend.countdownHours', { hours: parts.hours })
    }
    return parts.hours > 0
      ? t('scheduledSend.countdownDaysHours', { days: parts.days, hours: parts.hours })
      : t('scheduledSend.countdownDays', { days: parts.days })
  }, [parsedDate, t, validationError])

  const presetLabel = (id: ScheduledSendPresetId): string => {
    switch (id) {
      case '30m': return t('scheduledSend.preset30m')
      case '1h': return t('scheduledSend.preset1h')
      case 'offpeak': return t('scheduledSend.presetOffPeak')
      case 'tomorrow9': return t('scheduledSend.presetTomorrowMorning')
    }
  }

  const handleConfirm = (): void => {
    if (busy || !parsedDate) return
    const check = validateScheduledSendDate(parsedDate, new Date())
    if (check) return
    onConfirm({
      scheduledFor: parsedDate.toISOString(),
      scheduleTimeZone: timeZone,
      scheduleMissedPolicy: autoSendOnMissed ? 'send_immediately' : 'pause'
    })
  }

  return (
    <div className="flex flex-col gap-3 p-3.5 text-ds-ink">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold">
          <CalendarClock className="h-4 w-4 text-accent" strokeWidth={1.9} aria-hidden="true" />
          <span>{mode === 'reschedule' ? t('scheduledSend.rescheduleTitle') : t('scheduledSend.title')}</span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
          aria-label={t('cancel')}
          title={t('cancel')}
        >
          <X className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label={t('scheduledSend.quickPresets')}>
        {presets.map((preset) => {
          const active = selectedPreset === preset.id
          return (
            <button
              key={preset.id}
              type="button"
              data-scheduled-send-preset={preset.id}
              onClick={() => {
                setDateTimeValue(toLocalDateTimeInputValue(preset.date))
                setSelectedPreset(preset.id)
              }}
              className={`rounded-lg border px-2.5 py-1.5 text-left text-[12px] font-medium transition ${
                active
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-ds-border bg-ds-surface text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
              }`}
            >
              {presetLabel(preset.id)}
            </button>
          )
        })}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="text-[11.5px] font-medium text-ds-muted">
          {t('scheduledSend.customTimeLabel')}
        </label>
        <input
          id={inputId}
          type="datetime-local"
          min={minValue}
          max={maxValue}
          value={dateTimeValue}
          data-scheduled-send-input
          onChange={(event) => {
            setDateTimeValue(event.target.value)
            setSelectedPreset(null)
          }}
          className="w-full rounded-lg border border-ds-border bg-ds-surface px-2.5 py-1.5 text-[12.5px] text-ds-ink tabular-nums focus:border-accent focus:outline-none"
        />
        {validationError ? (
          <p className="text-[11.5px] text-red-600 dark:text-red-300" role="alert">
            {validationError === 'too_far'
              ? t('scheduledSend.errorTooFar')
              : t('scheduledSend.errorPast')}
          </p>
        ) : countdownText ? (
          <p className="flex items-center gap-1 text-[11.5px] text-ds-faint">
            <Clock className="h-3 w-3 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span>{countdownText} · {timeZone}</span>
          </p>
        ) : null}
      </div>

      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-ds-border-muted bg-ds-surface/60 px-2.5 py-2">
        <input
          type="checkbox"
          checked={autoSendOnMissed}
          onChange={(event) => setAutoSendOnMissed(event.target.checked)}
          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--ds-accent)]"
          data-scheduled-send-missed-policy
        />
        <span className="flex flex-col gap-0.5 text-[11.5px] leading-4">
          <span className="font-medium text-ds-ink">{t('scheduledSend.autoSendIfMissed')}</span>
          <span className="text-ds-faint">
            {autoSendOnMissed ? t('scheduledSend.missedSendHint') : t('scheduledSend.missedPauseHint')}
          </span>
        </span>
      </label>

      {approvalPolicyMayRequirePrompt(approvalPolicy) ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] leading-4 text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.9} aria-hidden="true" />
          <span>{t('scheduledSend.approvalWarning')}</span>
        </div>
      ) : null}

      <p className="text-[11px] leading-4 text-ds-faint">
        {t('scheduledSend.backgroundHint')}
      </p>

      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg border border-ds-border px-3 py-1.5 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"
        >
          {t('cancel')}
        </button>
        <button
          type="button"
          data-scheduled-send-confirm
          disabled={busy || Boolean(validationError)}
          onClick={handleConfirm}
          className="rounded-lg bg-control px-3 py-1.5 text-[12px] font-medium text-control-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {mode === 'reschedule' ? t('scheduledSend.rescheduleConfirm') : t('scheduledSend.confirm')}
        </button>
      </div>
    </div>
  )
}

export function ScheduledSendTriggerButton({
  disabled,
  approvalPolicy,
  onSchedule
}: {
  disabled: boolean
  approvalPolicy?: ApprovalPolicy
  onSchedule: (selection: ScheduledSendSelection) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const popoverId = useId()
  const close = useCallback(() => setOpen(false), [])
  const { triggerRef, menuRef, menuStyle } = useComposerPickerPopover({
    open,
    onClose: close,
    preferredWidth: POPOVER_WIDTH,
    estimatedHeight: POPOVER_ESTIMATED_HEIGHT,
    align: 'end',
    preferredSide: 'above'
  })

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const popover = open ? (
    <div
      ref={menuRef}
      id={popoverId}
      role="dialog"
      aria-label={t('scheduledSend.title')}
      className="ds-no-drag fixed z-[70] overflow-y-auto rounded-2xl border border-ds-border bg-ds-card shadow-[0_14px_38px_rgba(0,0,0,0.16)]"
      style={menuStyle}
      data-scheduled-send-popover
    >
      <ScheduledSendPanel
        mode="create"
        approvalPolicy={approvalPolicy}
        onCancel={close}
        onConfirm={(selection) => {
          close()
          onSchedule(selection)
        }}
      />
    </div>
  ) : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        data-composer-schedule-send
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={t('scheduledSend.triggerLabel')}
        title={t('scheduledSend.triggerLabel')}
        onClick={() => setOpen((value) => !value)}
        className={`ds-composer-optional-action ds-no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/45 disabled:cursor-not-allowed disabled:opacity-45 ${
          open
            ? 'bg-ds-hover text-accent'
            : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
        }`}
      >
        <CalendarClock className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
      </button>
      {popover ? createPortal(popover, document.body) : null}
    </>
  )
}

export function ScheduledSendRescheduleDialog({
  open,
  initialScheduledFor,
  initialMissedPolicy,
  approvalPolicy,
  busy = false,
  onClose,
  onConfirm
}: {
  open: boolean
  initialScheduledFor?: string
  initialMissedPolicy?: ScheduleMissedPolicy
  approvalPolicy?: ApprovalPolicy
  busy?: boolean
  onClose: () => void
  onConfirm: (selection: ScheduledSendSelection) => void
}): ReactElement | null {
  const { t } = useTranslation('common')

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose, open])

  if (!open) return null

  return createPortal(
    <div
      className="ds-no-drag fixed inset-0 z-[80] flex items-center justify-center bg-black/35 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
      data-scheduled-send-reschedule-dialog
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('scheduledSend.rescheduleTitle')}
        className="w-full max-w-[332px] overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-[0_18px_48px_rgba(0,0,0,0.22)]"
      >
        <ScheduledSendPanel
          mode="reschedule"
          initialScheduledFor={initialScheduledFor}
          initialMissedPolicy={initialMissedPolicy}
          approvalPolicy={approvalPolicy}
          busy={busy}
          onCancel={onClose}
          onConfirm={onConfirm}
        />
      </div>
    </div>,
    document.body
  )
}
