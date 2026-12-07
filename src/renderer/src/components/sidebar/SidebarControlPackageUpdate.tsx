import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { KubaiRadio as Radio } from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { ControlPackageApi, ControlPackageStatus } from '@shared/control-package'
import { hasKunAccountSession } from '@shared/kun-account'
import { useAccountEntitlements } from '../account/useAccountEntitlements'
import { useKunAccount } from '../account/useKunAccount'
import { ControlPackageCard } from '../remote/ControlPackageCard'
import { SidebarUpdateChip } from './SidebarGuiUpdate'

export function SidebarControlPackageUpdate() {
  const bridge = window.kunGui
  const api = bridge?.mobileLink?.controlPackage
  if (bridge?.isRemoteWeb || !bridge?.kunAccount || !api) return null
  return <MemberUpdate api={api} />
}

function MemberUpdate({ api }: { api: ControlPackageApi }) {
  const { state } = useKunAccount()
  const owner = hasKunAccountSession(state) ? state.user?.id ?? null : null
  const { value } = useAccountEntitlements(owner)
  if (!owner || !value?.features.mobileRemote || (value.expiresAt && Date.parse(value.expiresAt) <= Date.now())) return null
  return <ControlPackageUpdate key={owner} api={api} />
}

function ControlPackageUpdate({ api }: { api: ControlPackageApi }) {
  const { i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [status, setStatus] = useState<ControlPackageStatus>()
  useEffect(() => {
    let active = true, revision = 0
    function refresh() {
      const current = ++revision
      void api.status().then(next => {
        if (active && current === revision) setStatus(next)
      }).catch(() => {
        if (active && current === revision) setStatus(undefined)
      })
    }
    const unsubscribe = api.onStatusChanged(refresh)
    refresh()
    return () => { active = false; unsubscribe() }
  }, [api])

  const visible = Boolean(status?.version && (
    ['available', 'downloading', 'verifying', 'waiting_for_idle', 'activating'].includes(status.phase) ||
    (status.candidateVersion && ['ready', 'checking'].includes(status.phase))
  ))
  const label = zh ? '远控更新' : 'Remote update'
  const title = zh ? '远程控制包' : 'Remote control package'
  return <SidebarUpdateChip label={label} title={status?.candidateVersion ? `${title} v${status.candidateVersion}` : title}
    phase={status?.phase ?? 'idle'} dormant={!visible} icon={<Radio className="ds-sidebar-update-chip-icon" aria-hidden />}>
    {({ titleId, cardRef, close }) => (
      <div className="ds-sidebar-update-card" role="dialog" aria-labelledby={titleId} ref={cardRef}>
        <ControlPackageCard zh={zh} popover={{ titleId, closeButton: (
          <button type="button" className="ds-sidebar-update-card-close" onClick={close} aria-label={zh ? '关闭' : 'Close'}>
            <X size={16} aria-hidden />
          </button>
        ) }} />
      </div>
    )}
  </SidebarUpdateChip>
}
