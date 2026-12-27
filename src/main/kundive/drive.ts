import { isDesktopBrowserTask, type KundiveDriveRequest, type KundiveState } from '../../shared/kundive'
import type { DriveSpeechEvent } from './dictation'
import type { KundiveAnnotation } from '../../shared/kundive-annotation'
import { kundiveIntent, type KundiveIntent } from '../../shared/kundive-intent'
import { driveCommand, incompletePhrase, isContinuation, isRevision, stableClause, stableReading, updatedInstruction } from './drive-command'
import { DriveMemory, taskCommand } from './drive-history'
import type { FrameReview } from './frame-review'
import type { AsrLive } from './asr-live'
import type { DriveTurn, KundiveSessionApi } from './ports'

import { ResponseClock } from '../../shared/kundive-timing'
import { addressedSpeech, refersToLiveTarget } from './voice-intent'

type Destination = Omit<KundiveDriveRequest, 'language' | 'rememberFrames' | 'asrLive' | 'wakeWord' | 'keepListening'>
type Ports = {
  session: KundiveSessionApi
  asr?: AsrLive
  wakeWord?: true
  takeMention?(): string | undefined
  frames?: FrameReview
  overlay?: { show(input: KundiveAnnotation): Promise<void>; clear(): void }
  publish(state: KundiveState): void
  end(code?: string): void
}
const listening = { phase: 'listening', step: 0 } as const

function canSpeculate(text: string) {
  const intent = kundiveIntent(text)
  return intent.kind === 'instruction' && !intent.switched && !driveCommand(text) && !taskCommand(text)
}

/** One explicitly armed, scope-bound conversation. Only native speech events
 * can supply words. The renderer may stop, pause, resume or approve one step. */
export class KundiveDrive {
  private state: KundiveState = listening
  private ready = false
  private suspended = false
  private reopening = false
  private closed = false
  private started = 0
  private settled = 0
  private ignoreThrough = 0
  private pauseReason?: 'button' | 'voice' | 'human'
  private partial = ''
  private confirmed = ''
  private planned = ''
  private revision = 0
  private operation = 0
  private provisional?: string
  private speculated = false
  private carry?: { text: string; newTask: boolean }
  private readonly memory = new DriveMemory()
  private readonly response = new ResponseClock()
  private mention?: string
  private readingPreview = false
  private annotated = false
  // Local replies temporarily cover the HUD, not the interrupted plan or its pending question.
  private localReply?: { message: string; review?: { id: number; answer: string } }
  private localReview = false
  private waitingFinals?: Extract<DriveSpeechEvent, { type: 'segment' }>[]

  constructor(private readonly destination: Destination, private readonly ports: Ports) {}

  private get speaking() { return this.started > this.settled }

  dispose() {
    this.closed = true
    this.waitingFinals = undefined
    this.ports.asr?.interrupt()
    this.ports.frames?.dispose()
    this.ports.overlay?.clear()
  }

  get waitingForResume() { return this.suspended }

  // A pinned window can survive a brief handoff. The speech process cannot:
  // retire the old stream, its segment numbers, hypotheses and approvals.
  suspend() {
    if (!this.ready || this.closed || this.destination.desktop) return false
    this.suspended = true
    this.ready = false
    if (this.speaking) this.planned = ''
    this.started = this.settled = this.ignoreThrough = 0
    this.pause('human')
    return !this.closed
  }

  reopen() {
    if (!this.suspended || this.closed) throw new Error('stale')
    this.suspended = false
    this.reopening = true
    this.publish()
  }

  private end(code?: string) {
    if (this.closed) return
    this.dispose()
    this.ports.end(code)
  }

  private watch(id: number, work?: Promise<void>) {
    void work?.catch(() => {
      if (id === this.operation) this.end('stale')
    })
  }

  publish(state = this.state) {
    if (this.closed) return
    this.state = state
    const { frames } = this.ports
    frames?.idle(this.ready && !this.pauseReason && !this.speaking && !this.carry && !this.annotated && !this.localReview &&
      state.phase === 'listening' && !state.action && !state.awaitingAnswer)
    if (!this.provisional && this.planned && this.planned === this.confirmed && state.phase === 'listening' && state.message) {
      this.memory.reply(state.message, state.awaitingAnswer)
    }
    const visible: KundiveState = this.pauseReason ? { phase: 'paused', step: state.step,
      ...(this.pauseReason === 'human' ? { code: 'takeover' } : {}) }
      : this.localReview ? { phase: 'planning', step: 0 }
      : this.localReply ? { ...listening, message: this.localReply.message } : state
    if (!this.provisional && !this.speaking && !this.pauseReason && !this.localReview &&
        (visible.phase === 'approval' || visible.phase === 'guiding' || (visible.phase === 'listening' && visible.message))) {
      this.response.finish()
    }
    const next: KundiveState = { ...visible, drive: {
      ...(this.ports.wakeWord && { wakeWord: true }), ...(this.response.stats && { latency: this.response.stats }),
      ready: this.ready, ...(this.suspended && { suspended: true as const }), partial: this.partial, speaking: this.speaking, revision: this.revision,
      instruction: this.provisional ?? this.confirmed, tentative: this.provisional !== undefined,
      ...(frames && { frameCount: frames.count }), ...(this.memory.count && { taskCount: this.memory.count })
    } }
    if (this.ports.asr) {
      next.live = true
      next.asrLive = this.ports.asr.update(next, this.localReply?.review)
    }
    this.ports.publish(next)
  }

  private interrupt() {
    // A cancelled plan may reject before the next transcript becomes final.
    this.operation++
    this.response.cancel()
    this.ports.frames?.interrupt()
    this.localReview = false
    this.localReply = undefined
    if (this.annotated) {
      this.ports.overlay?.clear()
      this.annotated = false
    }
    if (this.provisional) {
      this.planned = ''
      // A speculative question is not a request for clarification of the final words.
      if (this.state.phase === 'listening') this.state = listening
    }
    this.provisional = undefined
    if (this.revision) this.ports.session.pauseDrive()
  }

  pause(reason: 'voice' | 'human' | 'button' = 'button') {
    if (this.closed) return
    if (this.pauseReason !== 'human' && (reason !== 'voice' || !this.pauseReason)) this.pauseReason = reason
    this.ignoreThrough = reason === 'voice' ? this.settled : this.started
    this.partial = ''
    this.carry = undefined
    this.interrupt()
    this.publish()
  }

  resume() {
    if (this.closed || !this.ready || this.speaking || this.provisional ||
        (!this.pauseReason && this.state.phase !== 'paused')) throw new Error('stale')
    this.pauseReason = undefined
    this.partial = ''
    this.carry = undefined
    // A discarded hypothesis or a completed instruction cannot be replayed.
    if (this.state.phase === 'paused' && this.planned && this.planned === this.confirmed) {
      return this.ports.session.resume()
    }
    this.publish(this.state.awaitingAnswer && this.planned === this.confirmed ? this.state : listening)
  }

  canApprove() {
    return !this.closed && this.ready && !this.speaking && !this.pauseReason && !this.provisional &&
      this.state.phase === 'approval' && !!this.confirmed && this.planned === this.confirmed
  }

  private submit(instruction: string, tentative: boolean, turn: DriveTurn = {}) {
    if (this.closed || !instruction) return
    if (instruction.length > 4000) return this.end('too-long')
    if (!tentative) {
      this.confirmed = instruction
      this.response.begin()
    }
    if (!tentative && !this.readingPreview && this.provisional && (this.provisional === instruction ||
        this.provisional === instruction.replace(/[。.]$/u, ''))) {
      this.planned = instruction
      this.provisional = undefined
      this.publish()
      return
    }
    this.provisional = tentative ? instruction : undefined
    this.planned = instruction
    const id = ++this.operation
    const version = ++this.revision
    const session = this.ports.session
    turn.verified = this.memory.verified
    if (this.ports.asr && !turn.asr) turn.asr = this.chatContext()
    // Never block the input pipe on a model round or a pending native call.
    const operation = version === 1
      ? session.start({ ...this.destination, instruction }, { drive: true, ...turn })
      : session.steer(instruction, turn)
    this.watch(id, operation)
  }

  private chatContext() {
    return { previous: this.destination.mode === 'guide' ? this.memory.exchange : undefined }
  }

  private local(message: string, review?: { id: number; answer: string }) {
    this.localReply = { message, review }
    this.publish()
  }

  private handleLocal(intent: KundiveIntent) {
    const { text } = intent
    const command = taskCommand(text)
    if (!command && intent.kind === 'instruction') return false
    // Even with overlapping segments, don't append a standalone local command
    // to a pending literal or send the caption/recap to the regular planner.
    this.carry = undefined
    if (this.speaking) {
      this.publish()
      return true
    }
    this.interrupt()
    const zh = /\p{Script=Han}/u.test(text)
    const empty = zh ? '本次会话没有更早的任务。' : 'No earlier task in this session.'
    if (command === 'back') {
      const prior = this.memory.back()
      // Never restore an approval, an old window token or local launch authority.
      if (prior) this.submit(prior, false)
      else this.local(empty)
    } else if (command === 'recap') {
      const notes = this.memory.recap()
      const heading = zh ? '近期指令与回复（不代表已执行）' : 'Recent requests and replies (not proof of execution)'
      this.local(notes ? `${heading}\n${notes}` : empty)
    } else if (intent.kind === 'annotation') {
      const { mark } = intent
      const { overlay } = this.ports
      if (mark === 'invalid') this.local(zh ? '标注无效，请使用 1–160 个字符的单行文字。' : 'Use a single line of 1–160 characters for a caption.')
      else if (!overlay) this.local(zh ? '无法显示标注。' : 'Annotation unavailable.')
      else {
        this.annotated = mark.shape !== 'clear'
        this.watch(++this.operation, overlay.show(mark))
        this.local(text)
      }
    } else if (intent.kind === 'review') {
      const { seconds } = intent
      const { frames } = this.ports
      const frame = seconds === 'invalid' ? undefined : frames?.near(seconds)
      if (seconds === 'invalid') this.local(zh ? '请指定最近 5 分钟内的时间，例如“回看十五秒前的截图”。' : 'Specify a time in the last 5 minutes, e.g. “Review the screen 15 seconds ago”.')
      else if (!frames || !frame) this.local(zh ? '该时间没有可回看的窗口截图。' : 'No saved window frame for that time.')
      else {
        this.response.begin()
        this.localReview = true
        this.publish()
        const id = ++this.operation
        this.watch(id, frames.review(frame, text).then(message => {
          if (this.closed || this.operation !== id) return
          this.localReview = false
          this.local(`${zh ? `约 ${frame.ageSeconds} 秒前` : `~${frame.ageSeconds}s ago`} · ${message}`, { id, answer: message })
        }))
      }
    }
    return true
  }

  onSpeech(event: DriveSpeechEvent) {
    if (this.closed || this.suspended) return
    if (event.type === 'error') {
      const code = event.code
      return this.end(code === 'cancelled' ? undefined : code === 'microphone' || code === 'permission' || code === 'too-long'
        ? code : code === 'timeout' ? 'speech-timeout' : 'speech-unavailable')
    }
    if (event.type === 'ready') {
      if (this.ready) return
      this.ready = true
      if (this.reopening) {
        this.reopening = false
        return this.watch(++this.operation, this.resume())
      }
      return this.publish()
    }
    if (!this.ready) return this.end('speech-unavailable')
    const id = event.segment
    if (event.type === 'speaking') {
      if (id <= this.started) return
      if (id !== this.started + 1) return this.end('speech-unavailable')
      this.started = id
      this.mention = this.ports.takeMention?.()
      this.ports.asr?.onset(id)
      this.partial = ''
      this.speculated = this.readingPreview = false
      // Already submitted one approved write? Do not assume failure and retry it,
      // or let the old task advance while a new instruction is arriving.
      const receipt = this.ports.session.holdSubmittedWrite()
      if (receipt || this.waitingFinals) {
        if (!this.waitingFinals && receipt) {
          const finals: Extract<DriveSpeechEvent, { type: 'segment' }>[] = []
          this.waitingFinals = finals
          void receipt.then(() => {
            if (this.closed || this.waitingFinals !== finals) return
            this.waitingFinals = undefined
            for (const final of finals) this.onSpeech(final)
          })
        }
        return this.publish()
      }
      // Stop the previous plan as soon as the local voice detector fires,
      // before Speech or a remote planner can identify a stop/correction.
      this.interrupt()
      return this.publish()
    }
    if (id <= this.settled) return
    if (id > this.started) return this.end('speech-unavailable')
    const raw = event.text.trim()
    const addressed = addressedSpeech(raw, !!this.ports.wakeWord, !!this.state.awaitingAnswer || !!this.carry)
    const text = addressed ?? ''
    if (event.type === 'partial') {
      if (id !== this.started || id !== this.settled + 1 || id <= this.ignoreThrough || text === this.partial) return
      const previous = this.partial
      this.partial = text
      if (this.provisional && (!text.startsWith(this.provisional) || isRevision(text) || driveCommand(text))) {
        this.interrupt()
      }
      // An unfinished phrase must never select another application or expose its controls.
      if (text && !this.ports.asr?.overlapping(id) && !this.waitingFinals && !this.state.awaitingAnswer &&
          !this.mention &&
        !this.destination.desktop && !this.speculated && !this.carry && !this.pauseReason &&
        canSpeculate(text)) {
        // Appended words may locate something immediately, but must not propose
        // a standalone write without the rest of the confirmed task.
        const clause = isContinuation(text) ? undefined : stableClause(previous, text)
        const candidate = clause ?? stableReading(previous, text)
        if (candidate && canSpeculate(candidate) && !/(?:标注|回看|screen caption)/iu.test(candidate)) {
          this.speculated = true
          this.readingPreview = !clause
          this.submit(candidate, true, clause ? {} : { previewOnly: true })
        }
      }
      return this.publish()
    }

    if (this.waitingFinals) {
      if (driveCommand(text || raw) === 'stop') return this.end()
      if (this.waitingFinals.length >= 8) return this.end('speech-unavailable')
      this.waitingFinals.push(event)
      return
    }
    if (id !== this.settled + 1) return this.end('speech-unavailable')
    this.settled = id
    if (!this.speaking) this.partial = ''
    const command = driveCommand(text || raw)
    // A stop remains authoritative even if speech N+1 started while Speech
    // was finalizing N. A late "resume" never overrides a newer interruption.
    if (command === 'stop') return this.end()
    if (this.ports.asr?.echo(id, raw, !!this.state.awaitingAnswer) || id <= this.ignoreThrough) return this.publish()
    if (command === 'pause') return this.pause('voice')
    // Stop/pause never need a wake word; resume, reads, marks and writes do.
    if (addressed === undefined) {
      if (this.provisional) this.interrupt()
      return this.publish()
    }
    if (command === 'resume') {
      this.carry = undefined
      if (this.provisional) this.interrupt()
      if (!this.speaking && this.pauseReason !== 'human' && (this.pauseReason || this.state.phase === 'paused')) {
        this.watch(++this.operation, this.resume())
      } else this.publish()
      return
    }
    if (!text || (this.pauseReason && !(this.pauseReason === 'voice' && isRevision(text)))) {
      this.interrupt()
      this.carry = undefined
      return this.publish()
    }
    this.pauseReason = undefined
    const intent = kundiveIntent(text)
    if (this.handleLocal(intent) || intent.kind !== 'instruction') return
    // A switch discards the entire old fragment, including a pending literal.
    // A standalone “new task” reserves the next segment but cannot launch anything.
    if (intent.switched) {
      this.carry = undefined
      if (!intent.text) {
        this.interrupt()
        this.carry = { text: '', newTask: true }
        this.partial = text
        return this.publish()
      }
    }
    const newTask = intent.switched || !!this.carry?.newTask
    const prefix = this.carry?.text
    const answering = this.state.awaitingAnswer && !this.provisional && !newTask && !isRevision(text)
    const previous = answering || newTask ? '' : this.memory.instruction ?? this.confirmed
    const joiner = prefix && /\p{Script=Han}$/u.test(prefix) && /^\p{Script=Han}/u.test(text) ? '' : ' '
    const next = intent.switched ? intent.text : prefix && !isRevision(text) ? prefix + joiner + text
      : updatedInstruction(prefix || previous, text)
    if (next.length > 4000) return this.end('too-long')
    if (this.speaking) {
      // Newer speech is already buffered. Never run the older phrase first.
      this.carry = { text: next, newTask }
      return this.publish()
    }
    const direct = !this.carry && !newTask && next === text
    this.carry = undefined
    if (!next) return this.pause('voice')
    if (next !== intent.text && this.handleLocal(kundiveIntent(next))) return
    if (incompletePhrase(next, !!answering && direct)) {
      this.interrupt()
      this.carry = { text: next.replace(/[。！？；，!?,;.\s]+$/u, ''), newTask }
      this.partial = next
      return this.publish()
    }
    // Only a whole final utterance, never a clause assembled from old words,
    // a model question, or its answer, can authorize the local launch *proposal*.
    const turn: DriveTurn = {}
    if (direct && !newTask && !answering && refersToLiveTarget(text)) turn.liveMention = this.mention
    if (answering) turn.answer = true
    else if (!this.state.awaitingAnswer && direct && isDesktopBrowserTask({ ...this.destination, instruction: text })) {
      turn.directBrowser = true
    }
    // Keep both halves of a clarified task for later switches. Only user words
    // belong here; the model's question is not an instruction or a literal.
    const remembered = turn.answer && this.memory.instruction ? `${this.memory.instruction}\n${next}` : next
    if (remembered.length > 4000) return this.end('too-long')
    if (this.ports.asr) turn.asr = newTask ? {} : this.chatContext()
    this.memory.accept(remembered, !newTask && (!!turn.answer || isRevision(text) || isContinuation(text)), newTask)
    this.submit(next, false, turn)
  }
}
