import type { KundiveDriveRequest, KundiveState } from '../../shared/kundive'
import type { DriveSpeechEvent } from './dictation'
import { driveCommand, incompletePhrase, isRevision, stableClause, updatedInstruction } from './drive-command'
import type { KundiveSessionApi } from './ports'

type Destination = Omit<KundiveDriveRequest, 'language'>
type Ports = {
  session: KundiveSessionApi
  publish(state: KundiveState): void
  end(code?: string): void
}
const listening = { phase: 'listening', step: 0 } as const

/** One explicitly armed, window-bound conversation. Only native speech events
 * can supply words. The renderer may stop, pause, resume or approve one step. */
export class KundiveDrive {
  private state: KundiveState = listening
  private ready = false
  private closed = false
  private started = 0
  private settled = 0
  private ignoreThrough = 0
  private pauseReason?: 'button' | 'voice' | 'human'
  private partial = ''
  private confirmed = ''
  private planned = ''
  private revision = 0
  private provisional?: string
  private speculated = false
  private carry = ''

  constructor(private readonly destination: Destination, private readonly ports: Ports) {}

  private get speaking() { return this.started > this.settled }

  dispose() { this.closed = true }

  publish(state = this.state) {
    if (this.closed) return
    this.state = state
    const visible: KundiveState = this.pauseReason ? { phase: 'paused', step: state.step,
      ...(this.pauseReason === 'human' ? { code: 'takeover' } : {}) } : state
    this.ports.publish({ ...visible, drive: {
      ready: this.ready, partial: this.partial, speaking: this.speaking, revision: this.revision,
      instruction: this.provisional ?? this.confirmed, tentative: this.provisional !== undefined
    } })
  }

  private interrupt() {
    if (this.provisional) this.planned = ''
    this.provisional = undefined
    if (this.revision) this.ports.session.pauseDrive()
  }

  pause(reason: 'voice' | 'human' | 'button' = 'button') {
    if (this.closed) return
    if (this.pauseReason !== 'human' && (reason !== 'voice' || !this.pauseReason)) this.pauseReason = reason
    this.ignoreThrough = reason === 'voice' ? this.settled : this.started
    this.partial = this.carry = ''
    this.interrupt()
    this.publish()
  }

  resume() {
    if (this.closed || !this.ready || this.speaking || this.provisional ||
        (!this.pauseReason && this.state.phase !== 'paused')) throw new Error('stale')
    this.pauseReason = undefined
    // A discarded hypothesis or a completed instruction cannot be replayed.
    if (this.state.phase === 'paused' && this.planned && this.planned === this.confirmed) {
      return this.ports.session.resume()
    }
    this.publish(listening)
  }

  canApprove() {
    return !this.closed && this.ready && !this.speaking && !this.pauseReason && !this.provisional &&
      this.state.phase === 'approval' && !!this.confirmed && this.planned === this.confirmed
  }

  private submit(instruction: string, tentative: boolean) {
    if (this.closed || !instruction) return
    if (instruction.length > 4000) return this.ports.end('too-long')
    if (!tentative) this.confirmed = instruction
    if (!tentative && this.provisional && (this.provisional === instruction ||
        this.provisional === instruction.replace(/[。.]$/u, ''))) {
      this.planned = instruction
      this.provisional = undefined
      this.publish()
      return
    }
    this.provisional = tentative ? instruction : undefined
    this.planned = instruction
    const version = ++this.revision
    const session = this.ports.session
    // Never block the input pipe on a model round or a pending native call.
    const operation = version === 1
      ? session.start({ ...this.destination, instruction }, { drive: true })
      : session.steer(instruction)
    void operation.catch(() => {
      if (!this.closed && version === this.revision) this.ports.end('stale')
    })
  }

  onSpeech(event: DriveSpeechEvent) {
    if (this.closed) return
    if (event.type === 'error') {
      const code = event.code
      return this.ports.end(code === 'cancelled' ? undefined : code === 'microphone' || code === 'permission' || code === 'too-long'
        ? code : code === 'timeout' ? 'speech-timeout' : 'speech-unavailable')
    }
    if (event.type === 'ready') {
      this.ready = true
      return this.publish()
    }
    if (!this.ready) return this.ports.end('speech-unavailable')
    const id = event.segment
    if (event.type === 'speaking') {
      if (id !== this.started + 1) return this.ports.end('speech-unavailable')
      this.started = id
      this.partial = ''
      this.speculated = false
      // Stop the previous plan as soon as the local voice detector fires,
      // before Speech or a remote planner can identify a stop/correction.
      this.interrupt()
      return this.publish()
    }
    if (id <= this.settled) return
    if (id !== this.settled + 1 || id > this.started) return this.ports.end('speech-unavailable')
    const text = event.text.trim()
    if (event.type === 'partial') {
      if (id !== this.started || id <= this.ignoreThrough) return
      const previous = this.partial
      this.partial = text
      if (this.provisional && (!text.startsWith(this.provisional) || isRevision(text) || driveCommand(text))) {
        this.interrupt()
      }
      if (!this.speculated && !this.carry && !this.pauseReason && !driveCommand(text)) {
        const clause = stableClause(previous, text)
        if (clause) {
          this.speculated = true
          this.submit(clause, true)
        }
      }
      return this.publish()
    }

    this.settled = id
    if (!this.speaking) this.partial = ''
    const command = driveCommand(text)
    // A stop remains authoritative even if speech N+1 started while Speech
    // was finalizing N. A late "resume" never overrides a newer interruption.
    if (command === 'stop') return this.ports.end()
    if (id <= this.ignoreThrough) return this.publish()
    if (command === 'pause') return this.pause('voice')
    if (command === 'resume') {
      this.carry = ''
      if (!this.speaking && this.pauseReason !== 'human' && (this.pauseReason || this.state.phase === 'paused')) {
        void this.resume()?.catch(() => { if (!this.closed) this.ports.end('stale') })
      } else this.publish()
      return
    }
    if (!text || (this.pauseReason && !(this.pauseReason === 'voice' && isRevision(text)))) {
      this.interrupt()
      this.carry = ''
      return this.publish()
    }
    this.pauseReason = undefined
    const joiner = /\p{Script=Han}$/u.test(this.carry) && /^\p{Script=Han}/u.test(text) ? '' : ' '
    const next = this.carry && !isRevision(text) ? this.carry + joiner + text
      : updatedInstruction(this.carry || this.confirmed, text)
    if (next.length > 4000) return this.ports.end('too-long')
    if (this.speaking) {
      // Newer speech is already buffered. Never run the older phrase first.
      this.carry = next
      return this.publish()
    }
    this.carry = ''
    if (!next) return this.pause('voice')
    if (incompletePhrase(next)) {
      this.interrupt()
      this.carry = next.replace(/[。！？；，!?,;.\s]+$/u, '')
      this.partial = next
      return this.publish()
    }
    this.submit(next, false)
  }
}
