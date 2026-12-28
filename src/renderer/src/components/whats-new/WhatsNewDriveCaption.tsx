import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Check, ChevronDown } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { ReleaseNoteStep } from '@shared/release-notes-summary'
import type { WhatsNewDriveDestination } from './WhatsNewDriveHighlights'

const choices = {
  input: ['whatsNewDeckVoice', 'whatsNewDeckText'],
  mode: ['whatsNewDeckGuide', 'whatsNewDeckRehearse'],
  time: ['scheduledSend.preset30m', 'scheduledSend.preset1h', 'scheduledSend.presetOffPeak', 'scheduledSend.presetTomorrowMorning'],
  device: ['canvasDeviceTablet', 'canvasDeviceMobile']
} as const

export type PreviewOptions = Record<keyof typeof choices, number>
export const sendTimes = choices.time

type CaptionProps = {
  feature: WhatsNewDriveDestination
  options: PreviewOptions
  onChange: (options: PreviewOptions) => void
}

type PickerProps = {
  name: keyof PreviewOptions
  label: string
  value: number
  onPick: (value: number) => void
}

/** Keep focus on the inline control. Arrow keys explore without changing the demo until committed. */
function Picker({ name, label, value, onPick }: PickerProps): ReactElement {
  const { t } = useTranslation('common')
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLSpanElement>(null)
  const [active, setActive] = useState<number | null>(null)
  const open = active !== null
  const items = choices[name]

  useLayoutEffect(() => {
    const menu = popup.current
    const button = trigger.current
    const sheet = button?.offsetParent
    if (!open || !menu || !button || !sheet) return
    // Anchor above the word, clamping to the card even with a larger UI scale.
    function place(): void {
      if (!menu || !button || !sheet) return
      menu.style.left = `${Math.max(8, Math.min(button.offsetLeft - 8, sheet.clientWidth - menu.offsetWidth - 8))}px`
      menu.style.bottom = `${sheet.clientHeight - button.offsetTop + 7}px`
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(sheet)
    return () => observer?.disconnect()
  }, [open])

  function commit(index: number): void {
    setActive(null)
    onPick(index)
    trigger.current?.focus({ preventScroll: true })
  }

  function keyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (!open || event.key === 'Tab' || event.nativeEvent.isComposing) return
    event.stopPropagation()
    const key = event.key
    if (key === 'Escape') setActive(null)
    else if (key === 'Enter' || key === ' ') commit(active)
    else if (key === 'Home' || key === 'End') setActive(key === 'Home' ? 0 : items.length - 1)
    else if (key === 'ArrowUp' || key === 'ArrowDown') {
      setActive((active + (key === 'ArrowUp' ? -1 : 1) + items.length) % items.length)
    } else return
    event.preventDefault()
  }

  return (
    <span className="kun-wn-pick">
      <button
        ref={trigger} type="button" role="combobox" data-pick={name} aria-label={label}
        aria-expanded={open} aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true })
          setActive(open ? null : value)
        }}
        onBlur={() => setActive(null)} onKeyDown={keyDown}
      >
        {t(items[value])}<ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <span
          ref={popup} className="kun-wn-pick-list" id={id} role="listbox" aria-label={label}
          onMouseDown={event => event.preventDefault()}
        >
          <small aria-hidden="true">{label}</small>
          {items.map((key, index) => (
            <button
              type="button" key={key} role="option" tabIndex={-1} id={`${id}-${index}`}
              aria-selected={value === index} data-active={active === index} onClick={() => commit(index)}
            >
              {t(key)}{value === index && <Check size={14} aria-hidden="true" />}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

export function DriveCaption({ feature, options, onChange }: CaptionProps): ReactElement {
  const { t } = useTranslation('common')
  const pick = (name: keyof PreviewOptions, label: string): ReactElement => (
    <Picker name={name} label={label} value={options[name]} onPick={index => onChange({ ...options, [name]: index })} />
  )
  // Whole translated sentences allow the controls to move with each language's word order.
  return (
    <p>
      {feature === 'kundive' ? (
        <Trans t={t} i18nKey="whatsNewDriveKundiveBody" components={{
          ask: pick('input', t('whatsNewDeckInput')), mode: pick('mode', t('whatsNewDeckMode'))
        }} />
      ) : feature === 'scheduled-send' ? (
        <Trans t={t} i18nKey="whatsNewDriveScheduleBody" components={{ time: pick('time', t('whatsNewDeckTime')) }} />
      ) : (
        <Trans t={t} i18nKey="whatsNewDriveRemoteBody" components={{ device: pick('device', t('whatsNewDeckDevice')) }} />
      )}
    </p>
  )
}

export function driveSteps(t: TFunction<'common'>, feature: WhatsNewDriveDestination, options: PreviewOptions): ReleaseNoteStep[] {
  const device = t(choices.device[options.device])
  const steps = feature === 'kundive' ? [
    [t('whatsNewDeckShare'), t('whatsNewDeckShareTip')],
    [t('whatsNewDeckAsk', { input: t(choices.input[options.input]) }), t(options.input ? 'whatsNewDeckTypeTip' : 'whatsNewDeckSpeakTip')],
    [t('whatsNewDeckReview', { mode: t(choices.mode[options.mode]) }), t('whatsNewDeckReviewTip')]
  ] : feature === 'scheduled-send' ? [
    [t('whatsNewDeckClock'), t('whatsNewDeckClockTip')],
    [t('whatsNewDeckChoose'), t('whatsNewDeckChooseTip', { time: t(choices.time[options.time]) })],
    [t('scheduledSend.confirm'), t('whatsNewDeckConfirmTip')]
  ] : [
    [t('whatsNewDeckOpenCenter'), t('whatsNewDeckCenterTip')],
    [t('whatsNewDeckPair', { device }), t('whatsNewDeckPairTip', { device })],
    [t('whatsNewDeckMove'), t('whatsNewDeckMoveTip', { device })]
  ]
  return steps.map(([title, body]) => ({ title, body }))
}
