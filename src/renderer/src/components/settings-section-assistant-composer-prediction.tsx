import { useEffect, useState, type ReactElement } from 'react'
import type { KunComposerPredictionSettingsV1, ModelProviderProfileV1 } from '@shared/app-settings'
import { composerPredictionModels } from '@shared/app-settings-composer-prediction'
import { ModelSelect, SettingRow, SettingsReveal, Toggle } from './settings-controls'
import { requestSharedModelConnections } from './settings-section-providers-shared-api'

export function ComposerPredictionSettings({ t, value, modelProviders, selectControlClass, onChange }: {
  t: (key: string) => string
  value: KunComposerPredictionSettingsV1
  modelProviders: ModelProviderProfileV1[]
  selectControlClass: string
  onChange: (patch: Partial<KunComposerPredictionSettingsV1>) => void
}): ReactElement {
  const providerId = value.providerId
  const providers = modelProviders.filter((provider) => composerPredictionModels(provider).length > 0)
  const provider = providers.find((item) => item.id === providerId)
  const models = provider ? composerPredictionModels(provider) : []
  const [unavailableProviderId, setUnavailableProviderId] = useState('')
  useEffect(() => {
    if (!value.enabled || !providerId || typeof window.kunGui?.runtimeRequest !== 'function') return
    let cancelled = false
    void requestSharedModelConnections('/v1/model-connections').then(({ providers: connections }) => {
      if (cancelled) return
      const connection = connections.find((item) => item.id === providerId)
      setUnavailableProviderId(!connection?.configured || connection.enabled === false ? providerId : '')
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [value.enabled, providerId])
  const model = models.includes(value.model) ? value.model : ''
  const unavailable = Boolean(providerId && (!provider || unavailableProviderId === providerId || (value.model && !model)))

  return <>
    <SettingRow
      title={t('kunComposerPrediction')}
      description={t('kunComposerPredictionDesc')}
      control={<Toggle checked={value.enabled} onChange={(enabled) => onChange({ enabled })} />}
    />
    <SettingsReveal open={value.enabled}>
      <SettingRow title={t('kunComposerPredictionConfig')} wideControl control={
        <div className="grid gap-3 lg:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
            {t('kunPromptOptimizationProvider')}
            <select
              className={selectControlClass}
              aria-label={t('kunPromptOptimizationProvider')}
              value={provider?.id ?? ''}
              onChange={(event) => onChange({ providerId: event.target.value, model: '' })}
            >
              <option value="">{t('kunComposerPredictionChooseProvider')}</option>
              {providers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-1.5 text-[12px] font-medium text-ds-muted">
            {t('kunPromptOptimizationModel')}
            <ModelSelect
              value={model}
              options={models}
              defaultLabel={t('kunComposerPredictionChooseModel')}
              ariaLabel={t('kunPromptOptimizationModel')}
              selectClassName={selectControlClass}
              disabled={!provider}
              onChange={(model) => onChange({ model })}
            />
          </label>
          {unavailable ? <p className="text-[12px] text-ds-muted lg:col-span-2" role="status">
            {t('kunComposerPredictionUnavailable')}
          </p> : null}
        </div>
      } />
    </SettingsReveal>
  </>
}
