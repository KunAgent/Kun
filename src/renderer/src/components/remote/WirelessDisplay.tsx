import { Monitor, Smartphone } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { mobileRequirement, desktopConsent } from './remote-access-state'
import { RemoteCompactRow, RemoteDetailHeader, REMOTE_DETAIL_TEXT } from './remote-compact-ui'
import { REMOTE_BUTTON_CLASS, RemoteGroup, RemoteSection } from './remote-panel-ui'
import { MobileChannelRow } from './RemoteMobileLink'
import type { MobileLink } from './useMobileLink'
import type { DesktopAccess } from './useDesktopAccess'

export function wirelessRequirement(link: MobileLink, desktop: DesktopAccess, t: TFunction<'common'>) {
  const requirement = mobileRequirement(link, t)
  if (requirement) return requirement
  if (desktop.error || link.statusFailed) return desktop.error || t('remoteCompact.desktopReadError')
  if (!link.api?.desktopStatus) return t('remoteCompact.unavailable')
  const { value } = desktop
  if (!value || !link.state) return t('remoteCompact.connecting')
  if (value.reason === 'CONTROL_PACKAGE_NOT_INSTALLED') return link.zh ? '先在下方安装控制包，再开启副屏。' : 'Install the control package below to use a wireless display.'
  if (!value.supported || !value.virtualSupported) return t('remoteCenter.unsupported')
  if (!link.enabled || !link.state.desktopAccess) return t('remoteCenter.allowPhone')
  if (!value.screenRecordingReady) return t('remoteCompact.screenRequired')
  if (!value.virtualEnabled) return t('remoteCenter.allowVirtual')
  if (!value.enabled) return t('remoteCompact.desktopOff')
  if (!link.state.online) return link.connectionError || t('remoteCompact.connecting')
  return ''
}

export function WirelessDisplay({ link, desktop, onBack, onPermissions, onDevice }: {
  link: MobileLink; desktop: DesktopAccess; onBack(): void; onPermissions(): void; onDevice(id: string): void
}) {
  const { t } = useTranslation('common')
  const [name, setName] = useState('')
  const account = link.api?.accountComputers
  useEffect(() => {
    let current = true
    setName('')
    if (link.mobileAllowed && account) void account.list().then(({ devices, currentId }) => {
      if (current) setName(devices.find(device => device.id === currentId)?.name ?? '')
    }).catch(() => { /* The guide also works without an account directory. */ })
    return () => { current = false }
  }, [account, link.mobileAllowed])
  const grants = link.state?.grants.filter(device => device.purpose !== 'desktop') ?? []
  const issue = wirelessRequirement(link, desktop, t)
  const screen = desktop.value?.supported && desktop.value.virtualSupported && !desktop.value.screenRecordingReady && link.enabled && link.state?.desktopAccess
  const unavailable = desktop.value && (!desktop.value.supported || !desktop.value.virtualSupported)
  const steps = [
    [t('remoteCenter.open'), t('remoteCenter.select', { name: name || t('remoteCenter.mac') })],
    [t('remoteCenter.desktop'), t('remoteCenter.extend')],
    [t('remoteCenter.move'), t('remoteCenter.drag')]
  ]
  return <>
    <RemoteDetailHeader title={t('remoteCenter.wireless')} onBack={onBack} />
    <RemoteSection title={t('remoteCenter.current')}><RemoteGroup>
      <RemoteCompactRow icon={Monitor} title={name || t('remoteCenter.current')} subtitle={issue || t('remoteCenter.allowed')}>
        {screen ? <button type="button" className={REMOTE_BUTTON_CLASS} disabled={desktop.busy}
          onClick={() => desktop.permission('screenRecording')}>{t('remoteCompact.grant')}</button>
          : !unavailable && <button type="button" className={REMOTE_BUTTON_CLASS} onClick={onPermissions}>{t('remoteCenter.permissions')}</button>}
      </RemoteCompactRow>
      {!link.enabled || !link.state?.desktopAccess || !link.state.online || !link.mobileAllowed
        ? <MobileChannelRow link={link} /> : null}
      {grants.map(device => <RemoteCompactRow key={device.id} title={device.name || device.controllerId} icon={Smartphone}
        subtitle={t(`remoteCompact.${desktopConsent(device.scopes)}`)} onOpen={() => onDevice(device.id)} />)}
      {link.state && !grants.length ? <p className={`p-3 ${REMOTE_DETAIL_TEXT}`}>{t('remoteCenter.pair')}</p> : null}
    </RemoteGroup></RemoteSection>
    {!issue && <>
    <RemoteSection title={t('remoteCenter.mobile')}><RemoteGroup>
      <ol className="divide-y divide-ds-border-muted">
        {steps.map(([title, detail], index) => <li key={index} className="flex min-h-[56px] items-center gap-3 px-3 py-2.5">
          <span aria-hidden className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-ds-sidebar text-[12px] text-ds-muted">{index + 1}</span>
          <div className="min-w-0"><p className="text-[13px] font-medium text-ds-ink">{title}</p>
            <p className={REMOTE_DETAIL_TEXT}>{detail}</p></div>
        </li>)}
      </ol>
    </RemoteGroup></RemoteSection>
    <RemoteSection title={t('remoteCenter.other')}><RemoteGroup>
      <RemoteCompactRow title={t('remoteCenter.agent')} subtitle={t('remoteCenter.agentHint')} />
      <RemoteCompactRow title={t('remoteCenter.mirror')} subtitle={t('remoteCenter.mirrorHint')} />
    </RemoteGroup></RemoteSection>
    <p className={`px-1 ${REMOTE_DETAIL_TEXT}`}>{t('remoteCenter.check')}</p>
    </>}
  </>
}
