import { globalShortcut } from 'electron'
import { KUNDIVE_STOP_KEY } from '../../shared/kundive'

/** A window-scoped call may continue off focus only after a foreground start
 * and while we own its emergency shortcut. Never borrow another registration. */
export class CallGuard {
  private owner?: symbol
  private ready = false

  arm(stop: () => void) {
    const key = Symbol()
    if (this.owner || globalShortcut.isRegistered(KUNDIVE_STOP_KEY) ||
        !globalShortcut.register(KUNDIVE_STOP_KEY, () => { if (this.owner === key) stop() })) {
      throw new Error('shortcut')
    }
    this.owner = key
  }

  started() { if (this.owner) this.ready = true }

  get active() { return this.ready && !!this.owner && globalShortcut.isRegistered(KUNDIVE_STOP_KEY) }

  release() {
    if (!this.owner) return
    this.owner = undefined
    this.ready = false
    globalShortcut.unregister(KUNDIVE_STOP_KEY)
  }
}
