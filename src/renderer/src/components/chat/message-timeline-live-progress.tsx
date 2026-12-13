import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { KubaiCircleHelp as CircleHelp } from '../icons/kubai-main-icons'
import type { ChatBlock } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { PROVIDER_ICON_ASSETS, type ProviderBrandIconKey } from '../provider-icon'
import { useSubagentReducedMotion } from '../subagents/SubagentLiveness'
import { turnModelIcon } from './message-timeline-model-icon'
import {
  AnimatedWorkLogo,
  IKUN_WORK_LOGO_VARIANT_LABEL_KEYS,
  WORK_LOGO_SWIM_MODE_LABEL_KEYS,
  useIkunWorkLogoVariant,
  useWorkLogoSwimMode
} from './AnimatedWorkLogo'
import type { UiPluginLabelKey } from '@shared/ui-plugin'
import { useUiPluginWorkLabel } from '../../store/ui-plugin-store'
import { summarizeToolLiveAction } from './message-timeline-tool-action'
import { liveTurnProgressClass } from './message-timeline-jump-preview'
import { formatDuration } from './message-timeline-tools'
import { LiveElapsedText, LiveSilenceText } from './LiveElapsedText'
import './message-timeline-live-progress.css'

const REPLY_FADE_MS = 120

export type ModelWaitVariant = 'orbit' | 'aura' | 'ink'

export const MODEL_WAIT_VARIANTS: readonly ModelWaitVariant[] = [
  'orbit',
  'aura',
  'ink'
]

/** Three 2.4s harmonic beats so orbit, aura, and ink swap cleanly at cycle boundaries. */
export const MODEL_WAIT_VARIANT_INTERVAL_MS = 7200

export function pickModelWaitVariant(
  current?: ModelWaitVariant,
  random: () => number = Math.random
): ModelWaitVariant {
  const candidates = current
    ? MODEL_WAIT_VARIANTS.filter((variant) => variant !== current)
    : MODEL_WAIT_VARIANTS
  const pool = candidates.length > 0 ? candidates : MODEL_WAIT_VARIANTS
  const rawIndex = Math.floor(random() * pool.length)
  const index = Math.min(pool.length - 1, Math.max(0, Number.isFinite(rawIndex) ? rawIndex : 0))
  return pool[index] ?? 'orbit'
}

export function useModelWaitVariant(active: boolean): ModelWaitVariant {
  const [variant, setVariant] = useState<ModelWaitVariant>(() => pickModelWaitVariant())
  const wasActiveRef = useRef(active)

  useEffect(() => {
    const reentered = active && !wasActiveRef.current
    wasActiveRef.current = active
    if (!active) return
    if (reentered) {
      setVariant((current) => pickModelWaitVariant(current))
    }
    const interval = window.setInterval(() => {
      setVariant((current) => pickModelWaitVariant(current))
    }, MODEL_WAIT_VARIANT_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [active])

  return variant
}

function splitGraphemes(text: string): string[] {
  const SegmenterCtor = (Intl as typeof Intl & {
    Segmenter?: new (
      locale?: string,
      options?: { granularity: 'grapheme' }
    ) => { segment(input: string): Iterable<{ segment: string }> }
  }).Segmenter
  if (typeof SegmenterCtor === 'function') {
    const segmenter = new SegmenterCtor(undefined, { granularity: 'grapheme' })
    return Array.from(segmenter.segment(text), (part) => part.segment)
  }
  return Array.from(text)
}

function WaitWaveLabel({
  label,
  reducedMotion
}: {
  label: string
  reducedMotion: boolean
}): ReactElement {
  const chars = useMemo(() => (reducedMotion ? [] : splitGraphemes(label)), [label, reducedMotion])
  const stepMs = chars.length > 0 ? Math.min(65, Math.max(24, Math.round(900 / chars.length))) : 65
  if (reducedMotion) {
    return (
      <span className="ds-shiny-text ds-wait-wave-label min-w-0 [overflow-wrap:anywhere]">
        {label}
      </span>
    )
  }
  return (
    <span
      className="ds-shiny-text ds-wait-wave-label min-w-0 [overflow-wrap:anywhere]"
      aria-label={label}
      style={{ '--wave-step': `${stepMs}ms` } as CSSProperties}
    >
      {chars.map((char, index) => (
        <span
          key={`${index}-${char}`}
          aria-hidden="true"
          className="ds-model-wave-char"
          style={{ '--char-index': index } as CSSProperties}
        >
          {char}
        </span>
      ))}
    </span>
  )
}

/**
 * The live "working" row under the active turn. The elapsed suffix is a
 * DOM-ticking `LiveElapsedText` sibling (not part of the translated label) so
 * the shimmer style can apply to each piece without nested-span inheritance
 * issues and the parent turn never re-renders on the timer.
 */
export function LiveTurnProgressRow({
  tool,
  thinking,
  waitingForModel = false,
  modelLabel,
  replying = false,
  activityLabel,
  awaitingUserInput = false,
  durationMs,
  liveStartedAtMs,
  threadId
}: {
  tool?: Extract<ChatBlock, { kind: 'tool' }>
  thinking: boolean
  waitingForModel?: boolean
  modelLabel?: string
  replying?: boolean
  activityLabel?: string
  awaitingUserInput?: boolean
  durationMs?: number
  liveStartedAtMs?: number
  threadId?: string
}): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const reducedMotion = useSubagentReducedMotion()
  const thread = useChatStore((s) => threadId ? s.threads.find((item) => item.id === threadId) : undefined)
  const groups = useChatStore((s) => s.composerModelGroups)
  const model = modelLabel?.trim() || thread?.model.trim() || ''
  const modelActivity = !tool && !activityLabel && !awaitingUserInput && (waitingForModel || thinking || replying)
  const icon = useMemo(() => modelActivity ? turnModelIcon(model, thread, groups) : undefined,
    [modelActivity, model, thread, groups])
  const [failedIcon, setFailedIcon] = useState<ProviderBrandIconKey>()
  const mark = icon && icon !== failedIcon ? icon : undefined
  const exiting = modelActivity && replying
  const [exited, setExited] = useState(false)
  useEffect(() => {
    if (!exiting) {
      setExited(false)
      return
    }
    if (reducedMotion) return
    const id = globalThis.setTimeout(() => setExited(true), REPLY_FADE_MS)
    return () => globalThis.clearTimeout(id)
  }, [exiting, reducedMotion])

  const animateModel = Boolean(mark) && !awaitingUserInput && !reducedMotion && !exiting
  const modelWaitVariant = useModelWaitVariant(animateModel)
  const animateKun = !mark && !awaitingUserInput && !reducedMotion && !exiting
  const swimMode = useWorkLogoSwimMode(animateKun)
  const ikunVariant = useIkunWorkLogoVariant(animateKun)
  // iKun 模式是全局 html 属性;进行行每个回合重新挂载,挂载时读取即可
  const [ikunModeOn] = useState(
    () =>
      typeof document !== 'undefined' &&
      document.documentElement.getAttribute('data-ikun-mode') === 'on'
  )
  const swimLabelKey = WORK_LOGO_SWIM_MODE_LABEL_KEYS[swimMode]
  // UI 插件可声明自己的进行中文案(按泳姿键、按语言),未声明则用默认文案
  const pluginLabel = useUiPluginWorkLabel(
    swimLabelKey as UiPluginLabelKey,
    i18n.language ?? 'zh'
  )
  if (exiting && (exited || reducedMotion)) return null

  let activityText: string
  if (awaitingUserInput) {
    activityText = t('awaitingYourInput')
  } else if (activityLabel) {
    activityText = t('workingToolAction', { action: activityLabel })
  } else if (thinking) {
    activityText = t('thinkingNow')
  } else if (tool) {
    activityText = t('workingToolAction', { action: summarizeToolLiveAction(tool, t) })
  } else if (waitingForModel || exiting) {
    activityText = t('waitingForModelResponse')
  } else {
    activityText = ikunModeOn
      ? t(IKUN_WORK_LOGO_VARIANT_LABEL_KEYS[ikunVariant])
      : pluginLabel ?? t(swimLabelKey)
  }
  const hasElapsed = typeof liveStartedAtMs === 'number'
  const staticDuration = typeof durationMs === 'number' && !hasElapsed ? formatDuration(durationMs) : null
  const label = staticDuration && !mark
    ? `${activityText} · ${staticDuration}`
    : activityText
  const markMaskStyle: CSSProperties | undefined = mark
    ? {
        maskImage: `url("${PROVIDER_ICON_ASSETS[mark]}")`,
        WebkitMaskImage: `url("${PROVIDER_ICON_ASSETS[mark]}")`
      }
    : undefined

  return (
    <div
      className={liveTurnProgressClass()}
      data-turn-live-status-owner="generic"
      data-wait-model={mark}
      data-wait-variant={mark ? modelWaitVariant : undefined}
      aria-hidden={exiting || undefined}
      style={
        exiting
          ? {
              opacity: 0,
              transform: mark ? 'translateY(-3px)' : undefined,
              transition: mark
                ? `opacity ${REPLY_FADE_MS}ms ease-out, transform ${REPLY_FADE_MS}ms ease-out`
                : `opacity ${REPLY_FADE_MS}ms ease-out`
            }
          : undefined
      }
    >
      {awaitingUserInput ? (
        <CircleHelp
          className="mr-0.5 h-4 w-4 shrink-0 text-amber-500 motion-safe:animate-pulse"
          strokeWidth={2}
          role="img"
          aria-label={label}
        />
      ) : mark ? (
        <span className="ds-work-logo-slot ds-work-logo-slot-sm mr-0.5" title={t('turnModelBadgeTitle', { model })}>
          <span
            key={modelWaitVariant}
            className="ds-model-pulse"
            data-wait-variant={modelWaitVariant}
            role="img"
            aria-label={model}
          >
            <span
              className="ds-model-pulse-mark"
              data-provider-icon={mark}
              style={markMaskStyle}
            />
            {modelWaitVariant === 'ink' ? (
              <span
                className="ds-model-pulse-mark ds-model-pulse-mark-fill"
                aria-hidden="true"
                data-provider-icon={mark}
                style={markMaskStyle}
              />
            ) : null}
            {/* CSS masks don't report load failures. Observe the same bundled asset. */}
            <img hidden alt="" src={PROVIDER_ICON_ASSETS[mark]} onError={() => setFailedIcon(mark)} />
          </span>
        </span>
      ) : (
        <span className="ds-work-logo-slot ds-work-logo-slot-sm mr-0.5">
          <AnimatedWorkLogo active={animateKun} ikunVariant={ikunVariant} mode={swimMode} phase="trail" size="sm" />
        </span>
      )}
      {mark && modelWaitVariant === 'ink' && !awaitingUserInput ? (
        <WaitWaveLabel key={modelWaitVariant} label={label} reducedMotion={reducedMotion} />
      ) : (
        <span
          key={mark ? modelWaitVariant : 'default'}
          className={`min-w-0 [overflow-wrap:anywhere] ${awaitingUserInput ? 'font-medium text-amber-600 dark:text-amber-300' : 'ds-shiny-text'}`}
        >
          {label}
        </span>
      )}
      {hasElapsed ? (
        <span
          className={`whitespace-nowrap tabular-nums ${
            awaitingUserInput
              ? 'text-amber-600 dark:text-amber-300'
              : mark
                ? 'ds-wait-elapsed'
                : 'ds-shiny-text'
          }`}
        >
          {' · '}
          <LiveElapsedText
            sinceMs={liveStartedAtMs}
            rollDigits={Boolean(mark) && !awaitingUserInput && !reducedMotion}
          />
        </span>
      ) : staticDuration && mark ? (
        <span
          className={`whitespace-nowrap tabular-nums ${
            awaitingUserInput ? 'text-amber-600 dark:text-amber-300' : 'ds-wait-elapsed'
          }`}
        >
          {` · ${staticDuration}`}
        </span>
      ) : null}
      {hasElapsed && threadId && !awaitingUserInput ? (
        <LiveSilenceText threadId={threadId} sinceMs={liveStartedAtMs} />
      ) : null}
    </div>
  )
}
