import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelProviderProfileV1 } from '@shared/app-settings'
import { composerPredictionModels } from '@shared/app-settings-composer-prediction'
import { observerSettings, type ObserverSettings } from '@shared/learning-observer'
import { ModelSelect, SettingRow, Toggle } from '../components/settings-controls'
import { learningSession, persistLearningPreference } from './learning-preference'
import { learningSaveError } from './learning-actions'

export function LearningObserverSettings({ session, providers, value, selectClass, onChange }: {
  session: string; providers: ModelProviderProfileV1[]; value?: ObserverSettings
  selectClass: string; onChange: (next: ObserverSettings) => void
}): ReactElement {
  const { t } = useTranslation('settings')
  const choices = providers.filter(item => composerPredictionModels(item).length)
  const provider = choices.find(item => item.id === value?.providerId)
  const models = provider ? composerPredictionModels(provider) : []
  const model = value && models.includes(value.model) ? value.model : ''
  const active = Boolean(model && value?.session === session && session !== 'initial')
  const change = (patch: Partial<ObserverSettings>): void => onChange(observerSettings(value, { session: '', ...patch }))
  const toggle = (enable: boolean): void => {
    if (!enable) return change({})
    if (!model || learningSession() !== session) return
    // Never store a portable, implicit opt-in in a settings backup.
    if (session === 'initial' && !persistLearningPreference(true)) return learningSaveError()
    change({ session: learningSession() ?? '' })
  }
  return <SettingRow title={t('kunObserver')} description={t('kunObserverDesc')} wideControl control={
    <div className="flex min-w-0 flex-col gap-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] text-ds-muted">
          {t('kunPromptOptimizationProvider')}
          <select className={selectClass} value={provider?.id ?? ''} aria-label={t('kunComposerPredictionChooseProvider')}
            onChange={event => change({ providerId: event.target.value, model: '' })}>
            <option value="">{t('kunComposerPredictionChooseProvider')}</option>
            {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-[12px] text-ds-muted">
          {t('kunPromptOptimizationModel')}
          <ModelSelect value={model} options={models} disabled={!provider} selectClassName={selectClass}
            defaultLabel={t('kunComposerPredictionChooseModel')} ariaLabel={t('kunComposerPredictionChooseModel')}
            onChange={model => change({ model })} />
        </label>
      </div>
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span>{t('kunObserverAllow')}</span>
        <Toggle ariaLabel={t('kunObserverAllow')} checked={active} disabled={!model} onChange={toggle} />
      </div>
      {(!choices.length || (value?.model && !model)) && <p role="status" className="text-xs text-ds-muted">{t('kunObserverMissing')}</p>}
    </div>
  } />
}
