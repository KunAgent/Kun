import { powerSaveBlocker } from 'electron'
import { PowerSaveController } from '../power-save-controller'

/** One shared reference across live incoming views. Never reset other owners. */
export class DesktopSessionPower {
  private sessions = 0
  private enabled = true
  private quitting = false
  private shared?: PowerSaveController
  private fallback?: PowerSaveController
  private held?: PowerSaveController

  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  setEnabled(enabled: boolean): void {
    // Windows and Linux already prevent idle sleep for every live view.
    this.enabled = this.platform !== 'darwin' || enabled
    this.sync()
  }

  setController(controller?: PowerSaveController): void {
    this.shared = controller
    this.sync()
  }

  open(): () => void {
    this.sessions++
    this.sync()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      this.sessions--
      this.sync()
    }
  }

  shutdown(): void {
    this.quitting = true
    this.sync()
  }

  private sync(): void {
    // Desktop background services can lose their manager lease independently
    // of an active remote view. Bridge that gap without holding a reset owner.
    const target = this.sessions > 0 && this.enabled && !this.quitting
      ? this.shared ?? (this.fallback ??= new PowerSaveController(powerSaveBlocker))
      : undefined
    if (this.held === target) return
    const previous = this.held
    this.held = target?.acquire() ? target : undefined
    previous?.release()
  }
}

export const desktopSessionPower = new DesktopSessionPower()
