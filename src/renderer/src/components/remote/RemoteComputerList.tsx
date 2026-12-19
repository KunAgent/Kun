import { LoaderCircle, Monitor } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComputerAccessApi, ComputerAccessStatus, ComputerDevice } from '@shared/computer-access'
import { computerError } from '../../computer-viewer/errors'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import { canOpenComputer, deviceStatus, platformNames } from './ComputerAccessPanel'
import { RemoteCompactRow, REMOTE_DETAIL_TEXT, REMOTE_FOCUS } from './remote-compact-ui'
import { REMOTE_BUTTON_CLASS, REMOTE_PRIMARY_BUTTON_CLASS, RemoteGroup, RemoteSection } from './remote-panel-ui'

/** Mounted only for the current eligible owner. Never reuse a stale directory after a failed read. */
export function RemoteComputerList({ computers, zh, onDetails }: {
  computers: ComputerAccessApi; zh: boolean; onDetails(): void
}) {
  const { t } = useTranslation('common')
  const [value, setValue] = useState<ComputerAccessStatus>()
  const [error, setError] = useState('')
  const [opening, setOpening] = useState<{ id: string; mini: boolean }>()
  const [failed, setFailed] = useState<{ id: string; message: string }>()
  const epoch = useRef(0), pending = useRef(false)
  useEffect(() => {
    let disposed = false, reading = false
    pending.current = false
    setValue(undefined); setOpening(undefined); setFailed(undefined); setError('')
    async function refresh() {
      if (reading || pending.current) return
      reading = true
      const version = epoch.current
      try {
        const next = await computers.refresh()
        if (!disposed && version === epoch.current) { setValue(next); setError('') }
      } catch (failure) {
        if (!disposed && version === epoch.current) { setValue(undefined); setError(computerError(failure, zh)) }
      } finally { reading = false }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    return () => { disposed = true; ++epoch.current; clearInterval(timer) }
  }, [computers, zh])

  const blocked = !value?.supported || Boolean(value.error || value.active || opening)
  async function connect(device: ComputerDevice, mini: boolean) {
    if (pending.current || blocked || !canOpenComputer(device)) return
    const version = ++epoch.current
    pending.current = true; setOpening({ id: device.id, mini }); setFailed(undefined); setError('')
    try {
      const next = await (mini ? computers.open(device.id, { startMini: true }) : computers.open(device.id))
      if (version === epoch.current) setValue(next)
    } catch (failure) {
      if (version !== epoch.current) return
      const message = computerError(failure, zh)
      if (/ACCOUNT_CHANGED|AUTHORITY_CHANGED|AUTHORIZATION_REQUIRED|LOGIN_REQUIRED|MEMBERSHIP_REQUIRED/.test(String(failure))) {
        setValue(undefined); setError(message)
      } else setFailed({ id: device.id, message })
    } finally {
      if (version === epoch.current) { pending.current = false; setOpening(undefined) }
    }
  }
  const issue = error || (value?.error ? computerError(value.error, zh) : value && !value.supported ? t('remoteCompact.unsupported') : '')
  return <RemoteSection title={t('remoteCenter.connectTitle')} aside={
    <button type="button" className={`rounded-lg px-1 py-1 text-[12px] text-ds-muted hover:bg-ds-hover ${REMOTE_FOCUS}`}
      onClick={onDetails}>{t('remoteCenter.details')}</button>
  }>
    <RemoteGroup>
      {issue ? <p role="alert" className="p-3 text-[12px] text-ds-danger">{issue}</p> : null}
      {value?.active ? <RemoteCompactRow title={value.active.name} onOpen={onDetails}
        subtitle={t(value.active.phase === 'unconfirmed' ? 'remoteCenter.unconfirmed' : 'remoteCenter.session')} /> : null}
      {!issue && !value?.active && !value?.devices.length ? <p role="status" className={`p-3 ${REMOTE_DETAIL_TEXT}`}>
        {t(value ? 'remoteCenter.empty' : 'remoteCenter.finding')}
      </p> : null}
      {value?.devices.map(device => {
        const openingHere = opening?.id === device.id ? opening : undefined
        const action = (mini: boolean, text: string) => {
          const loading = openingHere?.mini === mini
          return <button type="button" disabled={blocked} aria-busy={loading} aria-label={loading ? `${text} · ${t('remoteCompact.connecting')}` : text}
            className={`${mini ? REMOTE_BUTTON_CLASS : REMOTE_PRIMARY_BUTTON_CLASS} ${REMOTE_FOCUS} relative whitespace-nowrap before:absolute before:-inset-y-1.5 before:inset-x-0`}
            onClick={event => runTrustedUserActivation(event, () => void connect(device, mini))}>
            <span className={loading ? 'invisible' : ''}>{text}</span>
            {loading ? <LoaderCircle className="absolute motion-safe:animate-spin" size={14} aria-hidden /> : null}
          </button>
        }
        const subtitle = `${deviceStatus(device, zh)} · ${platformNames[device.platform] ?? device.platform}`
        if (!canOpenComputer(device)) return <RemoteCompactRow key={device.id} icon={Monitor}
          title={device.name} subtitle={subtitle} onOpen={onDetails} />
        return <div key={device.id} className="flex min-h-[56px] flex-wrap items-center gap-2 px-3 py-2">
          <div className="flex min-w-0 flex-[1_1_120px] items-center gap-3">
            <Monitor size={17} className="shrink-0 text-ds-muted" aria-hidden />
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium leading-5 text-ds-ink" title={device.name}><bdi>{device.name}</bdi></div>
              <p className={REMOTE_DETAIL_TEXT}>{subtitle}</p>
            </div>
          </div>
          <div role="group" aria-label={device.name} className="ml-auto flex flex-wrap justify-end gap-2">
            {action(true, t('remoteCenter.mini'))}
            {action(false, t(device.online === null ? 'remoteCenter.try' : 'remoteCenter.connect'))}
          </div>
          {failed?.id === device.id ? <p className="w-full text-[12px] leading-4 text-ds-danger" role="alert">{failed.message}</p> : null}
        </div>
      })}
    </RemoteGroup>
  </RemoteSection>
}
