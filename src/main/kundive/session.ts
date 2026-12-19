import { randomUUID } from 'node:crypto'
import type { KundiveState, KundiveTask } from '../../shared/kundive'
import { desktopInputArbiter } from '../remote-desktop/input-arbiter'
import { parsePlan, planInput } from './plan'
import type { KundivePorts, KundiveSessionApi } from './ports'
import type { NativeCommands, NativeEvent } from './protocol'

type Run = {
  task: KundiveTask
  controller: AbortController
  step: number
  verified: string[]
  last?: { description: string; text?: string; version?: number }
  previousReply?: string
  instructionVersion?: number
}
type Approval = { command: NativeCommands['execute'][0]; id: string; expires: number; description: string; inputGeneration: number }
const safeCodes = new Set(['unsafe', 'scope', 'invalid-plan', 'no-controls', 'stale', 'unavailable', 'permissions',
  'model', 'changed', 'timeout', 'unverified', 'no-progress', 'limit', 'expired', 'DESKTOP_BUSY', 'HUMAN_CONTROL_ACTIVE'])

/** No raw images or controls survive a planning turn. A pending operation is a single-use capability, not a queue. */
export class KundiveSession implements KundiveSessionApi {
  state: KundiveState = { phase: 'idle', step: 0 }
  private run?: Run
  private pending?: Approval
  private expiry?: ReturnType<typeof setTimeout>
  private lease?: { release(): void; settled: Promise<void> }
  private inFlight = false
  constructor(private readonly ports: KundivePorts) {}

  private emit(state: KundiveState): void {
    this.state = state
    this.ports.publish(state)
  }

  private invalidate(): void {
    const previous = this.run
    this.run = undefined
    this.pending = undefined
    clearTimeout(this.expiry)
    this.expiry = undefined
    previous?.controller.abort()
  }

  private replace(run: Run): Run {
    this.invalidate()
    // Every asynchronous continuation is pinned to this particular Run, even
    // when a correction happens to repeat the exact same words.
    const next = { ...run, controller: new AbortController() }
    this.run = next
    return next
  }

  private end(state: KundiveState): void {
    this.invalidate()
    this.ports.native.stop()
    this.lease?.release()
    this.lease = undefined
    this.inFlight = false
    this.emit(state)
  }

  stop(code?: string): void {
    const reason = this.inFlight ? 'unverified' : code
    this.end({ phase: code ? 'error' : 'stopped', step: this.state.step, ...(reason ? { code: reason } : {}) })
  }

  onNativeEvent(event: NativeEvent): void {
    const run = this.run
    if (!run) return
    if (event === 'stop') return this.stop()
    if (event === 'lost' || this.inFlight) {
      this.end({ phase: 'error', step: run.step, code: this.inFlight ? 'unverified' : 'stale' })
      return
    }
    if (this.state.phase === 'paused') return
    // Keep the native listener alive briefly for the second Escape. No previous continuation can run again.
    const paused = this.replace(run)
    this.expiry = setTimeout(() => {
      if (this.run === paused) void this.ports.native.request('disarm').catch(() => {
        if (this.run === paused) this.stop()
      })
    }, 1100)
    this.emit({ phase: 'paused', step: run.step })
  }

  private check(run: Run): void {
    if (this.run !== run || run.controller.signal.aborted) throw new Error('stale')
  }

  private async validate(run: Run): Promise<void> {
    this.check(run)
    await this.ports.validate(run.task, run.controller.signal)
    this.check(run)
  }

  private fail(run: Run, error: unknown): void {
    if (this.run !== run) return
    const code = error instanceof Error && safeCodes.has(error.message) ? error.message : 'unavailable'
    this.end({ phase: 'error', step: run.step, code: this.inFlight ? 'unverified' : code })
  }

  async start(task: KundiveTask, options?: { drive: true }): Promise<void> {
    if (this.run || this.lease) throw new Error('busy')
    if (options?.drive && (task.includePrevious || !task.instruction.trim() || task.instruction.length > 4000)) throw new Error('scope')
    // Copy only the visible answer before observing replaces it. No old grant,
    // instruction, control identifiers, verified actions or pixels survive.
    const previousReply = task.includePrevious && this.state.phase === 'done' ? this.state.message : undefined
    if (task.includePrevious && (!previousReply || task.mode === 'operate')) throw new Error('scope')
    const run: Run = { task: structuredClone(task), controller: new AbortController(), step: 0, verified: [], previousReply,
      instructionVersion: options?.drive ? 1 : undefined }
    this.run = run
    await this.advance(run)
  }

  pauseDrive(): void {
    const run = this.run
    if (!run?.instructionVersion || this.state.phase === 'paused') return
    if (this.inFlight) return this.fail(run, new Error('unverified'))
    const idle = this.state.phase === 'listening'
    if (idle && !this.expiry) return
    const next = this.replace(run)
    // Native serializes clear after any in-progress mark/arm, invalidating its
    // observation and monitor without losing the selected window.
    void this.ports.native.request('clear').catch(err => this.fail(next, err))
    if (!idle) this.emit({ phase: 'paused', step: run.step })
  }

  async steer(instruction: string): Promise<void> {
    const run = this.run
    if (!run?.instructionVersion) throw new Error('stale')
    if (this.inFlight) return this.fail(run, new Error('unverified'))
    if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 4000) {
      return this.fail(run, new Error('scope'))
    }
    const next = this.replace(run)
    next.task = { ...run.task, instruction: instruction.trim() }
    next.instructionVersion = run.instructionVersion + 1
    next.step = 0
    await this.restart(next)
  }

  async resume(): Promise<void> {
    const run = this.run
    if (!run || this.state.phase !== 'paused' || (this.lease && !run.instructionVersion)) throw new Error('stale')
    await this.restart(this.replace(run))
  }

  private async restart(run: Run): Promise<void> {
    try {
      this.emit({ phase: 'observing', step: run.step })
      this.check(run)
      // A previous approval may still be arming. Wait for both its release
      // and native reset before taking a fresh desktop generation.
      await Promise.all([this.ports.native.request('disarm'), this.lease?.settled])
      this.check(run)
      await this.advance(run)
    } catch (err) { this.fail(run, err) }
  }

  private async advance(run: Run): Promise<void> {
    try {
      this.check(run)
      if (run.step >= 8) throw new Error('limit')
      const step = ++run.step
      const { task } = run
      this.emit({ phase: 'observing', step })
      await this.validate(run)
      this.check(run)
      const { windowId, controls, image, mode } = task
      if (mode === 'operate' && !controls) throw new Error('scope')
      const inputGeneration = mode === 'operate' ? desktopInputArbiter.idleGeneration() : undefined
      const observation = await this.ports.native.request('observe', { windowId, controls, image, mode })
      this.check(run)
      if (!image && !observation.controls.length) throw new Error('no-controls')
      if (observation.image && this.ports.inspectImage) {
        await this.ports.inspectImage(observation.image, run.controller.signal)
        this.check(run)
      }
      await this.validate(run)
      this.check(run)
      const input = planInput(task, observation, run.verified, run.previousReply, run.instructionVersion)
      this.emit({ phase: 'planning', step })
      this.check(run)
      this.expiry = setTimeout(() => this.fail(run, new Error('timeout')), 30_000)
      const text = await this.ports.plan(input, run.controller.signal)
      this.check(run)
      clearTimeout(this.expiry)
      const plan = parsePlan(text, task, observation)
      await this.validate(run)
      this.check(run)
      const { message } = plan
      if (plan.kind === 'ask' || plan.kind === 'done') {
        if (run.instructionVersion) {
          await this.ports.native.request('clear')
          this.check(run)
          this.expiry = undefined
          return this.emit({ phase: 'listening', step, message })
        }
        this.end({ phase: 'done', step, message })
        return
      }
      const token = observation.token
      await this.ports.native.request('mark', plan.kind === 'highlight' ? { token, rect: plan.rect } : { token, ref: plan.ref })
      this.check(run)
      if (plan.kind === 'highlight' || plan.kind === 'point') return this.guide(run, { phase: 'guiding', step, message })
      const label = observation.controls.find(c => c.ref === plan.ref)!.label
      const action = { kind: plan.kind, label, ...(plan.kind === 'setText' ? { text: plan.text } : {}) }
      if (inputGeneration === undefined) return this.guide(run, { phase: 'guiding', step, message, action })
      if (desktopInputArbiter.idleGeneration() !== inputGeneration) throw new Error('stale')
      const description = `${plan.kind} ${label}`
      if (description === run.last?.description &&
        (run.last.version === run.instructionVersion || run.last.text === action.text)) throw new Error('no-progress')
      const approvalId = randomUUID(), expiresAt = Date.now() + 30_000
      this.pending = { command: { token, ref: plan.ref, action: plan.kind, ...(action.text ? { text: action.text } : {}) },
        id: approvalId, expires: expiresAt, description, inputGeneration }
      this.expiry = setTimeout(() => this.fail(run, new Error('expired')), 30_000)
      this.emit({ phase: 'approval', step, message, action, approvalId, expiresAt })
    } catch (err) { this.fail(run, err) }
  }

  private guide(run: Run, state: KundiveState): void {
    this.expiry = setTimeout(() => {
      if (this.run !== run) return
      this.expiry = undefined
      if (run.instructionVersion) void this.ports.native.request('clear').catch(err => this.fail(run, err))
      else this.end({ ...state, phase: 'done' })
    }, 12_000)
    this.emit(run.instructionVersion ? { ...state, phase: 'listening' } : state)
  }

  async approve(approvalId: string): Promise<void> {
    const run = this.run, pending = this.pending
    if (!run || run.task.mode !== 'operate' || !pending || pending.id !== approvalId || this.state.phase !== 'approval') throw new Error('stale')
    this.pending = undefined
    clearTimeout(this.expiry)
    const step = run.step
    this.emit({ phase: 'executing', step })
    try {
      if (Date.now() >= pending.expires) throw new Error('expired')
      await this.validate(run)
      this.check(run)
      if (Date.now() >= pending.expires) throw new Error('expired')
      if (desktopInputArbiter.idleGeneration() !== pending.inputGeneration) throw new Error('stale')
      const release = desktopInputArbiter.beginAi(true)
      let settle!: () => void
      const settled = new Promise<void>(resolve => { settle = resolve })
      const lease = { release() { release(); settle() }, settled }
      this.lease = lease
      try {
        await this.ports.native.request('arm', { token: pending.command.token })
        this.check(run)
        if (Date.now() >= pending.expires) throw new Error('expired')
        this.inFlight = true
        const result = await this.ports.native.request('execute', pending.command)
        this.check(run)
        if (result.verified !== true) throw new Error('unverified')
        this.inFlight = false
        run.last = { description: pending.description, text: pending.command.text, version: run.instructionVersion }
        run.verified.push(run.instructionVersion ? `[${run.instructionVersion}] ${pending.description}` : pending.description)
        if (run.verified.length > 8) run.verified.shift()
        await this.ports.native.request('disarm')
        this.check(run)
      } finally {
        if (this.lease === lease) {
          lease.release()
          this.lease = undefined
        }
      }
      await this.advance(run)
    } catch (err) { this.fail(run, err) }
  }
}
