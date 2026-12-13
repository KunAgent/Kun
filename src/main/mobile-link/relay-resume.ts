import type { ArtAccountAccess } from '../art-assets/account-access'
import { hasKunAccountSession, type KunAccountState } from '../../shared/kun-account'
import type { MobileLinkStatus } from '../../shared/mobile-link'
import type { RelayPreference } from './relay-preference'
import { COMPUTER_MAX_REQUIRED } from '../../shared/computer-membership'
import { REMOTE_MACHINE_LIMIT } from '../../shared/account-computers'

type Relay = {
  enable(value: boolean, keepGrants?: boolean, desktopAccess?: boolean): Promise<MobileLinkStatus>
  dispose(keepAccess?: boolean): void
}
// Retrying cannot help until the account or the user acts.
const FINAL = new Set(['LOGIN_REQUIRED', 'SECURE_STORAGE_REQUIRED', 'vip_mobile_remote_required', 'ENTITLEMENTS_UNAVAILABLE', 'DEVICE_AUTHORIZATION_REQUIRED', REMOTE_MACHINE_LIMIT])
const COMPUTER_FINAL = new Set(['LOGIN_REQUIRED', 'ACCOUNT_CHANGED', 'SECURE_STORAGE_REQUIRED', 'DEVICE_AUTHORIZATION_REQUIRED',
  'DESKTOP_UNSUPPORTED', 'SCREEN_PERMISSION_REQUIRED', 'vip_mobile_remote_required', COMPUTER_MAX_REQUIRED, REMOTE_MACHINE_LIMIT])
export const RESUME_RETRY_MS = [15000, 30000, 60000, 120000, 300000, 300000]

/**
 * Phones opt in; eligible same-account computers opt out. Starting a phone relay replaces
 * the shared transport, so restore computer hosting after the phone decision, not in parallel.
 */
export class MobileRelayResume {
  private owner: string | null | undefined
  private remembered = new Set<string>()
  private desktopOwners = new Set<string>()
  private serial = 0
  private disposed = false
  private retryable = false
  private inFlight?: number
  private computerSerial = 0
  private computerFlight?: number
  private computerWanted?: boolean
  private computerRetry?: 'connection' | 'membership'
  private computerWrites: Promise<void> = Promise.resolve()
  private timer?: ReturnType<typeof setTimeout>
  private stopListening: () => void
  private stopEnding: () => void
  constructor(private deps: {
    account: ArtAccountAccess
    relay: Relay
    preference: Pick<RelayPreference, 'remembered' | 'remember' | 'forget'> & Partial<Pick<RelayPreference, 'desktopRemembered'>>
    computer?: Pick<RelayPreference, 'computerAllowed' | 'setComputerAllowed'> & {
      enable(enabled: boolean, automatic?: boolean): Promise<MobileLinkStatus>
    }
    diagnostic?(code: string): void
  }) {
    this.stopListening = deps.account.onState((state) => this.observe(state))
    this.stopEnding = deps.account.onSessionEnding?.((session) =>
      session.userId ? this.forget(session.userId) : Promise.resolve()) ?? (() => {})
    void deps.account.getState().then((state) => {
      // An onState event is newer than the launch snapshot, even if its promise settles later.
      if (this.owner === undefined) this.observe(state)
    }, () => {})
  }
  /** The user's switch. A remembered account restarts with its grants; a stop forgets before it revokes. */
  async manual(value: boolean, restoreComputer = true): Promise<MobileLinkStatus> {
    if (this.disposed) throw new Error('RELAY_DISPOSED')
    this.cancel()
    const owner = this.owner, serial = this.serial
    if (!value) {
      if (owner) await this.forget(owner)
      if (owner !== this.owner || this.disposed) throw Error('ACCOUNT_CHANGED')
      const stopping = this.serial
      const status = await this.deps.relay.enable(false)
      if (restoreComputer && owner && this.current(owner, stopping)) void this.restoreComputer(owner, stopping)
      return status
    }
    const status = await this.deps.relay.enable(true, Boolean(owner && this.remembered.has(owner)), true)
    if (owner && this.current(owner, serial) && status.enabled) {
      await this.remember(owner, serial)
      void this.restoreComputer(owner, serial)
    }
    return status
  }
  async manualComputer(enabled: boolean): Promise<MobileLinkStatus> {
    const owner = this.owner, computer = this.deps.computer
    if (!computer) throw Error('DESKTOP_UNSUPPORTED')
    if (!owner || this.disposed) throw Error('LOGIN_REQUIRED')
    const turn = ++this.computerSerial
    this.computerWanted = enabled; this.computerRetry = undefined
    const saved = this.computerWrites.then(() => computer.setComputerAllowed(owner, enabled))
    this.computerWrites = saved.catch(() => {})
    // A stop fences capture immediately, even if persisting the opt-out takes time or fails.
    if (!enabled) return (await Promise.all([computer.enable(false), saved]))[0]
    await saved
    if (turn !== this.computerSerial || owner !== this.owner || this.disposed) throw Error('ACCOUNT_CHANGED')
    return computer.enable(true)
  }
  async localComputerRemoved(owner: string) {
    if (this.owner === owner) this.computerWanted = false
    const saved = this.computerWrites.then(() => this.deps.computer?.setComputerAllowed(owner, false))
    this.computerWrites = saved.catch(() => {})
    await Promise.all([saved, this.forget(owner)])
  }
  private async restoreComputer(owner: string, serial: number) {
    const computer = this.deps.computer, turn = this.computerSerial
    if (!computer || !this.current(owner, serial) || this.computerWanted === false || this.computerFlight === turn) return
    const current = () => this.current(owner, serial) && turn === this.computerSerial
    this.computerFlight = turn; this.computerRetry = undefined
    try {
      await this.computerWrites
      if (!current()) return
      const wanted = this.computerWanted ?? await computer.computerAllowed(owner)
      if (!current()) return
      this.computerWanted = wanted
      if (wanted) await computer.enable(true, true)
    } catch (error) {
      if (current()) {
        const code = error instanceof Error ? error.message : ''
        this.computerRetry = code === COMPUTER_MAX_REQUIRED ? 'membership' : COMPUTER_FINAL.has(code) ? undefined : 'connection'
        if (code !== COMPUTER_MAX_REQUIRED) this.deps.diagnostic?.('COMPUTER_HOST_START_FAILED')
      }
    } finally { if (this.computerFlight === turn) this.computerFlight = undefined }
  }
  get computerStarting() { return this.computerFlight === this.computerSerial && !this.disposed }
  computerMembershipAvailable(owner: string) {
    if (this.owner === owner && this.computerRetry && !this.retryable) void this.restoreComputer(owner, this.serial)
  }
  /** Network/power hints re-arm a failed remembered start, including after its bounded retries ended. */
  recover() {
    const owner = this.owner
    if (owner && this.computerRetry === 'connection' && !this.retryable) void this.restoreComputer(owner, this.serial)
    if (!owner || !this.retryable || !this.remembered.has(owner) ||
        !this.current(owner, this.serial) || this.inFlight === this.serial) return
    clearTimeout(this.timer)
    this.timer = undefined
    void this.resume(owner, this.serial, 0)
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.cancel()
    this.stopListening()
    this.stopEnding()
    this.deps.relay.dispose(Boolean(this.owner && this.remembered.has(this.owner)))
  }
  private observe(state: KunAccountState) {
    if (this.disposed) return
    const next = hasKunAccountSession(state) ? state.user!.id : null
    if (next === this.owner) return
    const previous = this.owner
    this.owner = next
    this.computerWanted = undefined
    this.cancel()
    // Phone access must be requested again after sign-out; computer opt-outs remain on disk.
    if (previous) void this.forget(previous)
    if (next) void this.load(next, this.serial)
  }
  private async load(owner: string, serial: number) {
    const phone = await this.deps.preference.remembered(owner)
    if (!this.current(owner, serial)) return
    if (!phone) { await this.restoreComputer(owner, serial); return }
    const desktopAccess = await this.deps.preference.desktopRemembered?.(owner) === true
    if (!this.current(owner, serial)) return
    this.remembered.add(owner)
    if (desktopAccess) this.desktopOwners.add(owner)
    this.retryable = true
    await this.resume(owner, serial, 0)
  }
  private async resume(owner: string, serial: number, attempt: number) {
    if (!this.current(owner, serial) || !this.retryable ||
        !this.remembered.has(owner) || this.inFlight === serial) return
    this.inFlight = serial
    try {
      if (this.desktopOwners.has(owner)) await this.deps.relay.enable(true, true, true)
      else await this.deps.relay.enable(true, true)
      if (!this.current(owner, serial)) return
      // Once enabled, the transport's own reconnect path owns recovery.
      this.retryable = false
      this.deps.diagnostic?.('RELAY_RESUMED')
      void this.restoreComputer(owner, serial)
    } catch (error) {
      if (!this.current(owner, serial) || !this.remembered.has(owner)) return
      this.retryable = !FINAL.has(error instanceof Error ? error.message : '')
      if (!this.retryable || attempt >= RESUME_RETRY_MS.length) return
      this.deps.diagnostic?.('RELAY_RESUME_RETRY')
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.resume(owner, serial, attempt + 1)
      }, RESUME_RETRY_MS[attempt])
      this.timer.unref?.()
    } finally {
      if (this.inFlight === serial) this.inFlight = undefined
    }
  }
  private current(owner: string, serial: number) {
    return !this.disposed && owner === this.owner && serial === this.serial
  }
  private async remember(owner: string, serial: number) {
    try {
      await this.deps.preference.remember(owner, true)
      // A sign-out that finished during the write must not leave the choice behind.
      if (this.current(owner, serial)) { this.remembered.add(owner); this.desktopOwners.add(owner) }
      else await this.deps.preference.forget(owner)
    } catch {
      this.deps.diagnostic?.('RELAY_PREFERENCE_FAILED')
    }
  }
  private async forget(owner: string) {
    this.remembered.delete(owner)
    this.desktopOwners.delete(owner)
    if (owner === this.owner) this.cancel()
    await this.deps.preference.forget(owner).catch(() => this.deps.diagnostic?.('RELAY_PREFERENCE_FAILED'))
  }
  private cancel() {
    ++this.serial; ++this.computerSerial
    this.retryable = false; this.computerRetry = undefined
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
