// Main-only memory. This object is owned by one Drive, never by the panel or a provider.
const lifetime = 300_000
const maxBytes = 16 * 1024 * 1024
const tolerance = 15_000

type Frame = { at: number; image: string }
export class DriveFrames {
  private readonly frames: Frame[] = []
  private bytes = 0

  clear() {
    this.frames.length = this.bytes = 0
  }

  private prune(now: number) {
    while (this.frames.length && (this.frames.length > 30 || this.bytes > maxBytes || now - this.frames[0].at > lifetime)) {
      this.bytes -= this.frames.shift()!.image.length
    }
  }

  get count() {
    this.prune(Date.now())
    return this.frames.length
  }

  // Only validated, already screened JPEGs. Never carry a native token, title or control tree.
  keep(image: string, at: number) {
    if (!image || image.length > 4 * Math.ceil(1024 * 1024 / 3)) return
    const last = this.frames.at(-1)
    if (last && at < last.at) return
    // Coalesce bursts of observations, not the periodic samples used for time lookup.
    if (last && at - last.at < 3000) this.bytes -= this.frames.pop()!.image.length
    this.frames.push({ at, image })
    this.bytes += image.length
    this.prune(Date.now())
  }

  near(seconds: number) {
    const now = Date.now()
    this.prune(now)
    const age = seconds * 1000
    if (!Number.isFinite(age) || age <= 0 || age > lifetime) return
    const target = now - age
    // For short lookbacks, a full sampling interval could include “now”.
    const maxError = Math.min(tolerance, age / 2)
    let best: Frame | undefined
    for (const frame of this.frames) {
      if (frame.at > now || Math.abs(frame.at - target) > maxError) continue
      if (!best || Math.abs(frame.at - target) < Math.abs(best.at - target)) best = frame
    }
    if (best) return { image: best.image, ageSeconds: Math.round((now - best.at) / 1000) }
  }
}

export { lookBackSeconds, switchInstruction } from '../../shared/kundive-intent'

export function taskCommand(text: string) {
  const phrase = text.normalize('NFKC').trim().replace(/[。！？.!?]+$/u, '').trim()
  if (/^(?:请你?|帮我)?(?:切回|回到|返回|继续)(?:上一个|上个|刚才的|之前的)任务$|^(?:go back to |resume |switch back to )?(?:the )?previous task$/iu.test(phrase)) return 'back'
  if (/^(?:我|我们|你)?刚才(?:都)?(?:做了什么|说了什么|说了啥|在做什么|做了啥)$|^(?:回顾|列出)(?:刚才的|最近的?)任务$|^what did (?:we|i|you) just (?:do|say)$|^recent tasks$/iu.test(phrase)) return 'recap'
}

type Note = { instruction: string; reply?: string; question?: boolean; verified: string[] }
export class DriveMemory {
  private readonly parked: Note[] = []
  private active?: Note
  get count() { return this.parked.length }
  get instruction() { return this.active?.instruction }

  get exchange() {
    if (!this.active?.reply || this.active.question) return undefined
    return { instruction: this.active.instruction.slice(0, 500), reply: this.active.reply }
  }
  // Follow-ups share only the current task's bounded receipt log. No approval
  // handles, control refs or completed-action guards live in this memory.
  private readonly initial: string[] = []
  get verified() { return this.active?.verified ?? this.initial }

  accept(instruction: string, replace: boolean, switched = false) {
    if (this.active && !replace && (switched || this.active.instruction !== instruction)) {
      // The live run may append later receipts. Freeze this task's log at
      // the switch so returning never brings those other actions with it.
      this.parked.push({ ...this.active, verified: [...this.active.verified] })
      if (this.parked.length > 5) this.parked.shift()
    }
    this.active = { instruction, verified: switched ? [] : this.verified }
  }

  reply(message: string, question = false) {
    if (this.active) {
      this.active.reply = message.slice(0, 750)
      this.active.question = question
    }
  }

  back() {
    const previous = this.parked.pop()
    if (!previous) return
    // Keep the displaced task reachable, without trapping A → B → C in B ↔ C.
    if (this.active) this.parked.unshift(this.active)
    this.active = previous
    return previous.instruction
  }

  recap() {
    const notes = this.active ? [this.active, ...this.parked.slice().reverse()] : []
    return notes.map(({ instruction, reply }, i) => `${i + 1}. ${instruction.slice(0, 160)}${reply ? ` → ${reply.slice(0, 240)}` : ''}`).join('\n')
  }
}
