import {
  normalizeStreamingTextEffect,
  type StreamingTextEffect
} from '@shared/app-settings'
import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { SettingRow } from './settings-controls'
import { StreamedPlainText } from './chat/StreamedInlineText'

const EFFECT_CHOICES: Array<{ value: StreamingTextEffect; labelKey: string }> = [
  { value: 'blur-in', labelKey: 'streamingTextEffectBlurIn' },
  { value: 'soft-edge', labelKey: 'streamingTextEffectSoftEdge' },
  { value: 'fade', labelKey: 'streamingTextEffectFade' },
  { value: 'off', labelKey: 'streamingTextEffectOff' }
]

const PREVIEW_STEPS: ReadonlyArray<{ delayMs: number; ratio: number }> = [
  { delayMs: 80, ratio: 0.14 },
  { delayMs: 180, ratio: 0.34 },
  { delayMs: 420, ratio: 0.62 },
  { delayMs: 560, ratio: 0.86 },
  { delayMs: 700, ratio: 1 }
]

export function StreamingTextEffectSetting({
  value,
  t,
  onChange
}: {
  value?: StreamingTextEffect
  t: (key: string) => string
  onChange: (next: StreamingTextEffect) => void
}): ReactElement {
  const effect = normalizeStreamingTextEffect(value)
  const sampleText = t('streamingTextEffectPreviewSample')
  const [replayRun, setReplayRun] = useState(0)
  const [previewText, setPreviewText] = useState(sampleText)
  const [previewStreaming, setPreviewStreaming] = useState(false)
  const initializedRef = useRef(false)

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true
      setPreviewText(sampleText)
      setPreviewStreaming(false)
      return
    }
    setReplayRun((count) => count + 1)
  }, [effect, sampleText])

  useEffect(() => {
    if (replayRun === 0) return
    if (effect === 'off') {
      setPreviewText(sampleText)
      setPreviewStreaming(false)
      return
    }
    setPreviewText('')
    setPreviewStreaming(true)
    const timers: ReturnType<typeof setTimeout>[] = []
    for (const step of PREVIEW_STEPS) {
      timers.push(setTimeout(() => {
        const end = step.ratio >= 1 ? sampleText.length : Math.max(1, Math.round(sampleText.length * step.ratio))
        setPreviewText(sampleText.slice(0, end))
        if (step.ratio >= 1) setPreviewStreaming(false)
      }, step.delayMs))
    }
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [replayRun, effect, sampleText])

  return (
    <>
      <SettingRow
        title={t('streamingTextEffect')}
        description={t('streamingTextEffectDesc')}
        control={
          <div
            role="radiogroup"
            aria-label={t('streamingTextEffect')}
            className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-ds-border bg-ds-card p-0.5"
          >
            {EFFECT_CHOICES.map((choice) => {
              const checked = effect === choice.value
              return (
                <button
                  key={choice.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-streaming-effect-choice={choice.value}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                    checked
                      ? 'bg-accent/15 text-accent'
                      : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                  }`}
                  onClick={() => {
                    onChange(choice.value)
                    if (choice.value === effect) setReplayRun((count) => count + 1)
                  }}
                >
                  {t(choice.labelKey)}
                </button>
              )
            })}
          </div>
        }
      />
      <div className="px-3 pb-3.5 pt-1">
        <div
          className="flex items-start justify-between gap-3 rounded-xl border border-ds-border-muted bg-ds-surface-subtle/60 px-3.5 py-2.5"
          data-streaming-effect-preview
        >
          <p className="min-h-[2.75rem] min-w-0 flex-1 text-[13.5px] leading-6 text-ds-ink">
            <StreamedPlainText
              key={`${effect}:${replayRun}`}
              text={previewText}
              streaming={previewStreaming}
              effect={effect}
            />
          </p>
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            onClick={() => setReplayRun((count) => count + 1)}
          >
            <RotateCcw className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            <span>{t('streamingTextEffectReplay')}</span>
          </button>
        </div>
      </div>
    </>
  )
}
