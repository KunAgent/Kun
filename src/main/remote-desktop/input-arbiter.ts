/** The same gate protects remote human input and the GUI computer-use bridge. */
export class DesktopInputArbiter {
  private human?: string
  private ai = 0
  private exclusive = false
  private generation = 0
  private localDialog = false
  // File and window pickers and one-shot accessibility grants are local decisions.
  // A pending native input must finish before any of these prompts can appear.
  beginLocalDialog() {
    if (this.localDialog || this.ai) throw new Error('DESKTOP_BUSY')
    this.localDialog = true
    let active = true
    return () => {
      if (active) this.localDialog = false
      active = false
    }
  }
  // A released lease still invalidates observations made before it. Never hold
  // the desktop while a model thinks or while the user considers an approval.
  idleGeneration(): number {
    if (this.human) throw new Error('HUMAN_CONTROL_ACTIVE')
    if (this.ai || this.localDialog) throw new Error('DESKTOP_BUSY')
    return this.generation
  }
  acquire(session: string) {
    if (this.localDialog || this.ai || this.human && this.human !== session) throw new Error('DESKTOP_BUSY')
    if (!this.human) this.generation++
    this.human = session
  }
  release(session: string) { if (this.human === session) this.human = undefined }
  owns(session: string) { return this.human === session }
  beginAi(exclusive = false) {
    if (this.human) throw new Error('HUMAN_CONTROL_ACTIVE')
    if (this.localDialog || this.exclusive || (exclusive && this.ai)) throw new Error('DESKTOP_BUSY')
    this.generation++
    this.ai++
    this.exclusive = exclusive
    let active = true
    return () => {
      if (!active) return
      active = false
      this.ai--
      if (exclusive) this.exclusive = false
    }
  }
}
export const desktopInputArbiter = new DesktopInputArbiter()
