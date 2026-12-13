import { Check, RefreshCw, Smartphone } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { LocalSimulatorInventory, LocalSimulatorPlatform } from '../../../../shared/local-simulator'
import './SimulatorDevicePicker.css'

type Props = {
  platform: LocalSimulatorPlatform
  inventory: LocalSimulatorInventory | null
  deviceId: string
  loading: boolean
  listError: boolean
  issue?: LocalSimulatorInventory['issue']
  active: boolean
  onPlatform: (platform: LocalSimulatorPlatform) => void
  onDevice: (id: string) => void
  onRefresh: () => void
  onConnect: (launch?: boolean) => void
}

export function SimulatorDevicePicker({ platform, inventory, deviceId, loading, listError, issue, active,
  onPlatform, onDevice, onRefresh, onConnect }: Props) {
  const { t } = useTranslation('common')
  const devices = inventory?.devices ?? []
  const selected = devices.find(item => item.id === deviceId)
  const usb = devices.some(item => item.kind === 'physical')
  const blocked = selected?.state && selected.state !== 'ready'
  const message = listError ? t('localSimulator.listError') : issue && !usb ? t(`localSimulator.issue.${issue}`) :
    loading ? t('localSimulator.loading') : !devices.length ? t(platform === 'ios' ? 'localSimulator.emptyIos' : 'localSimulator.emptyAndroid') : null
  return <div className="sim-picker">
    <div className="sim-picker__card">
      <div className="sim-picker__title">
        <strong>{t('localSimulator.choose')}</strong>
        <button type="button" aria-label={t('localSimulator.refresh')} disabled={!active || loading} onClick={onRefresh}>
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="sim-picker__tabs" role="group" aria-label={t('localSimulator.platform')}>
        {(['ios', 'android'] as const).map(p => <button key={p} type="button" aria-pressed={platform === p}
          disabled={!active} onClick={() => { if (p !== platform) onPlatform(p) }}>{p === 'ios' ? 'iOS' : 'Android'}</button>)}
      </div>
      {message ? <p role={listError ? 'alert' : 'status'}>{message}</p> : (['usb', true, false] as const).map(booted => {
        const group = devices.filter(item => booted === 'usb' ? !!item.kind : !item.kind && item.booted === booted)
        return group.length > 0 && <div key={String(booted)} className="sim-picker__group">
          <small>{booted === true && <i className="sim-dot" />}{booted === 'usb' ? 'USB' : t(booted ? 'localSimulator.running' : 'localSimulator.stopped')}</small>
          {group.map(item => <button type="button" key={item.id} disabled={!active} aria-label={item.name}
            aria-pressed={item.id === deviceId} onClick={() => onDevice(item.id)}>
            <Smartphone size={21} /><span>{item.name}<small>{item.runtime} {item.state && t(`localSimulator.usb.${item.state}`)}</small></span>
            {item.id === deviceId && <Check size={16} />}
          </button>)}
        </div>
      })}
      {usb && issue && <p role="status">{t(`localSimulator.issue.${issue}`)}</p>}
      {selected?.kind && platform === 'ios' && <details><summary>WebDriverAgent</summary>
        <p>{t('localSimulator.wdaHint')}</p>
        <button type="button" disabled={!active || !!blocked} onClick={() => onConnect(true)}>{t('localSimulator.wdaStart')}</button>
      </details>}
      <button className="sim-primary" type="button" disabled={!active || !selected || !!message || !!issue || !!blocked} onClick={() => onConnect()}
        aria-label={t(selected?.booted ? 'localSimulator.connect' : 'localSimulator.bootConnect')}>
        {selected?.booted ? t('localSimulator.connectDevice', { name: selected.name }) : t('localSimulator.bootConnect')}
      </button>
    </div>
    <p>{t('localSimulator.localOnly')}<br />{t('localSimulator.disconnectHint')}</p>
  </div>
}
