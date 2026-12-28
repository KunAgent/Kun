import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { REMOTE_BUTTON_CLASS, RemoteGroup, RemoteSwitch } from './remote-panel-ui'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import { RemoteCompactRow, RemoteDetailHeader, REMOTE_DETAIL_TEXT } from './remote-compact-ui'
import { desktopSummary, mobileRequirement } from './remote-access-state'
import { desktopFailureMessage } from './desktop-readiness'
import type { MobileLink } from './useMobileLink'
import type { DesktopAccess } from './useDesktopAccess'

/** Only unavoidable system setup remains here; desktop and phone consent share the main switch. */
export function RemoteDesktopAccess({ link, desktop, onBack }: {
  link: MobileLink; desktop: DesktopAccess; onBack(): void
}) {
  const { t } = useTranslation('common')
  const { value, error, busy } = desktop
  const screenGranted = value?.screenRecordingReady === true
  const requirement = mobileRequirement(link, t)
  return <>
    <RemoteDetailHeader title={t('remoteCompact.phoneRemote')} onBack={onBack} />
    <p className={REMOTE_DETAIL_TEXT}>{requirement || t('remoteCompact.remoteIncludesDesktop')}</p>
    {error ? <p role="alert" className="text-[12px] text-ds-danger">{error}</p> : null}
    {value?.supported ? <RemoteGroup>
      <RemoteCompactRow title={t('remoteCompact.display')}>
        <span className="min-w-0 text-right text-[12px] text-ds-muted">{value.displays.filter(d => d.allowed).map(d => d.label).join(', ') || t('remoteCompact.defaultDisplay')}</span>
      </RemoteCompactRow>
      {value.windowOnly !== undefined && value.enabled && link.enabled && link.state?.desktopAccess ? <RemoteCompactRow
        title={link.zh ? '仅共享一个窗口' : 'Share one window only'}
        subtitle={link.zh ? '账号远控每次连接都要在本机选窗，只看画面。更改会断开当前会话，关闭后恢复主屏。独立直连不受影响。' :
          'Account link: choose locally each time, video only. Changing ends the session. Off restores the primary screen. Separate direct links are unaffected.'}>
        <RemoteSwitch checked={value.windowOnly} disabled={busy} label={link.zh ? '仅共享一个窗口' : 'Share one window only'}
          onToggle={event => runTrustedUserActivation(event, () => desktop.setWindowOnly(!value.windowOnly))} />
      </RemoteCompactRow> : null}
      {value.virtualSupported && link.enabled && link.state?.desktopAccess ? <RemoteCompactRow title={link.zh ? '允许手机专用桌面' : 'Allow a mobile display'}
        subtitle={value.active ? link.zh ? '更改共享设置将结束当前远控。' : 'Changing this sharing setting ends the current session.' :
          link.zh ? '连接时创建独立显示器，断开时收回。可把 Mac 窗口移到 Kun Mobile。' : 'A separate display exists for the connection. Move Mac windows to Kun Mobile.'}>
        <RemoteSwitch checked={value.virtualEnabled === true} disabled={busy} label={link.zh ? '允许手机专用桌面' : 'Allow a mobile display'}
          onToggle={event => runTrustedUserActivation(event, () => desktop.setVirtual(!value.virtualEnabled))} />
      </RemoteCompactRow> : null}
      {value.microphoneSupported && value.enabled && link.enabled && link.state?.desktopAccess ? <RemoteCompactRow
        title={link.zh ? '允许手机传入麦克风' : 'Allow phone microphone'}
        subtitle={<>
          {link.zh ? '手机接管后需手动开启。本机应用的输入设备请选择 ' : 'Start sharing on the phone after taking control. In your app here, select '}
          {window.kunGui?.platform === 'darwin' ? 'BlackHole 2ch' : 'CABLE Output'}
          {value.active && <strong className="mt-1 block font-medium text-ds-danger">{link.zh ? '更改将断开当前连接。' : 'Changing this ends the current session.'}</strong>}
        </>}>
        <RemoteSwitch checked={value.phoneMicrophoneEnabled === true} disabled={busy || (!link.mobileAllowed && !value.phoneMicrophoneEnabled)}
          label={link.zh ? '允许手机传入麦克风' : 'Allow phone microphone'}
          onToggle={event => runTrustedUserActivation(event, () => desktop.setPhoneMicrophone(!value.phoneMicrophoneEnabled))} />
      </RemoteCompactRow> : null}
      {value.unlockSupported && link.enabled && link.state?.desktopAccess ? <RemoteCompactRow title={link.zh ? '允许锁屏时手动输密码解锁' : 'Allow manual password unlock'}
        subtitle={link.zh ? 'Mac 锁屏时可在获准手机上手动输入本机密码进入桌面，Kun 不保存密码。' : 'Authorized phones can manually enter your Mac password to unlock. Kun never saves the password.'}>
        <RemoteSwitch checked={value.unlockEnabled === true} disabled={busy} label={link.zh ? '允许锁屏时手动输密码解锁' : 'Allow manual password unlock'}
          onToggle={event => runTrustedUserActivation(event, () => desktop.setUnlock(value.unlockEnabled !== true))} />
      </RemoteCompactRow> : null}
      <RemoteCompactRow title={t('remoteCompact.screenRecording')}>
        {screenGranted ? <span className="text-[12px] text-ds-muted">{t('remoteCompact.granted')}</span>
          : <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={() => desktop.permission('screenRecording')}>{t('remoteCompact.grant')}</button>}
      </RemoteCompactRow>
      <RemoteCompactRow title={t('remoteCompact.input')}>
        {value.inputReady === true ? <span className="text-[12px] text-ds-muted">{t('remoteCompact.granted')}</span>
          : <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={() => desktop.permission('accessibility')}>{t('remoteCompact.grant')}</button>}
      </RemoteCompactRow>
    </RemoteGroup> : <p className={REMOTE_DETAIL_TEXT}>{desktopSummary(value, t)}</p>}
    {value?.supported && (!screenGranted || value.inputReady !== true) ? <p className={REMOTE_DETAIL_TEXT}>{t('remoteCompact.permissionHint')}</p> : null}
    {value?.lastFailure ? <p role="alert" className="text-[12px] text-ds-danger">{desktopFailureMessage(value.lastFailure, link.zh)}</p> : null}
    <div><button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={() => void desktop.refresh()}>
      <RefreshCw size={12} />{t('remoteCompact.recheck')}
    </button></div>
  </>
}
