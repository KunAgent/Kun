import { confirmDialog } from '../../lib/confirm-dialog'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MOBILE_DEFAULT_SCOPES, type MobileLinkScope } from '@shared/mobile-link-scopes'
import type { MobileLinkStatus } from '@shared/mobile-link'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import type { MobileLink } from './useMobileLink'
import { MobileScopeOptions, selectMobileScope } from './MobileScopeOptions'
import { desktopConsent, mobileRequirement } from './remote-access-state'
import { REMOTE_BUTTON_CLASS, REMOTE_PRIMARY_BUTTON_CLASS, RemoteGroup, RemoteSwitch } from './remote-panel-ui'
import { RemoteCompactRow, REMOTE_FOCUS } from './remote-compact-ui'

const scopeKey = (scopes: MobileLinkScope[]) => [...scopes].sort().join(',')

export function MobileGrantRow({ link, grant, onDirtyChange }: {
  link: MobileLink; grant: MobileLinkStatus['grants'][number]; onDirtyChange?(dirty: boolean): void
}) {
  const { t } = useTranslation('common')
  const { zh, busy, revoke, setScopes } = link
  const approved = grant.scopes ?? MOBILE_DEFAULT_SCOPES
  const serialized = scopeKey(approved)
  const [draft, setDraft] = useState<MobileLinkScope[]>(approved)
  const [saved, setSaved] = useState<string>()
  const [saveFailed, setSaveFailed] = useState(false)
  const dirty = scopeKey(draft) !== serialized
  const dirtyRef = useRef(dirty)
  useEffect(() => {
    // Polling must not overwrite a permission draft being edited.
    if (!dirtyRef.current) setDraft(serialized.split(',').filter(Boolean) as MobileLinkScope[])
  }, [serialized])
  useEffect(() => { dirtyRef.current = dirty }, [dirty])
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  const change = (value: MobileLinkScope[]) => { setDraft(value); setSaved(undefined); setSaveFailed(false) }
  async function save() {
    setSaveFailed(false)
    if (await setScopes(grant.id, draft)) setSaved(scopeKey(draft))
    else setSaveFailed(true)
  }
  const savedLevel = desktopConsent(approved)
  return <>
    {!link.mobileAllowed ? <p role="status" className="text-[12px] text-ds-muted">{mobileRequirement(link, t)}</p> : null}
    <RemoteGroup>
      <div className="flex min-h-11 items-center justify-between gap-2 px-3 text-[13px]">
        <span className="font-medium text-ds-ink">{t('remoteCompact.basic')}</span><span className="text-[12px] text-ds-muted">{t('remoteCompact.basicValue')}</span>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-2 px-3 text-[13px]">
        <span className="font-medium text-ds-ink">{t('remoteCompact.desktop')}</span>
        <span className="text-[12px] text-ds-muted">{t(savedLevel === 'control' ? 'remoteCompact.desktopIncluded' : savedLevel === 'view' ? 'remoteCompact.savedView' : 'remoteCompact.masterEnablesDesktop')}</span>
      </div>
      {draft.includes('desktop.control') ? <RemoteCompactRow title={zh ? '锁屏时手动输密码解锁' : 'Manual lock-screen unlock'}
        subtitle={zh ? '每次手输 Mac 登录密码，不保存' : 'Manual password entry each time; never saved'}>
        <RemoteSwitch checked={draft.includes('desktop.unlock')} disabled={Boolean(busy) || !link.mobileAllowed}
          label={zh ? '锁屏时手动输密码解锁' : 'Manual lock-screen unlock'}
          onToggle={() => change(selectMobileScope(draft, 'desktop.unlock', !draft.includes('desktop.unlock')))} />
      </RemoteCompactRow> : null}
      <MobileScopeOptions zh={zh} value={draft} onChange={change} disabled={Boolean(busy) || !link.mobileAllowed} includeDesktop={false} />
    </RemoteGroup>
    {saveFailed ? <p role="alert" className="text-[12px] text-ds-danger">{zh ? '权限未保存，请重试；手机仍按原权限连接。' : 'Permissions were not saved. The phone still uses its previous permissions.'}</p> : null}
    {!dirty && saved === serialized ? <p role="status" className="text-[12px] text-ds-muted">{zh ? '权限已保存，手机可重新检查电脑状态。' : 'Permissions saved. Recheck the computer on your phone.'}</p> : null}
    <button type="button" className={`self-start rounded-md py-1 text-[12px] text-ds-danger disabled:opacity-50 ${REMOTE_FOCUS}`}
      disabled={Boolean(busy)} onClick={async () => { if (await confirmDialog(t('remoteCompact.revokeQuestion'), grant.name, t('remoteCompact.revoke'))) revoke(grant.id) }}>{t('remoteCompact.revoke')}</button>
    {dirty ? <div className="sticky bottom-0 -mx-4 -mb-5 mt-2 flex flex-wrap items-center gap-2 border-t border-ds-border-muted bg-ds-sidebar px-4 py-3">
      <span role="status" className="min-w-0 flex-1 text-[12px] text-ds-muted">{t('remoteCompact.dirty')}</span>
      <button type="button" className={REMOTE_BUTTON_CLASS} disabled={Boolean(busy)} onClick={() => change([...approved])}>{t('remoteAccessCancel')}</button>
      <button type="button" className={REMOTE_PRIMARY_BUTTON_CLASS} disabled={Boolean(busy) || !link.mobileAllowed}
        onClick={event => runTrustedUserActivation(event, () => { void save() })}>{t('remoteCompact.savePermissions')}</button>
    </div> : null}
  </>
}
