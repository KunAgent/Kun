import type { ReactElement, Ref } from 'react'
import { ChevronUp, ChevronsUpDown, LogIn } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { KunAccountState } from '@shared/kun-account'
import { useChatStore } from '../../store/chat-store'
import { useRoomUserProfileSync } from '../rooms/room-user-profile'
import { useWardrobe } from '../rooms/room-wardrobe'
import { kunAccountBadge, kunAccountCardCopy } from './kun-account-view'
import { AccountFace } from './AccountAvatarPicker'

export type KunRuntimeConnection = 'ready' | 'checking' | 'idle' | 'offline'

const RUNTIME_KEYS = {
  ready: 'sidebarKunStatusReady',
  checking: 'sidebarKunStatusStarting',
  idle: 'sidebarKunStatusStarting',
  offline: 'sidebarKunStatusOffline'
} as const

/** Kun's runtime state as one short line: "Kun · Ready". */
export function useKunRuntimeStatus(): { connection: KunRuntimeConnection; label: string } {
  const { t } = useTranslation('common')
  const connection = useChatStore((state) => state.runtimeConnection) as KunRuntimeConnection
  return { connection, label: `Kun · ${t(RUNTIME_KEYS[connection] ?? RUNTIME_KEYS.checking)}` }
}

export type SidebarAccountCardProps = {
  /** `mini` is the face alone, the account entry of the Focus mode row. */
  variant: 'card' | 'compact' | 'mini'
  state: KunAccountState
  open: boolean
  panelId?: string
  cardRef: Ref<HTMLDivElement>
  triggerRef: Ref<HTMLButtonElement>
  onToggle: () => void
  onLogin: () => void
}

/**
 * Keep the same trigger and portrait while the dock folds. The corner dot tracks
 * Kun's runtime, not the account's sign-in state.
 */
export function SidebarAccountCard({ variant, state, open, panelId, cardRef, triggerRef, onToggle, onLogin }: SidebarAccountCardProps): ReactElement {
  const { t } = useTranslation('common')
  const runtime = useKunRuntimeStatus()
  // Keep account rewards and avatar edit permissions in sync without mounting reward UI.
  useWardrobe()
  useRoomUserProfileSync()
  const compact = variant === 'compact'
  const mini = variant === 'mini'
  const loading = state.status === 'loading'
  const busy = state.status === 'authorizing'
  const user = state.user
  const signIn = !user && !busy && !loading
  const copy = kunAccountCardCopy(state)
  // The one-line form has no room for the sign-in button, so its title says what a click leads to.
  const name = compact && signIn ? t('kunAccountSignInLabel') : copy.title ? t(copy.title) : user?.name || user?.email || ''
  const hint = copy.hint ? t(copy.hint) : user?.email ?? ''
  const label = [t('kunAccountOpenMenu', { name }), compact ? '' : hint, runtime.label].filter(Boolean).join('. ')
  const Chevron = compact ? ChevronsUpDown : ChevronUp
  return (
    <div
      ref={cardRef}
      className="kun-account-card"
      data-kun-account-card
      data-variant={variant}
      data-account={loading ? 'loading' : busy ? 'busy' : user ? 'signed-in' : 'signed-out'}
      data-open={open || undefined}
    >
      <button
        ref={triggerRef}
        type="button"
        className="kun-account-card-main"
        data-kun-account-login
        data-cursor-spotlight-target
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={loading ? t('kunAccountLabel') : `${label}. ${t('kunAccountCardOpen')}`}
        title={user ? `${user.name} · ${user.email}` : undefined}
        disabled={loading}
        onClick={onToggle}
      >
        {loading ? (
          <>
            <span className="kun-account-card-skeleton is-face" aria-hidden="true" />
            <span className="kun-account-card-text" aria-hidden="true" style={{ gap: 6 }}>
              <span className="kun-account-card-skeleton" style={{ width: 64, height: 10 }} />
              {compact ? null : <span className="kun-account-card-skeleton" style={{ width: 120, height: 8 }} />}
            </span>
          </>
        ) : (
          <>
            <span className="kun-account-card-face" aria-hidden="true">
              <AccountFace user={user} size={compact ? 22 : user ? 48 : 32} />
              <i className="kun-account-presence" data-runtime={runtime.connection} title={runtime.label} />
            </span>
            <span className="kun-account-card-text" aria-hidden={mini || undefined}>
              <span className="kun-account-card-name">{name}</span>
              {compact ? null : <span className="kun-account-card-hint" data-tone={copy.tone}>{hint}</span>}
            </span>
            {busy ? <span className="kun-account-spinner" aria-hidden="true" />
              : signIn && !compact ? null
                : <Chevron className="kun-account-card-chevron" size={compact ? 14 : 16} strokeWidth={1.75} aria-hidden="true" />}
          </>
        )}
      </button>
      {signIn && !compact ? (
        <button type="button" className="kun-account-card-login" data-badge={kunAccountBadge(state) === 'attention' || undefined} onClick={onLogin}>
          <LogIn size={13} aria-hidden="true" />{t('kunAccountSignIn')}
        </button>
      ) : null}
    </div>
  )
}
