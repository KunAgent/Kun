import { Mic } from 'lucide-react'
import type { DesktopAccessStatus, DesktopConfiguration } from '@shared/remote-desktop'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import { RemoteCompactRow } from './remote-compact-ui'
import { RemoteGroup, RemoteSwitch } from './remote-panel-ui'

export function ComputerMicrophone({ status, busy, eligible, zh, configure }: {
  status?: DesktopAccessStatus; busy: boolean; eligible: boolean; zh: boolean; configure(value: DesktopConfiguration): void
}) {
  const enabled = status?.microphoneEnabled === true
  const label = zh ? '允许传入麦克风' : 'Allow remote microphone'
  const platform = window.kunGui?.platform
  const input = platform === 'darwin' ? 'BlackHole 2ch' : platform === 'win32' ? 'CABLE Output' : 'BlackHole 2ch / CABLE Output'
  const reason = !status ? zh ? '正在读取权限…' : 'Checking permissions…'
    : status.reason === 'CONTROL_PACKAGE_NOT_INSTALLED' ? zh ? '请先安装控制包。' : 'Install the control package first.'
    : !status.enabled ? zh ? '请先开启桌面访问。' : 'Turn on desktop access first.'
    : !status.microphoneSupported ? zh ? '当前系统或控制包不支持传入麦克风。' : 'Unavailable on this system or control package.'
    : !eligible && !enabled ? zh ? '需要电脑远控权限。' : 'Computer access is required.' : ''
  return <RemoteGroup><RemoteCompactRow icon={Mic} title={label} subtitle={reason || <span>
    {zh ? `接管者须手动开启。本机应用的输入设备请选择 ${input}。` : `The controller must start sharing. Select ${input} as the input in your app here.`}
    {status?.active && <strong className="mt-1 block font-medium text-ds-danger">{zh ? '更改将断开当前连接。' : 'Changing this ends the current session.'}</strong>}
  </span>}>
    <RemoteSwitch checked={enabled} label={label} disabled={busy || (!!reason && !enabled)}
      onToggle={event => runTrustedUserActivation(event, () => {
        if (!status?.enabled || busy || (reason && !enabled)) return
        const displayTokens = status.displays.filter(item => item.allowed).map(item => item.token)
        configure({ enabled: true, displayTokens, allowMicrophone: !enabled,
          ...(status.virtualSupported ? { allowVirtual: status.virtualEnabled === true } : {}) })
      })} />
  </RemoteCompactRow></RemoteGroup>
}
