import type { AppLocale } from '../../shared/app-locales'
import type { KundiveState } from '../../shared/kundive'
import { spawnKundiveHelper } from './helper'

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\p{C}]/gu, '')

/** Call-local output only. There is no IPC to speak arbitrary renderer text,
 * and no recognizer or control protocol on the speaker's pipe. */
export class AsrLive {
  private child?: ReturnType<typeof spawnKundiveHelper>
  private timer?: ReturnType<typeof setTimeout>
  private failed = false
  private lastRevision = 0
  private lastReview = 0
  private spoken = ''
  private tailUntil = 0
  private readonly overlap = new Map<number, string>()

  constructor(private readonly language: AppLocale, private readonly enabled: boolean,
    private readonly current: () => boolean, private readonly changed: () => void) {}

  get playing() { return !!this.child }

  // Stop on the native voice onset, before waiting for a transcript or UI event.
  onset(segment: number) {
    if (this.playing || Date.now() < this.tailUntil) this.overlap.set(segment, this.spoken)
    this.interrupt()
  }

  // Don't speculate on possible loudspeaker echo. Compare only overlapping
  // finals; intentionally repeating a reply in a later turn is allowed.
  overlapping(segment: number) { return this.overlap.has(segment) }
  echo(segment: number, text: string, awaitingAnswer: boolean) {
    const spoken = this.overlap.get(segment)
    this.overlap.delete(segment)
    if (!spoken) return false
    const phrase = normalize(text)
    // Echo cancellation can leave most of a sentence or just its tail. A
    // choice, even one mentioned verbatim, is not a replay of the question.
    if (phrase === spoken) return !awaitingAnswer || phrase.length >= 4
    const coverage = phrase.length / spoken.length
    return phrase.length >= 6 && coverage >= (awaitingAnswer ? 0.9 : 0.75) && spoken.includes(phrase)
  }

  interrupt() {
    const child = this.child
    if (!child) return
    this.child = undefined
    this.tailUntil = Date.now() + 600
    clearTimeout(this.timer)
    child.stdin.destroy()
    if (child.exitCode == null && child.signalCode == null) {
      try { child.kill() } catch { /* EOF also retires the speaker */ }
    }
  }

  update(state: KundiveState, review?: { id: number; answer: string }): NonNullable<KundiveState['asrLive']> {
    const d = state.drive
    if (!d?.ready || d.speaking || d.tentative || d.partial || state.phase !== 'listening' ||
        (!state.step && !review) || !state.message || state.action || !this.current()) {
      this.interrupt()
    } else if (review) {
      // A historical answer has no plan step. New idle samples republish the
      // same result and must not replay it or consume the active task's turn.
      if (review.id > this.lastReview) {
        this.lastReview = review.id
        if (this.enabled && !this.failed) this.play(review.answer)
      }
    } else if (d.revision > this.lastRevision && d.instruction) {
      // A speculative result may become final without another model call.
      // Repeated publishes, empty input and late exits must never replay it.
      this.lastRevision = d.revision
      if (this.enabled && !this.failed) this.play(state.message)
    }
    return !this.enabled ? 'captions' : this.failed ? 'unavailable' : this.playing ? 'playing' : 'idle'
  }

  private play(message: string) {
    this.interrupt()
    const text = message.replace(/[\p{C}\s]+/gu, ' ').trim()
    if (!text || text.length > 1500) return
    try {
      const child = this.child = spawnKundiveHelper(['--speak', this.language])
      this.spoken = normalize(text)
      const finish = (ok: boolean) => {
        if (this.child !== child) return
        this.interrupt()
        this.failed = !ok
        if (this.current()) this.changed()
      }
      const fail = () => finish(false)
      this.timer = setTimeout(fail, 60_000)
      child.on('error', fail)
      child.stdin.on('error', fail)
      child.stdout.on('error', fail)
      child.once('close', code => finish(code === 0))
      // Keep stdin open as the lifetime signal, never put content in argv.
      child.stdin.write(text + '\n')
    } catch {
      this.interrupt()
      this.failed = true
    }
  }
}
