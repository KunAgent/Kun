import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Square, Volume2 } from 'lucide-react'
import { useSpeakStore, type SpeakPhase } from '../../stores/speak-store'
import { ActionLabel } from './ActionLabel'
import { useSpeakEnabled } from './use-speak-enabled'
import { speakAnswer, stopSpeaking } from './speak-controller'

/** Error values the controller reports as locale keys rather than raw text. */
const SPEAK_ERROR_KEYS = new Set([
  'speakUnavailable',
  'speakUnsupportedLanguage',
  'speakTrackNotSaved',
  'speakNothingToRead',
  'speakModelMissing',
  'speakVoiceMissing'
])

export function speakErrorLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  error: string
): string {
  if (!error) return ''
  if (error === 'speakFailed') return t('speakGenerationFailed')
  if (SPEAK_ERROR_KEYS.has(error)) return t(error)
  return t('speakFailed', { message: error })
}

/** Keep unresolved capabilities out of both the row and the tab order. */
export function speakButtonVisible(available: boolean, enabled: boolean | null): boolean {
  return available && enabled === true
}

export const speakPhaseKey: Record<Exclude<SpeakPhase, 'idle'>, string> = {
  preparing: 'speakPreparing',
  downloading: 'speakDownloading',
  synthesizing: 'speakSynthesizing',
  speaking: 'speakPlaying'
}

export function AssistantSpeakButton({ blockId, text }: { blockId: string; text: string }): ReactElement | null {
  const { t } = useTranslation('common')
  // Historical answers don't need to render on another answer's phase or chunk updates.
  const phase = useSpeakStore((s) => s.activeBlockId === blockId ? s.phase : 'idle')
  const error = useSpeakStore((s) => s.errorBlockId === blockId ? s.error : null)
  const speakEnabled = useSpeakEnabled()
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    setAvailable(typeof window.kunGui?.synthesizeLocalSanottsSpeech === 'function')
  }, [])

  if (!speakButtonVisible(available, speakEnabled)) return null
  const active = phase !== 'idle'
  const labels = [t('speakAnswer'), t('speakStop')]
  const description = active ? t(speakPhaseKey[phase]) : error ? speakErrorLabel(t, error) : undefined
  const action = active ? 1 : 0
  return (
    <button
      type="button"
      onClick={() => active ? stopSpeaking() : void speakAnswer(blockId, text)}
      title={description ? `${labels[action]} · ${description}` : labels[action]}
      aria-description={description}
      data-speak-state={active ? phase : error ? 'error' : 'idle'}
      data-assistant-action="speak"
      className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-ds-hover ${
        active ? 'text-accent' : error ? 'text-ds-status-danger' : 'text-ds-faint hover:text-ds-muted'
      }`}
    >
      {active ? <Square aria-hidden className="size-3.5 fill-current p-0.5" />
        : <Volume2 aria-hidden className="size-3.5" strokeWidth={1.8} />}
      <ActionLabel labels={labels} active={action} />
    </button>
  )
}
