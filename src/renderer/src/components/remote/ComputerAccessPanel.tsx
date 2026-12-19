import { useEffect, useRef, useState } from 'react'
import { Monitor, RefreshCw } from 'lucide-react'
import type { ComputerAccessStatus, ComputerDevice } from '@shared/computer-access'
import type { MobileLink } from './useMobileLink'
import type { DesktopAccess } from './useDesktopAccess'
import { RemoteDetailHeader } from './remote-compact-ui'
import { REMOTE_BUTTON_CLASS, REMOTE_PRIMARY_BUTTON_CLASS, RemoteGroup } from './remote-panel-ui'
import { computerError } from '../../computer-viewer/errors'
import { ComputerSystemLogin } from './ComputerSystemLogin'
import { ComputerApproval, computerApprovalScopes } from './ComputerApproval'
import { ComputerMicrophone } from './ComputerMicrophone'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'

export const platformNames: Record<string, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' }
export function deviceStatus(device: ComputerDevice, zh: boolean) {
  if (!device.supported || !device.enabled) {
    if (device.online === false) return zh ? '离线 · 对端未开放桌面访问' : 'Offline · desktop access is off'
    if (!device.enabled) return zh ? '对端桌面访问已关闭' : 'Host access is off'
    return zh ? '对端桌面访问暂不可用' : 'Host desktop access is unavailable'
  }
  if (device.readiness === 'permission') return zh ? '需在对端允许屏幕共享' : 'Screen permission needed'
  if (device.online === false) return zh ? '离线' : 'Offline'
  if (device.online === null) return zh ? '在线状态待确认' : 'Presence unknown'
  if (device.readiness === 'game') return zh ? '在线 · 支持游戏串流' : 'Online · game streaming'
  return zh ? '在线' : 'Online'
}

export function canOpenComputer(device: ComputerDevice) {
  return device.supported && device.enabled && device.readiness !== 'permission' && device.online !== false
}

export function ComputerAccessPanel({ link, desktop, onBack, initialTab = 'connect' }: {
  link: MobileLink; desktop: DesktopAccess; onBack(): void; initialTab?: 'connect' | 'host'
}) {
  const api = link.api?.computers, zh = link.zh, owner = link.account.state.user?.id
  const [tab, setTab] = useState<'connect' | 'host'>(initialTab)
  const [value, setValue] = useState<ComputerAccessStatus>()
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false)
  const [connectingId, setConnectingId] = useState<string>()
  const generation = useRef(0), inFlight = useRef(false), actionVersion = useRef(0)
  useEffect(() => {
    const current = ++generation.current
    setValue(undefined); setError(''); setNotice(''); setBusy(false); setConnectingId(undefined)
    if (!api || !link.signedIn) return
    let polling = false
    const refresh = async () => {
      if (inFlight.current || polling) return
      polling = true
      const version = actionVersion.current
      try {
        const next = await (link.computerAllowed ? api.refresh() : api.status())
        if (generation.current === current && actionVersion.current === version) { setValue(next); setError('') }
      } catch (failure) { if (generation.current === current && actionVersion.current === version) setError(computerError(failure, zh)) }
      finally { polling = false }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    return () => { generation.current = current + 1; clearInterval(timer) }
  }, [api, owner, link.signedIn, link.computerAllowed, zh])
  async function run(action: () => Promise<unknown>, message = '') {
    if (inFlight.current) return
    const current = generation.current
    ++actionVersion.current; inFlight.current = true; setBusy(true); setError(''); setNotice('')
    try {
      await action()
      if (api) { const next = await api.status(); if (current === generation.current) setValue(next) }
      await desktop.refresh()
      if (current === generation.current) setNotice(message)
    } catch (failure) { if (current === generation.current) setError(computerError(failure, zh)) }
    finally { inFlight.current = false; if (current === generation.current) setBusy(false) }
  }
  const canUnlock = desktop.value?.unlockSupported === true
  const requests = link.state?.pairings.filter(item => item.purpose === 'desktop') ?? []
  const grants = link.state?.grants.filter(item => item.purpose === 'desktop') ?? []
  const hosting = link.state?.computerAccess === true
  const hostLoading = link.signedIn && !hosting && (!link.state || link.state.computerStarting === true || link.state.starting === true)
  return <>
    <RemoteDetailHeader title={zh ? '电脑远程桌面' : 'Computer remote desktop'} onBack={onBack} />
    <div className="flex flex-wrap gap-2" aria-label={zh ? '电脑远控页面' : 'Computer access pages'}>
      <button type="button" className={tab === 'connect' ? REMOTE_PRIMARY_BUTTON_CLASS : REMOTE_BUTTON_CLASS} onClick={() => setTab('connect')}>{zh ? '连接其他电脑' : 'Connect to a computer'}</button>
      <button type="button" className={tab === 'host' ? REMOTE_PRIMARY_BUTTON_CLASS : REMOTE_BUTTON_CLASS} onClick={() => setTab('host')}>{zh ? '允许访问本机' : 'Allow access here'}</button>
    </div>
    {!link.signedIn ? <p className="text-[12px] text-ds-muted">{zh ? '请先登录 Kun 账号。' : 'Sign in to Kun first.'}</p> : null}
    {link.signedIn && !link.computerAllowed ? <div role="status" className="space-y-2 rounded-xl bg-ds-elevated p-3 text-[12px] text-ds-muted">
      <p>{link.computerMembershipState === 'loading' ? zh ? '正在确认 Max 会员权益…' : 'Checking Max membership…'
        : link.computerMembershipState === 'unavailable' ? zh ? '暂时无法确认会员权益，电脑互控已暂停。' : 'Membership is unavailable. Computer remote access is paused.'
          : zh ? '电脑与电脑远程桌面为 Max 会员专享，需保持 Max 会员有效。' : 'Computer remote desktop requires an active Max membership.'}</p>
      <button type="button" className={REMOTE_BUTTON_CLASS} onClick={link.refreshMembership}>{zh ? '刷新会员状态' : 'Refresh membership'}</button>
    </div> : null}
    {error ? <p role="alert" className="text-[12px] text-ds-danger">{error}</p> : null}
    {notice ? <p role="status" className="text-[12px] text-ds-muted">{notice}</p> : null}
    {value?.active ? <RemoteGroup><div className="space-y-2 p-3 text-[12px]">
      <p className="text-ds-ink">{value.active.name} · {value.active.phase === 'unconfirmed' ? zh ? '等待对端停止确认' : 'Awaiting stop confirmation' : zh ? '远程窗口已打开' : 'Remote window open'}</p>
      <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={() => void run(() => value.active?.phase === 'unconfirmed' ? api!.confirmClosed() : api!.close())}>
        {value.active.phase === 'unconfirmed' ? zh ? '核对停止' : 'Check cleanup' : zh ? '结束连接' : 'End connection'}
      </button>
    </div></RemoteGroup> : null}
    {tab === 'connect' ? <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-ds-ink">{zh ? '同账号电脑' : 'Your computers'}</span>
        <button type="button" className={REMOTE_BUTTON_CLASS} disabled={!api || !link.signedIn || !link.computerAllowed || busy} onClick={() => void run(() => api!.refresh())}><RefreshCw size={13} />{zh ? '刷新' : 'Refresh'}</button>
      </div>
      {!value && link.signedIn && link.computerAllowed && !error ? <p role="status" className="text-[12px] text-ds-muted">{zh ? '正在查找电脑…' : 'Finding computers…'}</p> : null}
      {value?.devices.map(device => <RemoteGroup key={device.id}><div className="flex flex-wrap items-center gap-3 p-3">
        <Monitor size={19} aria-hidden="true" className="shrink-0 text-ds-muted" />
        <div className="min-w-0 flex-1">
          <div className="break-words text-[13px] font-medium text-ds-ink">{device.name}</div>
          <p className="text-[12px] text-ds-muted">{platformNames[device.platform] ?? device.platform} · {deviceStatus(device, zh)}</p>
        </div>
        <button type="button" className={REMOTE_PRIMARY_BUTTON_CLASS} disabled={busy || Boolean(value.active) || !canOpenComputer(device) || !link.computerAllowed}
          onClick={event => runTrustedUserActivation(event, () => {
            setConnectingId(device.id)
            void run(() => api!.open(device.id)).finally(() => setConnectingId(undefined))
          })}>
          {connectingId === device.id ? zh ? '连接中…' : 'Connecting…' : device.online === null ? zh ? '尝试连接' : 'Try connection' : zh ? '连接桌面' : 'Open desktop'}
        </button>
        {api?.systemLogin && <ComputerSystemLogin device={device} zh={zh} disabled={busy || !link.computerAllowed}
          open={address => { void run(() => api.systemLogin(device.id, address)) }} />}
      </div></RemoteGroup>)}
      {value && !value.devices.length && link.computerAllowed ? <p className="text-[12px] text-ds-muted">{zh ? '尚未发现其他电脑。在另一台电脑上打开 Kun 并登录同一账号后，它会显示在这里。' : 'No other computers found. Open Kun on another computer and sign in with the same account to see it here.'}</p> : null}
    </> : <>
      <RemoteGroup><div className="space-y-2 p-3"><div className="flex items-center gap-2"><span className="flex-1 text-[13px] text-ds-ink">{zh ? '允许桌面访问' : 'Allow desktop access'}</span>
        <button type="button" className={REMOTE_BUTTON_CLASS} disabled={!api || !link.signedIn || busy || hostLoading || (!hosting && !link.computerAllowed)} onClick={event => runTrustedUserActivation(event, () => { void run(() => link.setComputerHost(!hosting)) })}>{hostLoading ? zh ? '正在读取…' : 'Loading…' : hosting ? zh ? '关闭' : 'Turn off' : zh ? '开启' : 'Turn on'}</button>
      </div><p className="text-[12px] text-ds-muted">{zh ? '默认允许同账号电脑查看本机桌面并控制键鼠，无需逐次确认。关闭后将停止访问，重启 Kun 也会保持关闭。此设置不授予聊天、终端或文件权限。' : 'Computers on the same account can view this desktop and control the keyboard and mouse by default. Turning access off stops it and stays in effect after restarting Kun. This does not grant chat, terminal or file access.'}</p></div></RemoteGroup>
      {hosting && desktop.value?.enabled ? <RemoteGroup><fieldset className="space-y-2 p-3 text-[12px]"><legend className="px-1 text-ds-muted">{zh ? '允许分享的显示器' : 'Displays available to share'}</legend>
        {desktop.value.displays.map(item => <label key={item.token} className="flex items-center gap-2"><input type="checkbox" checked={item.allowed}
          disabled={busy || !link.computerAllowed || item.rotation !== 0 || item.allowed && desktop.value!.displays.filter(display => display.allowed).length === 1}
          onChange={event => {
            const tokens = desktop.value!.displays.filter(display => display.token === item.token ? event.target.checked : display.allowed).map(display => display.token)
            void run(() => link.api!.desktopConfigure!({enabled:true,displayTokens:tokens}))
          }} />{item.label || (zh ? '显示器' : 'Display')} · {item.pixelWidth} × {item.pixelHeight}{item.rotation !== 0 ? zh ? '（不支持旋转显示器）' : ' (rotated displays are not supported)' : ''}</label>)}
      </fieldset></RemoteGroup> : null}
      {hosting && link.api?.desktopConfigure ? <ComputerMicrophone status={desktop.value} zh={zh}
        busy={busy || desktop.busy} eligible={link.computerAllowed} configure={value => void run(() => link.api!.desktopConfigure!(value))} /> : null}
      {hosting && link.api?.desktopConfigure && desktop.value?.enabled && desktop.value.desktopFilesSupported ? <RemoteGroup>
        <div className="space-y-1 p-3 text-[12px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={desktop.value.desktopFilesEnabled === true}
              disabled={busy || desktop.busy || (!link.computerAllowed && !desktop.value.desktopFilesEnabled)}
              onChange={event => runTrustedUserActivation(event, () => {
                const displayTokens = desktop.value!.displays.filter(item => item.allowed).map(item => item.token)
                const allowDesktopFiles = event.target.checked
                void run(() => link.api!.desktopConfigure!({ enabled: true, displayTokens, allowDesktopFiles }))
              })} />
            {zh ? '允许电脑发起文件互传' : 'Allow file requests from computers'}
          </label>
          <p className="text-ds-muted">{zh
            ? '仅限有键鼠控制权限的电脑，每个文件都需要本机确认。更改会断开当前连接，重启后需重新开启。'
            : 'Only computers with control access can ask. Confirm each file here. Changing this ends the current session. Re-enable after restart.'}</p>
        </div>
      </RemoteGroup> : null}
      {hosting && canUnlock && desktop.value?.enabled ? <RemoteGroup><div className="space-y-1 p-3 text-[12px]">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={desktop.value.unlockEnabled === true} disabled={busy || !link.computerAllowed}
            onChange={event => runTrustedUserActivation(event, () => {
              const displayTokens = desktop.value!.displays.filter(item => item.allowed).map(item => item.token)
              const allowUnlock = event.target.checked
              void run(() => link.api!.desktopConfigure!({ enabled: true, displayTokens, allowUnlock }))
            })} />
          {zh ? '允许输入 Mac 登录密码解锁' : 'Allow unlocking with the Mac login password'}
        </label>
        <p className="text-ds-muted">{zh
          ? '仅向有解锁权限的设备开放。每次都要输入密码，Kun 不保存密码。解锁后本机也会显示桌面。可在下方限制单台电脑。此开关也影响已授权的手机。'
          : 'Only devices with unlock permission can use this. Kun asks for the password each time and does not save it. Unlocking also shows the desktop here. Limit individual computers below. This switch also affects authorized phones.'}</p>
      </div></RemoteGroup> : null}
      {hosting && desktop.value?.enabled && desktop.value.gameSupported ? <RemoteGroup><fieldset disabled={busy || !link.computerAllowed} className="space-y-2 p-3 text-[12px]">
        <legend>{zh ? '游戏串流（预览）' : 'Game streaming (preview)'}</legend>
        {(['allowGame', 'allowSystemAudio'] as const).map(key => <label key={key} className="flex items-center gap-2">
          <input type="checkbox" disabled={key === 'allowSystemAudio' && !desktop.value?.gameEnabled}
            checked={key === 'allowGame' ? desktop.value?.gameEnabled === true : desktop.value?.systemAudioEnabled === true}
            onChange={event => {
              const displayTokens = desktop.value!.displays.filter(item => item.allowed).map(item => item.token)
              void run(() => link.api!.desktopConfigure!({ enabled: true, displayTokens, [key]: event.target.checked }))
            }} />
          {key === 'allowGame' ? zh ? '允许 1080p60 和游戏鼠标' : 'Allow 1080p60 and game input' : zh ? '同时共享本机播放的声音' : 'Also share system playback audio'}
        </label>)}
      </fieldset></RemoteGroup> : null}
      {hosting && desktop.value?.supported && !desktop.value.displays.length ? <button type="button" className={REMOTE_BUTTON_CLASS}
        onClick={event => runTrustedUserActivation(event, () => { void run(() => api!.enableHost(true)) })}>
        {zh ? '在本机重新选择共享屏幕' : 'Select a shared screen on this computer'}
      </button> : null}
      {desktop.value?.supported && !desktop.value.ready && desktop.value.displays.length > 0 ? <button className={REMOTE_BUTTON_CLASS} onClick={() => desktop.permission('screenRecording')}>{zh ? '检查屏幕录制权限' : 'Check screen recording permission'}</button> : null}
      {desktop.value?.supported && !desktop.value.inputReady ? <button className={REMOTE_BUTTON_CLASS} onClick={() => desktop.permission('accessibility')}>{zh ? '检查辅助功能权限' : 'Check accessibility permission'}</button> : null}
      {requests.map(request => <ComputerApproval key={request.id} name={request.name || request.controllerId}
        zh={zh} canUnlock={canUnlock} disabled={busy || !link.computerAllowed}
        approve={scopes => void run(() => link.api!.confirm(request.id, scopes))} />)}
      {grants.map(grant => <RemoteGroup key={grant.id}><div className="space-y-2 p-3 text-[12px]"><p>{grant.name ?? grant.controllerId}</p>
        <select aria-label={zh ? `${grant.name ?? '电脑'}的桌面权限` : 'Desktop permission'} className="max-w-full rounded-md border border-ds-border-muted bg-ds-elevated px-2 py-1.5 text-ds-ink" disabled={busy || !link.computerAllowed}
          value={canUnlock && grant.scopes?.includes('desktop.unlock') ? 'unlock' : grant.scopes?.includes('desktop.control') ? 'control' : grant.scopes?.includes('desktop.view') ? 'view' : 'none'}
          onChange={event => runTrustedUserActivation(event, () => {
            const value = event.target.value
            void run(async () => {
              if (!await link.setComputerScopes(grant.id, value === 'none' ? [] : computerApprovalScopes(value === 'control' || value === 'unlock', canUnlock && value === 'unlock')))
                throw Error('DESKTOP_AUTHORITY_CHANGED')
            })
          })}>
          <option value="none">{zh ? '尚未允许' : 'Not allowed'}</option><option value="view">{zh ? '仅查看' : 'View only'}</option><option value="control">{zh ? '查看与控制' : 'View and control'}</option>
          {canUnlock && <option value="unlock">{zh ? '查看、控制和密码解锁' : 'View, control and unlock with password'}</option>}
        </select>
        <button type="button" className={`${REMOTE_BUTTON_CLASS} ml-2`} disabled={busy} onClick={() => void run(() => link.api!.revoke(grant.id))}>{zh ? '解除授权' : 'Revoke'}</button>
      </div></RemoteGroup>)}
      {desktop.value?.active ? <button type="button" className={REMOTE_BUTTON_CLASS} onClick={desktop.stop}>{zh ? '立即结束当前访问' : 'End current access'}</button> : null}
    </>}
  </>
}
