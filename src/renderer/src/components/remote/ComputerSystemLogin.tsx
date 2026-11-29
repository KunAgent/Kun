import { useState } from 'react'
import { systemLoginProtocol, type ComputerDevice } from '@shared/computer-access'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import { REMOTE_BUTTON_CLASS } from './remote-panel-ui'

export function ComputerSystemLogin({ device, zh, disabled, open }: {
  device: ComputerDevice; zh: boolean; disabled: boolean; open(address: string): void
}) {
  const [expanded, setExpanded] = useState(false), [address, setAddress] = useState(device.name)
  const protocol = systemLoginProtocol(device.platform)
  if (!protocol) return null
  const name = protocol === 'vnc' ? (zh ? '屏幕共享' : 'Screen Sharing') : (zh ? '系统远程桌面' : 'Remote Desktop')
  return <>
    <button type="button" className={REMOTE_BUTTON_CLASS} aria-expanded={expanded} disabled={disabled}
      onClick={() => setExpanded(!expanded)}>{zh ? '系统登录' : 'System sign-in'}</button>
    {expanded && <div className="w-full space-y-2 border-t border-ds-border pt-2 text-[12px]">
      <p className="text-ds-muted">{zh
        ? `需在同一局域网或 VPN 内访问，对端须已开启${name}。在系统客户端输入远端账号和密码。`
        : `The host must have ${name} enabled and be reachable on your LAN or VPN. Sign in in the system client.`}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">{zh ? '电脑地址' : 'Computer address'}
          <input value={address} onChange={event => setAddress(event.target.value)} maxLength={260} autoComplete="off"
            className="rounded border border-ds-border bg-transparent px-2 py-1" placeholder={zh ? '主机名或 IP' : 'Hostname or IP'} />
        </label>
        <button type="button" disabled={disabled || !address.trim()} className={REMOTE_BUTTON_CLASS}
          onClick={event => runTrustedUserActivation(event, () => open(address.trim()))}>{zh ? '打开' + name : 'Open ' + name}</button>
      </div>
    </div>}
  </>
}
