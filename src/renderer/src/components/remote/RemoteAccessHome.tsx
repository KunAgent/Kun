import { Globe, Info, QrCode, Smartphone, Tablet } from 'lucide-react'
import { RemoteComputerList } from './RemoteComputerList'
import { wirelessRequirement } from './WirelessDisplay'
import { useTranslation } from 'react-i18next'
import { MobileChannelRow } from './RemoteMobileLink'
import { BrowserSwitch } from './RemoteBrowserAccess'
import { RemoteCompactRow, REMOTE_FOCUS } from './remote-compact-ui'
import { desktopConsent, desktopSummary, mobileManagementVisible } from './remote-access-state'
import { describeUserAgent, RemoteCopyButton, RemoteGroup, RemoteSection } from './remote-panel-ui'
import type { DesktopAccess } from './useDesktopAccess'
import type { MobileLink } from './useMobileLink'
import type { RemoteBrowser } from './useRemoteBrowser'

export function RemoteAccessHome({ link, browser, desktop, onBrowser, onDesktop, onDevice,
  onWireless, onComputers, onHost, onAccount, directRunning = false }: {
  link: MobileLink; browser: RemoteBrowser; desktop: DesktopAccess
  onBrowser(): void; onDesktop(): void; onDevice(id: string): void
  onWireless(): void; onComputers(): void; onHost(): void; onAccount(): void
  directRunning?: boolean
}) {
  const { t } = useTranslation('common')
  const { status } = browser
  const clients = status?.running ? status.clients : []
  const mobileVisible = mobileManagementVisible(link)
  const grants = mobileVisible ? link.state?.grants.filter(grant => grant.purpose !== 'desktop') ?? [] : []
  const owner = link.signedIn && link.account.state.user?.id
  const computers = owner && link.computerAllowed ? link.api?.computers : undefined
  const requests = link.state?.pairings.filter(item => item.purpose === 'desktop').length ?? 0
  const host = owner && link.api?.computers && (computers || link.state?.computerAccess ||
    link.state?.grants.some(item => item.purpose === 'desktop'))
  const account = owner && link.api?.accountComputers
  const running = status?.running || (mobileVisible && (link.enabled || link.state?.online)) ||
    (owner && (link.state?.computerAccess || desktop.value?.active)) || directRunning
  const desktopText = desktop.error || desktopSummary(desktop.value, t)
  const warning = mobileVisible && link.enabled && link.state?.desktopAccess && desktop.value?.supported &&
    (!desktop.value.ready || desktop.value.inputReady !== true)
  const primary = status?.running ? status.urls.primary || status.urls.local : ''
  const browserText = !status ? t('remoteCompact.connecting') : status.running ? t('remoteAccessRunning')
    : status.enabled ? t('remoteCompact.browserStarting') : !status.passwordSet ? t('remoteAccessPasswordRequired') : t('remoteAccessStopped')
  return <>
    <header className="relative flex items-start gap-2 px-1 pb-1">
      <div className="min-w-0 flex-1" role="status">
        <h2 className="text-[18px] font-semibold leading-6 text-ds-ink">{t('remoteCenter.title')}</h2>
        <p className="mt-0.5 text-[12px] leading-[18px] text-ds-muted">
          {t(running ? 'remoteCompact.enabled' : link.starting ? 'remoteCompact.starting' : 'remoteCompact.disabled')}
          {warning ? ` · ${desktopText}` : mobileVisible && link.state?.online ? ` · ${t('remoteCompact.mobileConnected')}`
            : clients.length ? ` · ${t('remoteCompact.browserCount', { n: clients.length })}` : null}
        </p>
      </div>
      <details className="group">
        <summary aria-label={t('remoteCompact.security')} title={t('remoteCompact.security')}
          className={`flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-lg text-ds-muted [&::-webkit-details-marker]:hidden ${REMOTE_FOCUS}`}><Info size={15} /></summary>
        <div className="absolute left-0 right-0 top-10 z-10 space-y-3 rounded-xl border border-ds-border-muted bg-ds-elevated p-3 text-[12px] leading-[18px] text-ds-muted shadow-lg">
          <p>{t('remoteAccessSecurityHint')} {t('remoteAccessExternalHint')}</p>
          {mobileVisible ? <p>{t('remoteAccessMobileSecurityHint')}</p> : null}
        </div>
      </details>
    </header>
    {computers ? <RemoteComputerList key={String(owner)} computers={computers} zh={link.zh} onDetails={onComputers} /> : null}
    <RemoteSection title={t('remoteCenter.local')}>
      <RemoteGroup>
        {mobileVisible ? <RemoteCompactRow icon={Tablet} title={t('remoteCenter.wireless')}
          subtitle={wirelessRequirement(link, desktop, t) || t('remoteCenter.wirelessHint')} onOpen={onWireless} /> : null}
        {mobileVisible ? <MobileChannelRow link={link} onOpen={onDesktop}
          detail={link.enabled && link.state?.desktopAccess ? warning ? desktopText
            : t('remoteCenter.paired', { n: grants.length }) : undefined} /> : null}
        <RemoteCompactRow icon={Globe} title={t('remoteCompact.browser')} subtitle={browserText} onOpen={onBrowser}>
          <BrowserSwitch browser={browser} />
        </RemoteCompactRow>
      </RemoteGroup>
    </RemoteSection>
    {primary ? <RemoteGroup><div className="flex min-h-11 items-center gap-2 px-3 py-2">
      <span title={primary} className="min-w-0 flex-1 truncate font-mono text-[12px] text-ds-ink">{primary}</span>
      <RemoteCopyButton text={primary} />
      <button type="button" onClick={onBrowser} aria-label={t('remoteAccessShowQr')} title={t('remoteAccessShowQr')}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted ${REMOTE_FOCUS}`}><QrCode size={15} /></button>
    </div></RemoteGroup> : null}
    {grants.length || clients.length ? <RemoteSection title={t('remoteCompact.devices')}><RemoteGroup>
      {grants.map(grant => <RemoteCompactRow key={grant.id} icon={Smartphone} title={grant.name ?? grant.controllerId}
        onOpen={() => onDevice(grant.id)}>
        <span className="text-[12px] text-ds-muted">{t(desktopConsent(grant.scopes) === 'off' ? 'remoteCompact.authorized' : `remoteCompact.${desktopConsent(grant.scopes)}`)}</span>
      </RemoteCompactRow>)}
      {clients.map(client => <RemoteCompactRow key={client.id} icon={Globe} title={describeUserAgent(client.userAgent) || t('remoteAccessBrowserClient')} subtitle={client.remoteAddress} />)}
    </RemoteGroup></RemoteSection> : null}
    {host || account ? <RemoteSection title={t('remoteCenter.manage')}>
      <RemoteGroup>
        {host ? <RemoteCompactRow title={t('remoteCenter.host')} onOpen={onHost}
          subtitle={requests ? t('remoteCenter.requests', { n: requests }) : t('remoteCenter.hostHint')} /> : null}
        {account ? <RemoteCompactRow title={t('remoteCenter.account')} onOpen={onAccount} /> : null}
      </RemoteGroup>
    </RemoteSection> : null}
    {computers ? <p className="px-1 text-[12px] leading-[18px] text-ds-muted">
      {t('remoteCenter.viewOnly')}
    </p> : null}
  </>
}
