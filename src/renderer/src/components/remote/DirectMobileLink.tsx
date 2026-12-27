import { confirmDialog } from '../../lib/confirm-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import { Network } from 'lucide-react'
import type { DirectLinkStatus } from '@shared/direct-link'
import { DIRECT_MOBILE_DEFAULT_SCOPES, type MobileLinkScope } from '@shared/mobile-link-scopes'
import { MobileScopeOptions } from './MobileScopeOptions'
import { REMOTE_BUTTON_CLASS, RemoteCopyButton, RemoteGroup, RemoteSwitch } from './remote-panel-ui'
import { RemoteCompactRow } from './remote-compact-ui'

import type { MobileLink } from './useMobileLink'

export function DirectMobileLink({ onRunningChange, onStatus, hidden, link }: {
  link?: MobileLink
  onRunningChange?(running: boolean): void
  onStatus?(status: DirectLinkStatus | null | undefined): void
  hidden?: boolean
} = {}) {
  const { i18n, t } = useTranslation('common'), zh = i18n.language.startsWith('zh')
  const text = (cn: string, en: string) => zh ? cn : en
  const api = window.kunGui?.mobileLink?.direct
  const [state, setState] = useState<DirectLinkStatus>(), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [open, setOpen] = useState(false), [port, setPort] = useState('0'), [bind, setBind] = useState<'lan' | 'loopback'>('lan')
  const [allowVirtual, setAllowVirtual] = useState(false)
  const [addresses, setAddresses] = useState(''), [ice, setIce] = useState(''), [pairing, setPairing] = useState<{ link: string; expiresAt: number; hostId?: string; previous: string[] }>()
  const [scopes, setScopes] = useState<MobileLinkScope[]>(DIRECT_MOBILE_DEFAULT_SCOPES), [now, setNow] = useState(Date.now())
  const alive = useRef(true), operation = useRef(0)
  const [failed, setFailed] = useState(false)
  useEffect(() => { onStatus?.(failed ? null : state) }, [onStatus, state, failed])
  const [relay, setRelay] = useState(false)
  const owner = link?.account.state.user?.id
  const allowed = !relay || (link?.signedIn && link.mobileAllowed)
  const pairingSession = useRef(0)
  useEffect(() => {
    if (hidden) { setOpen(false); setIce('') }
    if (hidden || !open) { pairingSession.current++; setPairing(undefined) }
  }, [hidden, open])
  useEffect(() => {
    pairingSession.current++
    setPairing(undefined)
    setError('')
  }, [owner, relay, scopes, allowed])
  useEffect(() => {
    if (!pairing) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, pairing.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [pairing])
  const confirmedRunning = state?.running
  useEffect(() => { if (confirmedRunning !== undefined) onRunningChange?.(confirmedRunning) }, [confirmedRunning, onRunningChange])
  const refresh = useCallback(async () => {
    const version = operation.current
    try {
      const value = await api?.status()
      if (alive.current && version === operation.current && value) {
        setFailed(false)
        setState(value)
        setPairing(current => current && (!value.running || (current.hostId && current.hostId !== value.hostId) || value.grants.some(g => !current.previous.includes(g.id))) ? undefined : current)
      }
    } catch { if (alive.current && version === operation.current) setFailed(true) }
  }, [api])
  useEffect(() => {
    if (!api) return
    alive.current = true; operation.current++; void refresh()
    const timer = setInterval(() => { setNow(Date.now()); void refresh() }, 5000)
    return () => { alive.current = false; clearInterval(timer) }
  }, [api, refresh])
  async function run(action: () => Promise<DirectLinkStatus | void>) {
    if (busy) return
    const version = ++operation.current
    setBusy(true); setError('')
    try { const result = await action(); if (alive.current && version === operation.current && result) setState(result) }
    catch (failure) {
      if (alive.current && version === operation.current) setError(relay && /BRIDGE|LOGIN|MEMBERSHIP|VIP/.test(String(failure))
        ? text('未能开启 Kun 远程连接，请检查账号、会员权限和网络。', 'Check your account, membership and network, then retry.') : String(failure).includes('DIRECT_PROFILE_UNAVAILABLE')
        ? text('本机连接配置尚未就绪，请重新读取。', 'Local connection settings are not ready. Retry loading them.') : String(failure).includes('DIRECT_ADDRESS_REQUIRED')
          ? text('仅本机监听时，请先填写手机可以访问的 Tailscale 或隧道地址。', 'For loopback listening, first add a Tailscale or tunnel address reachable from the phone.') : String(failure).includes('PORT_IN_USE')
          ? text('端口已被占用，请换一个端口或填 0 自动选择。', 'This port is in use. Choose another port or use 0 for an automatic port.')
          : text('操作未完成，请检查地址、端口或系统安全存储。', 'Could not complete this action. Check addresses, port and secure storage.'))
    } finally { if (alive.current && version === operation.current) setBusy(false) }
  }
  function edit() {
    if (!open && state) { setPort(String(state.port)); setBind(state.bind); setAddresses(state.addresses.join('\n')); setIce(''); setAllowVirtual(state.allowVirtual === true) }
    setOpen(!open)
  }
  const label = text('手机配对', 'Phone pairing')
  if (!api || hidden) return null
  const field = 'w-full rounded-lg border border-ds-border-muted bg-ds-elevated px-2.5 py-2 text-[12px] text-ds-ink outline-none focus:ring-2 focus:ring-[var(--ds-accent)]'
  return <RemoteGroup>
    <RemoteCompactRow icon={Network} title={label} onOpen={edit} subtitle={state?.bridgeOnline ? text('已开启 · Kun 远程连接在线', 'On · Kun relay online') : text(state?.running ? '已开启 · 扫码连接电脑' : '局域网直连或 Kun 远程连接', state?.running ? 'On · scan to pair' : 'LAN or Kun remote access')}>
      <RemoteSwitch checked={state?.running === true} disabled={!state?.ready || busy} label={label} onToggle={() => void run(async () => {
        setPairing(undefined)
        return api!.configure({ enabled: !state?.running, bind: state?.bind ?? 'lan', port: state?.port ?? 0, addresses: state?.addresses ?? [] })
      })} />
    </RemoteCompactRow>
    {failed ? <button type="button" className={REMOTE_BUTTON_CLASS} onClick={() => void refresh()}>{t('remoteCompact.retry')}</button> : null}
    {error ? <p role="alert" className="px-3 pb-3 text-[12px] text-ds-danger">{error}</p> : null}
    {state && !state.ready ? <div className="space-y-2 px-3 pb-3 text-[12px] text-ds-muted"><p>{text('正在读取本机连接配置。若持续无法读取，请解锁系统安全存储后重试。', 'Loading local connection settings. If this persists, unlock system secure storage and retry.')}</p>
      <button className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={() => void run(() => api.retry())}>{text('重新读取配置', 'Retry loading settings')}</button></div> : null}
    {open ? <div className="space-y-3 px-3 pb-3 text-[12px] text-ds-muted">
      <p>{text('打开手机上的 Kun，点击「扫描二维码」。手机无需登录。', 'Open Kun on your phone and tap Scan QR code. No phone sign-in needed.')}</p>
      <div className="grid gap-2">
        {[false, true].map(remote => <button type="button" key={String(remote)} aria-pressed={remote === relay}
          disabled={busy} onClick={() => setRelay(remote)}
          className={`rounded-xl border p-3 text-left ${relay === remote ? 'border-accent bg-accent-soft' : 'border-ds-border-muted'}`}>
          <strong className="block text-ds-ink">{remote ? text('Kun 远程连接', 'Kun remote access') : text('局域网直连', 'Local network')}</strong>
          {remote ? text('外出时通过 Kun 中继连接。仅电脑需要登录并具备手机远程权益。', 'Use Kun relay away from home. Only the computer needs sign-in and mobile remote access.')
            : text('同一局域网或 Tailscale，无需账号。', 'Same network or Tailscale. No account required.')}
        </button>)}
      </div>
      {relay && !link?.signedIn ? <button type="button" className={REMOTE_BUTTON_CLASS} disabled={!link?.account.api || Boolean(link.account.busy)}
        onClick={() => void link?.account.run('login')}>{text('登录 Kun 以生成远程配对码', 'Sign in to pair remotely')}</button>
        : relay && !allowed ? <p>{text('此账号需要手机远程访问权益。', 'Mobile remote access membership required.')}</p> : null}
      {!state?.running && allowed ? <button className={REMOTE_BUTTON_CLASS} disabled={busy || !state?.ready}
        onClick={() => void run(() => api.configure({ enabled: true, bind, port: Number(port), addresses: state?.addresses ?? [] }))}>
        {bind === 'lan' ? text('开启局域网访问并配对', 'Enable LAN access to pair') : text('开启本机服务', 'Start local service')}</button> : null}
      <details className="space-y-3"><summary className="cursor-pointer">{text('高级设置 · 网络与自建连接', 'Advanced · Network and private connections')}</summary>
      <label className="block space-y-1"><span>{text('监听范围', 'Listen on')}</span><select aria-label={text('监听范围', 'Listen on')} className={field} value={bind} disabled={busy} onChange={event => setBind(event.target.value as 'lan' | 'loopback')}>
        <option value="lan">{text('局域网 / VPN 网卡', 'LAN / VPN interfaces')}</option><option value="loopback">{text('仅本机（供本机隧道转发）', 'Loopback only (local tunnel forwarder)')}</option>
      </select></label>
      <label className="block space-y-1"><span>{text('端口（0 为自动选择）', 'Port (0 selects automatically)')}</span><input className={field} inputMode="numeric" value={port} disabled={busy} onChange={event => setPort(event.target.value)} /></label>
      <label className="block space-y-1"><span>{text('Tailscale 或隧道地址，每行一个', 'Tailscale or tunnel addresses, one per line')}</span><textarea className={field} rows={2} value={addresses} disabled={busy} onChange={event => setAddresses(event.target.value)} placeholder="https://computer.example.ts.net" /></label>
      <details><summary className="cursor-pointer">{text('怎样搭建自己的公网中继？', 'How do I set up my own public relay?')}</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-4">
          <li>{text('在本页选择仅本机监听，端口填 24750。把服务器的 HTTPS 域名填入上方地址，保存并开启连接。', 'Choose loopback and port 24750. Enter your server’s HTTPS address above, save, and turn the connection on.')}</li>
          <li>{text('在服务器上用 Caddy 将 /kun/direct 和 /health 转发到 127.0.0.1:24751。', 'On the server, use Caddy to proxy /kun/direct and /health to 127.0.0.1:24751.')}</li>
          <li>{text('在这台电脑的终端运行下面的命令，换成自己的 SSH 用户和域名。手机打开域名下的 /health 看到 kun-direct 后即可配对。', 'Run this on this computer with your SSH user and domain. When /health on your domain shows kun-direct on the phone, pair it.')}</li>
        </ol>
        <code className="mt-2 block select-text break-all">ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:24751:127.0.0.1:24750 kunrelay@relay.example.com</code>
      </details>
      {state?.virtualSupported || state?.allowVirtual ? <label className="flex items-center gap-2"><input type="checkbox" checked={allowVirtual} disabled={busy} onChange={event => setAllowVirtual(event.target.checked)} />
        {text('允许已获桌面授权的直连手机创建专用显示器', 'Allow paired phones with desktop access to create a mobile display')}</label> : null}
      <details><summary className="cursor-pointer">{text('自建 TURN（可选，仅远程桌面视频需要）', 'Own TURN (optional, for desktop video)')}</summary>
        <p className="my-2">{text(state?.hasIceServers ? '已有配置。留空保留，填写 [] 清除。' : '局域网可直接传画面；跨网络可填写自己的 ICE servers JSON。', state?.hasIceServers ? 'Configured. Leave blank to keep, or enter [] to clear.' : 'LAN video can connect directly. For other networks, enter your own ICE servers JSON.')}</p>
        <textarea aria-label="ICE servers JSON" className={field} rows={3} value={ice} onChange={event => setIce(event.target.value)} />
      </details>
      <button className={REMOTE_BUTTON_CLASS} disabled={busy || !state?.ready} onClick={() => void run(async () => {
        setPairing(undefined)
        return api!.configure({ enabled: state?.running === true, bind, port: Number(port), addresses: addresses.split('\n').map(value => value.trim()).filter(Boolean),
          ...(state?.virtualSupported || state?.allowVirtual ? { allowVirtual } : {}), ...(ice.trim() ? { iceServers: JSON.parse(ice) } : {}) })
      })}>{text('保存连接设置', 'Save connection settings')}</button>
      <p>{text('修改端口或监听范围会重建连接，请同步更新手机保存的地址。', 'Changing the port or interface reconnects clients. Update the saved address on your phone.')}</p>
      </details>
      {state?.running && allowed ? <>
        {state.localAddresses.map(address => <div key={address} className="flex items-center gap-2"><code className="min-w-0 flex-1 break-all">{address}</code><RemoteCopyButton text={address} /></div>)}
        <MobileScopeOptions zh={zh} value={scopes} disabled={busy} onChange={setScopes} persistent excludeScopes={['shares.manage']} />
        <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy || failed} onClick={() => void run(async () => {
          const session = ++pairingSession.current
          setPairing(undefined)
          const value = relay ? await api.pair(scopes, true) : await api.pair(scopes)
          if (alive.current && session === pairingSession.current) {
            setNow(Date.now())
            setPairing({ ...value, hostId: state.hostId, previous: state.grants.map(g => g.id) })
          }
        })}>{text('生成一次性配对码', 'Create one-time pairing code')}</button>
        {pairing && pairing.expiresAt > now ? <div className="space-y-2 rounded-xl border border-ds-border-muted p-3">
          <p role="status">{text('等待手机扫码…', 'Waiting for phone scan…')}</p>
          {pairing.link.length <= 2000 ? <div className="w-fit rounded-lg bg-white p-2"><QRCodeSVG value={pairing.link} size={200} /></div>
            : <p>{text('配对信息较长，请复制后粘贴到手机。', 'Pairing details are too long for a QR code. Copy and paste them into the phone.')}</p>}
          <p>{text('用 Kun 手机端扫描，或复制后粘贴到 App。配对信息 5 分钟内有效，仅能使用一次。', 'Scan in Kun or paste into the app. The pairing link lasts 5 minutes and works once.')}</p>
          <RemoteCopyButton text={pairing.link} />
        </div> : pairing ? <p>{text('配对码已过期，请重新生成。', 'Pairing code expired. Create a new one.')}</p> : null}
      </> : null}
    </div> : null}
    {(open || onStatus) && state?.grants.map(grant => <div key={grant.id} className="flex items-center gap-2 border-t border-ds-border-muted px-3 py-2 text-xs text-ds-muted">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{grant.name} · {grant.relay ? text('Kun 远程', 'Kun remote') : text('直连', 'Direct')} · {grant.online ? text('在线', 'Online') : text('已配对 · 离线', 'Paired · Offline')}</span>
        <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={async () => {
          if (await confirmDialog(t('remoteCompact.revokeQuestion'), grant.name, t('remoteCompact.revoke'))) void run(() => api.revoke(grant.id))
        }}>{t('remoteCompact.revoke')}</button>
      </div>)}
  </RemoteGroup>
}
