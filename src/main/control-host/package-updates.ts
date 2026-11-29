import { CONTROL_PACKAGE_MEMBERSHIP_REQUIRED } from '../../shared/control-package'
import { hasKunAccountSession, type KunAccountState } from '../../shared/kun-account'
import { readAccountEntitlements } from '../account-entitlements'
import type { ArtAccountAccess } from '../art-assets/account-access'

function accountId(state: KunAccountState): string | undefined {
  return hasKunAccountSession(state) ? state.user?.id : undefined
}

/** Package operations are serialized by ControlPackageAccess. Only the active operation may use the feed. */
export class ControlPackageUpdates {
  private grant?: { signal: AbortSignal; expiresAt: number }

  constructor(private readonly account: ArtAccountAccess, private readonly request: typeof fetch) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const owner = accountId(await this.account.getState())
    if (!owner) throw Error(CONTROL_PACKAGE_MEMBERSHIP_REQUIRED)

    const session = new AbortController()
    const revoke = () => session.abort(Error('ACCOUNT_CHANGED'))
    const unsubscribe = this.account.onState(state => { if (accountId(state) !== owner) revoke() })
    const unsubscribeEnding = this.account.onSessionEnding?.(async () => revoke())
    try {
      const value = await readAccountEntitlements(this.account, this.request)
      session.signal.throwIfAborted()
      if (value.userId !== owner) throw Error('ACCOUNT_CHANGED')
      const expiresAt = value.expiresAt === null ? Infinity : Date.parse(value.expiresAt)
      if (!value.features.mobileRemote || expiresAt <= Math.max(Date.now(), Date.parse(value.checkedAt))) {
        throw Error(CONTROL_PACKAGE_MEMBERSHIP_REQUIRED)
      }
      this.grant = { signal: session.signal, expiresAt }
      try { return await operation() }
      finally { this.grant = undefined }
    } finally {
      unsubscribe()
      unsubscribeEnding?.()
    }
  }

  // Each feed fetch also checks session lifetime; the signed feed never receives an account token.
  fetch: typeof fetch = async (input, init) => {
    const grant = this.grant
    if (!grant || grant.expiresAt <= Date.now()) throw Error(CONTROL_PACKAGE_MEMBERSHIP_REQUIRED)
    grant.signal.throwIfAborted()
    const signal = init?.signal ? AbortSignal.any([grant.signal, init.signal]) : grant.signal
    return this.request(input, { ...init, signal })
  }
}
