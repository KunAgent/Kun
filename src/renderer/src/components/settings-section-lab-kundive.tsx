import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { KundiveIcon } from '../kundive/KundiveIcon'
import type { KundiveModel, KundiveSettings } from '@shared/kundive'
import { KundiveModelPicker } from '../kundive/KundiveModelPicker'
import { kundiveModels } from '../kundive/kundive-models'
import { SettingRow } from './settings-controls'
import { settingsButtonClass } from './settings-button'
import { SettingsFeatureCard } from './settings-feature-card'
import { requestSharedModelConnections } from './settings-section-providers-shared-api'

type Props = {
  platform: 'darwin' | 'win32'
  t: (key: string) => string
  value: KundiveSettings
  navigate: (section: 'providers' | 'speechToText') => void
  onChange: (patch: Partial<KundiveSettings>) => void
  permissionRow: ReactNode
  selectControlClass: string
}

function KundiveOptions({ t, value, navigate, onChange, selectControlClass, permissionRow, platform }: Props): ReactElement {
  const [catalog, setCatalog] = useState<KundiveModel[] | 'loading' | 'error'>('loading')
  const [refresh, reload] = useState(0)
  useEffect(() => {
    let current = true
    setCatalog('loading')
    void requestSharedModelConnections('/v1/model-connections').then(({ providers }) => {
      if (current) setCatalog(kundiveModels(providers))
    }).catch(() => { if (current) setCatalog('error') })
    const onFocus = (): void => reload((version) => version + 1)
    window.addEventListener('focus', onFocus)
    return () => {
      current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  const models = Array.isArray(catalog) ? catalog : []
  const selected = models.find((item) => item.providerId === value.providerId &&
    item.accountId === value.accountId && item.model === value.model)
  return (
    <>
      <div className="grid min-w-0 gap-2 py-3 text-[13px]">
        <strong>{t('labKundiveModel')}</strong>
        <p className="text-ds-faint">{t('labKundiveModelHint')}</p>
        {value.providerId && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all">{[value.providerId, value.accountId, value.model].filter(Boolean).join(' / ')}</span>
            <button type="button" className={settingsButtonClass()}
              onClick={() => onChange({ providerId: '', accountId: '', model: '' })}>{t('labKundiveClear')}</button>
          </div>
        )}
        {Array.isArray(catalog) && value.providerId && !selected && <p role="alert">{t('labKundiveStale')}</p>}
        {models.length ? (
          <KundiveModelPicker t={t} className={selectControlClass} models={models} value={value} onChange={onChange} />
        ) : <p role="status">{t(catalog === 'loading' ? 'loading' : catalog === 'error' ? 'labKundiveError' : 'labKundiveEmpty')}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={settingsButtonClass()} onClick={() => navigate('providers')}>{t('labKundiveConfigure')}</button>
          <button type="button" className={settingsButtonClass()} disabled={catalog === 'loading'}
            onClick={() => reload((version) => version + 1)}>{t('refresh')}</button>
        </div>
      </div>
      <SettingRow title={t('settingsIaSpeechInput')} description={t(platform === 'win32' ? 'labKundiveWindowsType' : 'labKundiveType')}
        control={<button type="button" className={settingsButtonClass()} onClick={() => navigate('speechToText')}>{t('speechToText')}</button>} />
      {permissionRow}
    </>
  )
}

export function KundiveSettingsPanel(props: Props): ReactElement {
  const { t, value, onChange } = props
  const enabled = value.enabled !== false
  return (
    <SettingsFeatureCard icon={KundiveIcon} tone="teal" title={t('labKundiveTitle')}
      description={t('labKundiveDescription')} enabled={enabled} enabledLabel={t('settingsIaFeatureOn')}
      onEnabledChange={(next) => onChange({ enabled: next })}>
      {enabled && <KundiveOptions {...props} />}
    </SettingsFeatureCard>
  )
}
