import { useState } from 'react'
import { Monitor } from 'lucide-react'
import type { MobileLinkScope } from '@shared/mobile-link-scopes'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import { RemoteGroup, REMOTE_PRIMARY_BUTTON_CLASS } from './remote-panel-ui'
import { REMOTE_DETAIL_TEXT, REMOTE_FOCUS } from './remote-compact-ui'

export function computerApprovalScopes(control: boolean, unlock: boolean): MobileLinkScope[] {
  if (!control) return ['desktop.view']
  return unlock ? ['desktop.view', 'desktop.control', 'desktop.unlock'] : ['desktop.view', 'desktop.control']
}

export function ComputerApproval({ name, zh, canUnlock, disabled, approve }: {
  name: string; zh: boolean; canUnlock: boolean; disabled: boolean; approve(scopes: MobileLinkScope[]): void
}) {
  const [control, setControl] = useState(false)
  const [unlock, setUnlock] = useState(false)
  return <RemoteGroup><fieldset className="min-w-0 space-y-2.5 p-3" disabled={disabled}>
    <div className="flex items-center gap-2 text-[13px] font-medium text-ds-ink">
      <Monitor aria-hidden size={16} className="shrink-0 text-ds-muted" />
      <span><bdi>{name}</bdi> · {zh ? '请求访问本机桌面' : 'Requests desktop access'}</span>
    </div>
    <div role="group" aria-label={zh ? '选择桌面权限' : 'Choose access'} className="grid grid-cols-2 gap-1 rounded-xl bg-ds-sidebar p-1">
      {[false, true].map(mode => <button key={String(mode)} type="button" aria-pressed={mode === control}
        className={`min-h-8 rounded-lg px-1 py-1 text-[12px] ${REMOTE_FOCUS} ${mode === control ? 'bg-ds-card font-medium text-ds-ink shadow-sm' : 'text-ds-muted hover:bg-ds-hover'}`}
        onClick={() => { setControl(mode); if (!mode) setUnlock(false) }}>
        {mode ? zh ? '观看与控制' : 'View and control' : zh ? '仅观看' : 'View only'}
      </button>)}
    </div>
    {control && canUnlock ? <label className="flex min-h-8 items-center gap-2 text-[12px] text-ds-ink">
      <input type="checkbox" checked={unlock} onChange={event => setUnlock(event.target.checked)} />
      {zh ? '另允许输入本机密码解锁' : 'Also allow unlock with the computer password'}
    </label> : null}
    <p className={REMOTE_DETAIL_TEXT}>{zh ? '此授权会保留，可在设备列表中更改或撤销。' : 'Access stays on until changed or revoked in the device list.'}</p>
    <button type="button" className={`${REMOTE_PRIMARY_BUTTON_CLASS} ${REMOTE_FOCUS}`} disabled={disabled}
      onClick={event => runTrustedUserActivation(event, () => approve(computerApprovalScopes(control, canUnlock && unlock)))}>
      {zh ? '授权此设备' : 'Authorize device'}
    </button>
  </fieldset></RemoteGroup>
}
