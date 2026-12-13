import { useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { hasKunAccountSession } from '@shared/kun-account'
import { isRemoteWeb } from '../../lib/remote-mobile'
import { accountResult, refreshWardrobe, useWardrobe } from '../rooms/room-wardrobe'
import { SettingRow, SettingsCard, Toggle } from '../settings-controls'
import { settingsButtonClass } from '../settings-button'
import { useKunAccount } from './useKunAccount'

export function AccountDropSettingsCard(): ReactElement | null {
  if (typeof window === 'undefined' || isRemoteWeb() || !window.kunGui?.kunAccount?.wardrobe) return null
  return <DesktopDropSettings />
}

function DesktopDropSettings(): ReactElement {
  const { state } = useKunAccount()
  const { t } = useTranslation('common')
  return (
    <SettingsCard title={t('kunAccountLabel')}>
      {state.user && hasKunAccountSession(state) ? <DropPreference key={state.user.id} /> : (
        <SettingRow title={t('kunAccountDrops')} description={t(state.status === 'loading' ? 'loading' : 'kunAccountDropsSignIn')} control={null} />
      )}
    </SettingsCard>
  )
}

function DropPreference(): ReactElement {
  const { t } = useTranslation('common')
  const { wardrobe, mode, error } = useWardrobe()
  const enabled = mode === 'account' ? wardrobe?.settings?.drops : undefined
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const inflight = useRef(false)
  const save = async (drops: boolean) => {
    if (inflight.current || enabled === undefined) return
    inflight.current = true
    setSaving(true)
    setFailed(false)
    try {
      await accountResult((api) => api.settings({ drops }))
    } catch {
      setFailed(true)
    } finally {
      inflight.current = false
      setSaving(false)
    }
  }
  return (
    <SettingRow title={t('kunAccountDrops')} description={t('kunAccountDropsDescription')} control={
      <div className="flex flex-wrap items-center justify-end gap-2">
        {enabled !== undefined ? <Toggle checked={enabled} disabled={saving} ariaLabel={t('kunAccountDrops')} onChange={(v) => void save(v)} />
          : error ? <button type="button" className={settingsButtonClass()} onClick={() => void refreshWardrobe()}>{t('kunAccountRetry')}</button>
            : <span role="status" className="text-sm text-ds-muted">{t('loading')}</span>}
        {failed || (enabled === undefined && error) ? <span role="alert" className="text-sm text-ds-muted">{t(failed ? 'kunAccountDropsSaveFailed' : 'kunAccountDropsLoadFailed')}</span> : null}
      </div>
    } />
  )
}
