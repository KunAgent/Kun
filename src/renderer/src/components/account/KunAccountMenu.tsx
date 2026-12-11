import { VipEntitlements } from './VipEntitlements'
import { useState, type ReactElement, type ReactNode } from 'react'
import { ArrowUpRight, Camera, LoaderCircle, LockKeyhole, LogIn, LogOut, RefreshCw, Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { KunAccountState } from '@shared/kun-account'
import type { KunAccountAction } from './useKunAccount'
import { kunAccountErrorCopy } from './kun-account-view'
import { KunAccountSky } from './KunAccountPanel'
import { useKunRuntimeStatus } from './SidebarAccountCard'
import { AccountAvatarPicker, AccountFace } from './AccountAvatarPicker'

type MenuProps = {
  state: KunAccountState
  busy: KunAccountAction | null
  titleId: string
  onAction: (action: KunAccountAction) => void
}

function Row({ icon, label, hint, trailing, disabled, onClick }: {
  icon: ReactNode; label: string; hint?: string; trailing?: ReactNode; disabled?: boolean; onClick: () => void
}): ReactElement {
  return (
    <button type="button" className="kun-account-row" disabled={disabled} onClick={onClick}>
      {icon}
      <span>{label}{hint ? <small>{hint}</small> : null}</span>
      {trailing}
    </button>
  )
}

function MenuFoot({ children }: { children?: ReactNode }): ReactElement {
  const runtime = useKunRuntimeStatus()
  return (
    <div className="kun-account-menu-foot">
      <span><i data-runtime={runtime.connection} aria-hidden="true" />{runtime.label}</span>
      {children}
    </div>
  )
}

export function KunAccountMenu({ state, busy, titleId, onAction, platform, refreshed, manageFailed, onManage, onOpenSettings }: MenuProps & {
  platform: string; refreshed: boolean; manageFailed: boolean; onManage: () => void; onOpenSettings?: () => void
}): ReactElement | null {
  const { t } = useTranslation('common')
  const [picking, setPicking] = useState(false)
  const user = state.user
  if (!user) return null
  const signingOut = busy === 'logout'
  return (
    <div className="kun-account-view kun-account-menu" key="menu">
      <div className="kun-account-menu-head">
        <span className="kun-account-glow is-a" aria-hidden="true" />
        <span className="kun-account-glow is-b" aria-hidden="true" />
        <button type="button" className="kun-account-menu-face" data-kun-avatar-edit aria-expanded={picking}
          aria-label={t('kunAccountAvatarChange')} title={t('kunAccountAvatarChange')} onClick={() => setPicking((value) => !value)}>
          <AccountFace user={user} size={46} />
          <span className="kun-account-menu-face-badge" aria-hidden="true"><Camera size={11} strokeWidth={2.2} /></span>
        </button>
        <span className="kun-account-menu-who">
          <strong id={titleId}>{user.name || user.email}</strong>
          <span>{user.email}</span>
        </span>
      </div>
      {picking ? <AccountAvatarPicker user={user} /> : null}
      <VipEntitlements owner={user.id} />
      {state.error ? (
        <div className="kun-account-warning" role="alert">
          <span>{t('kunAccountSyncWarning')}</span>
          <button type="button" disabled={busy !== null} onClick={() => onAction('refresh')}>{t('kunAccountRetry')}</button>
        </div>
      ) : null}
      {refreshed && !state.error ? <p className="kun-account-note" role="status">{t('kunAccountRefreshed')}</p> : null}
      {manageFailed ? <p className="kun-account-warning" role="alert"><span>{t('kunAccountManageFailed')}</span></p> : null}
      <div className="kun-account-rows" role="group" aria-label={t('kunAccountLabel')}>
        {onOpenSettings ? (
          <Row icon={<Settings size={16} aria-hidden="true" />} label={t('settings')} hint={t('kunAccountMenuSettingsHint')} onClick={onOpenSettings} />
        ) : null}
        <Row icon={<ArrowUpRight size={16} aria-hidden="true" />} label={t('kunAccountManage')} disabled={signingOut}
          trailing={<span className="kun-account-row-tag">{t('kunAccountMenuBrowser')}</span>} onClick={onManage} />
        <Row icon={busy === 'refresh' ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
          label={t('kunAccountRefresh')} disabled={busy !== null} onClick={() => onAction('refresh')} />
        <Row icon={signingOut ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <LogOut size={16} aria-hidden="true" />}
          label={signingOut ? t('kunAccountSigningOut') : t('kunAccountSignOut')} hint={signingOut ? undefined : t('kunAccountSignOutHint')}
          disabled={busy !== null} onClick={() => onAction('logout')} />
      </div>
      <MenuFoot>
        <span><LockKeyhole size={13} aria-hidden="true" />{platform === 'darwin' ? t('kunAccountKeychainShort') : t('kunAccountCredentialShort')}</span>
      </MenuFoot>
    </div>
  )
}

export function KunAccountGuestMenu({ state, busy, titleId, onAction, platform }: MenuProps & { platform: string }): ReactElement {
  const { t } = useTranslation('common')
  const problem = state.error && state.error !== 'unavailable' && state.error !== 'cancelled' ? kunAccountErrorCopy(state.error, platform) : null
  return (
    <div className="kun-account-view kun-account-guest" key="guest">
      <KunAccountSky art="greet" chip={t('kunAccountCardSignedOut')} />
      <div className="kun-account-body">
        <h2 id={titleId} className="kun-account-title">{t('kunAccountSignInLabel')}</h2>
        {problem ? <p className="kun-account-warning" role="alert"><span>{t(problem.title)}</span></p> : null}
        <div className="kun-account-actions">
          <button type="button" className="kun-account-button is-grow" disabled={busy === 'login'} onClick={() => onAction('login')}>
            {busy === 'login' ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <LogIn size={14} aria-hidden="true" />}
            {t('kunAccountGuestSignIn')}
          </button>
        </div>
      </div>
      <MenuFoot />
    </div>
  )
}
