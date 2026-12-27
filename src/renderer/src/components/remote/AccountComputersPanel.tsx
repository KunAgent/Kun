import { confirmDialog } from '../../lib/confirm-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Monitor, RefreshCw } from 'lucide-react'
import { REMOTE_MACHINE_LIMIT, type AccountComputer, type AccountComputersApi, type AccountComputersStatus } from '@shared/account-computers'
import { RemoteCompactRow, RemoteDetailHeader } from './remote-compact-ui'
import { REMOTE_BUTTON_CLASS, RemoteGroup } from './remote-panel-ui'
import { remoteMachineLimitMessage } from '../../computer-viewer/errors'

const platforms: Record<string, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android' }

function errorMessage(error: unknown, zh: boolean) {
  const code = String(error)
  if (code.includes('ACCOUNT_COMPUTERS_UNSUPPORTED'))
    return zh ? '服务器暂不支持账号设备管理，本机也无法读取旧版设备列表。请稍后刷新。' : 'This server does not support account management yet, and this computer cannot load the legacy list. Refresh later.'
  if (code.includes(REMOTE_MACHINE_LIMIT)) return remoteMachineLimitMessage(zh)
  if (code.includes('vip_mobile_remote_required'))
    return zh ? '添加远控电脑需要有效的 Plus、Pro 或 Max 会员。' : 'Adding a remote computer requires an active Plus, Pro, or Max membership.'
  if (code.includes('SECURE_STORAGE_REQUIRED'))
    return zh ? '无法读取本机远控身份，请解锁系统安全存储后重试。' : 'Unlock the system credential store and try again.'
  return zh ? '无法完成设备操作，请检查登录状态和网络后重试。' : 'Could not manage remote computers. Check your sign-in and connection, then try again.'
}

function status(device: AccountComputer, zh: boolean) {
  if (device.withinQuota === false) return zh ? '超出额度，已暂停远控' : 'Remote access paused. Over the limit.'
  if (!device.enabled) return zh ? '远控已关闭' : 'Remote access is off'
  if (device.online === true) return zh ? '在线' : 'Online'
  if (device.online === false) return zh ? '离线' : 'Offline'
  return zh ? '在线状态待确认' : 'Presence unknown'
}

export function AccountComputersPanel({ api, zh, onBack }: { api: AccountComputersApi; zh: boolean; onBack(): void }) {
  const [value, setValue] = useState<AccountComputersStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef(0), pending = useRef(false)
  const refresh = useCallback(async () => {
    if (pending.current) return
    const id = ++generation.current
    try {
      const next = await api.list()
      if (generation.current === id) { setValue(next); setError('') }
    } catch (failure) {
      if (generation.current === id) setError(errorMessage(failure, zh))
    }
  }, [api, zh])
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { ++generation.current; window.removeEventListener('focus', refresh) }
  }, [refresh])
  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    const id = ++generation.current
    setBusy(true); setError('')
    try {
      await action()
      const next = await api.list()
      if (generation.current === id) setValue(next)
    } catch (failure) {
      if (generation.current === id) setError(errorMessage(failure, zh))
    } finally {
      pending.current = false
      if (generation.current === id) setBusy(false)
    }
  }

  const current = value?.devices.find(device => device.id === value.currentId)
  const quota = value?.quota
  const full = !!quota && quota.used >= quota.limit
  return <>
    <RemoteDetailHeader title={zh ? '账号远控电脑' : 'Account remote computers'} onBack={onBack}>
      <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy} onClick={() => void refresh()}>
        <RefreshCw size={13} aria-hidden />{zh ? '刷新' : 'Refresh'}
      </button>
    </RemoteDetailHeader>
    {error ? <p role="alert" className="text-[12px] text-ds-danger">{error}</p> : null}
    {value ? <>
      <p className="text-[12px] text-ds-muted">{quota
        ? zh ? `已登记 ${quota.used} / ${quota.limit} 台电脑` : `${quota.used} of ${quota.limit} computers registered`
        : zh ? '当前服务器仅支持查看列表，暂时无法添加或移除电脑。' : 'Read-only list. This server does not yet support adding or removing computers.'}</p>
      {value.devices.length > 0 ? <RemoteGroup>{value.devices.map(device => {
        const self = device.id === value.currentId
        return <RemoteCompactRow key={device.id} icon={Monitor}
          title={self ? `${device.name} · ${zh ? '本机' : 'This computer'}` : device.name}
          subtitle={`${platforms[device.platform] ?? device.platform} · ${status(device, zh)}`}>
          {quota ? <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy}
            aria-label={zh ? `移除${self ? '本机' : device.name}` : `Remove ${self ? 'this computer' : device.name}`}
            onClick={async () => {
              const question = zh ? `从账号移除「${device.name}」？该电脑的账号远控连接将断开，重新加入后需要重新授权。`
                : `Remove “${device.name}” from your account? Remote connections to it will end, and you'll need to authorize it again after re-adding it.`
              if (await confirmDialog(question, undefined, zh ? '移除' : 'Remove')) void run(() => api.remove(device.id))
            }}>{zh ? '移除' : 'Remove'}</button> : null}
        </RemoteCompactRow>
      })}</RemoteGroup> : <p className="text-[12px] text-ds-muted">{zh ? '暂无已登记的远控电脑。' : 'No remote computers are registered.'}</p>}
      {!current && quota && quota.limit > 0 ? <>
        <button type="button" className={REMOTE_BUTTON_CLASS} disabled={busy || full} onClick={() => void run(() => api.addCurrent())}>
          {zh ? '加入本机' : 'Add this computer'}
        </button>
        <p className="text-[12px] text-ds-muted">{full ? remoteMachineLimitMessage(zh)
          : zh ? '加入后可在远程访问设置中开启本机远控。' : 'After adding this computer, turn on access in remote settings.'}</p>
      </> : null}
    </> : !error ? <p role="status" className="text-[12px] text-ds-muted">{zh ? '正在读取已登记电脑…' : 'Loading registered computers…'}</p> : null}
  </>
}
