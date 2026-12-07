import type { ReactElement } from 'react'
import type { TFunction } from 'i18next'
import { AgentIcon } from '../agent-icon'
import type { ModelEngineOption } from './composer-model-engines'
import { composerReasoningRail } from './composer-effort-scrub'
import type { ComposerReasoningEffort } from './floating-composer-model-picker-logic'

/** Engine icons shown on a model row: one click runs this same model in that Agent. */
export function ComposerModelRowEngines({ options, modelId, locked, onSwitch, t }: {
  options: readonly ModelEngineOption[]
  modelId: string
  locked: boolean
  onSwitch: (option: ModelEngineOption, modelId: string) => void
  t: TFunction<'common'>
}): ReactElement {
  return (
    <span className="ds-model-row-engines" data-model-engines role="group" aria-label={t('composerModelEngines.title')}>
      {options.map((option) => (
        <button
          key={JSON.stringify([option.harnessId, option.account?.providerId])}
          type="button"
          disabled={locked}
          data-model-engine-switch={option.harnessId}
          title={t('composerModelEngines.runIn', { agent: option.label })}
          aria-label={t('composerModelEngines.runIn', { agent: option.label })}
          onClick={() => onSwitch(option, modelId)}
          className="ds-model-row-engine"
        >
          <AgentIcon harnessId={option.harnessId} size={14} />
        </button>
      ))}
    </span>
  )
}

/** Signal-bar stepper under the selected model row; the picked level is the one the next turn uses. */
export function ComposerModelRowEffort({ options, current, locked, onChange, t }: {
  options: readonly { id: ComposerReasoningEffort; labelKey: string }[]
  current: ComposerReasoningEffort
  locked: boolean
  onChange?: (effort: ComposerReasoningEffort) => void
  t: TFunction<'common'>
}): ReactElement | null {
  const rail = composerReasoningRail(options)
  if (rail.length < 2) return null
  const currentIndex = rail.indexOf(current)
  return (
    <div role="radiogroup" aria-label={t('composerReasoning')} className="ds-model-row-effort" data-model-row-effort>
      {rail.map((effort, index) => {
        const label = t(options.find((option) => option.id === effort)?.labelKey ?? 'composerReasoningMax')
        return (
          <button
            key={effort}
            type="button"
            role="radio"
            aria-checked={effort === current}
            aria-label={label}
            title={label}
            disabled={locked}
            data-model-row-effort-option={effort}
            onClick={() => { if (effort !== current) onChange?.(effort) }}
            className={`ds-model-row-effort-step${index <= currentIndex ? ' is-filled' : ''}`}
          >
            <i aria-hidden="true" style={{ height: `${5 + (index * 9) / Math.max(1, rail.length - 1)}px` }} />
          </button>
        )
      })}
      <span className="ds-model-row-effort-label" aria-hidden="true">
        {t(options.find((option) => option.id === current)?.labelKey ?? 'composerReasoningMax')}
      </span>
    </div>
  )
}
