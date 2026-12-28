import { randomUUID } from 'node:crypto'
import { desktopCandidates, resolveRoute, routeInput, targetKey } from './desktop'
import { isDesktopBrowserTask, type KundiveState, type KundiveTarget, type KundiveTask } from '../../shared/kundive'
import { desktopInputArbiter } from '../remote-desktop/input-arbiter'
import { type Clarification, type ControlStep, type ScriptStep, type SingleStep, TURN_LIMIT, labelKey, matchLiveTarget, parsePlan, planInput, recheckScript } from './plan'
import type { DriveTurn, KundivePorts, KundiveSessionApi } from './ports'
import type { NativeCommands, NativeEvent } from './protocol'

type Run = {
  task: KundiveTask
  controller: AbortController
  step: number
  verified: string[]
  completed: Map<string, { version?: number; text?: string; desired?: boolean }>
  directBrowser?: boolean
  previewOnly?: true
  asr?: DriveTurn['asr']
  liveMention?: string
  question?: Clarification
  clarification?: Clarification
  // Only the local helper can revalidate the original window. Never rebind by title.
  questionTarget?: { id: number; target: KundiveTarget }
  progress: number
  holdAfterReceipt?: boolean
  previousReply?: string
  instructionVersion?: number
}
// Only a live, single-use approval may carry the rest of a script. A pause,
// correction or takeover replaces the run and drops pending, never copying it.
type Script = { steps: ScriptStep[]; total: number }
type Operation =
  | { kind: 'control'; script?: Script; key: string; desired?: boolean; command: NativeCommands['execute'][0]; description: string }
  | { kind: 'browser'; command: NativeCommands['openBrowser'][0] }
type Approval = { target?: KundiveTarget; operation: Operation; id: string; expires: number; inputGeneration: number }
const safeCodes = new Set(['unsafe', 'scope', 'invalid-plan', 'no-controls', 'stale', 'unavailable', 'permissions',
  'no-target', 'model', 'changed', 'timeout', 'unverified', 'no-progress', 'limit', 'expired', 'DESKTOP_BUSY', 'HUMAN_CONTROL_ACTIVE'])

function describeAction(step: ControlStep, label: string) {
  return { kind: step.kind, label, ...(step.kind === 'setText' ? { text: step.text } : {}),
    ...(step.kind === 'press' ? { desired: step.desired } : {}) }
}

function progressKey(run: Run, step: ControlStep, label: string, target?: KundiveTarget) {
  const key = JSON.stringify([target && targetKey(target), step.kind, labelKey(label)])
  const previous = run.completed.get(key)
  const action = describeAction(step, label)
  if (previous && (previous.version === run.instructionVersion ||
      (previous.text === action.text && previous.desired === action.desired))) throw new Error('no-progress')
  return key
}

function receiptMessage(run: Run) {
  const zh = /\p{Script=Han}/u.test(run.task.instruction)
  if (!run.progress) return zh ? '本轮未执行任何操作。' : 'No action was performed this turn.'
  return zh ? `已核验 ${run.progress} 个操作，请检查最终结果。` : `Verified actions: ${run.progress}. Please check the result.`
}

/** Only an opted-in Drive can keep a screened frame in its separate read-only cache. */
export class KundiveSession implements KundiveSessionApi {
  state: KundiveState = { phase: 'idle', step: 0 }
  private run?: Run
  private pending?: Approval
  private expiry?: ReturnType<typeof setTimeout>
  private lease?: { release(): void; settled: Promise<void> }
  private inFlight: false | Operation['kind'] = false
  // A launch can activate the browser before the OS acknowledges the request.
  // This is a terminal handoff, never a grant to keep observing after blur.
  get launchingBrowser(): boolean { return this.inFlight === 'browser' }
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
    // A later failure never rolls back earlier verified writes. Keep the
    // failure reason visible and report only the receipts we actually got.
    if (this.run?.progress && (state.phase === 'error' || state.phase === 'stopped')) {
      state = { ...state, verifiedCount: this.run.progress, message: receiptMessage(this.run) }
    }
    if (this.run?.task.desktop) state = { ...state, desktop: true }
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

  async start(task: KundiveTask, options?: { drive: true } & DriveTurn): Promise<void> {
    if (this.run || this.lease) throw new Error('busy')
    if (task.desktop && (task.windowId !== 0 || !task.controls || task.includePrevious)) throw new Error('scope')
    if (options?.drive && (task.includePrevious || !task.instruction.trim() || task.instruction.length > 4000)) throw new Error('scope')
    // Copy only the visible answer before observing replaces it. No old grant,
    // instruction, control identifiers, verified actions or pixels survive.
    const previousReply = task.includePrevious && this.state.phase === 'done' ? this.state.message : undefined
    if (task.includePrevious && (!previousReply || task.mode === 'operate')) throw new Error('scope')
    const run: Run = { task: structuredClone(task), controller: new AbortController(), step: 0, previousReply,
      verified: options?.verified ?? [], liveMention: options?.liveMention,
      completed: new Map(), directBrowser: options?.directBrowser, previewOnly: options?.previewOnly, asr: options?.asr,
      progress: 0, instructionVersion: options?.drive ? 1 : undefined }
    this.run = run
    await this.advance(run)
  }

  // Only the speech detector can request this short barrier. A real takeover,
  // Stop, loss of focus or a missing receipt still ends an in-flight write.
  holdSubmittedWrite() {
    if (!this.run?.instructionVersion || this.inFlight !== 'control' || !this.lease) return
    this.run.holdAfterReceipt = true
    return this.lease.settled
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

  async steer(instruction: string, turn: DriveTurn = {}): Promise<void> {
    const run = this.run
    if (!run?.instructionVersion) throw new Error('stale')
    if (this.inFlight) return this.fail(run, new Error('unverified'))
    if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 4000) {
      return this.fail(run, new Error('scope'))
    }
    const next = this.replace(run)
    next.task = { ...run.task, instruction: instruction.trim() }
    next.directBrowser = turn.directBrowser && !run.question
    next.previewOnly = turn.previewOnly
    next.asr = turn.asr
    next.liveMention = turn.liveMention
    next.verified = turn.verified ?? run.verified
    next.clarification = turn.answer ? run.question : undefined
    next.questionTarget = next.clarification ? run.questionTarget : undefined
    next.question = undefined
    next.instructionVersion = run.instructionVersion + 1
    next.step = 0
    next.progress = 0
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

  private async model(run: Run, request: Parameters<KundivePorts['plan']>[0], desktopTarget?: KundiveTarget) {
    this.emit({ phase: 'planning', step: run.step, ...(desktopTarget && { desktopTarget }) })
    this.check(run)
    this.expiry = setTimeout(() => this.fail(run, new Error('timeout')), 30_000)
    const reply = await this.ports.plan(request, run.controller.signal)
    this.check(run)
    clearTimeout(this.expiry)
    this.expiry = undefined
    await this.validate(run)
    return reply
  }

  private async finish(run: Run, answer: { kind: 'ask' | 'done'; message: string }, target?: Run['questionTarget']) {
    const live = !!run.instructionVersion
    const receipt = answer.kind === 'done' && run.task.mode !== 'guide'
    const result: KundiveState = { phase: live ? 'listening' : 'done', step: run.step, message: answer.message }
    if (receipt) {
      // No model assertion is evidence of a write, even in single-window mode.
      result.verifiedCount = run.progress
      result.message = receiptMessage(run)
    }
    if (!live) return this.end(result)
    await this.ports.native.request('clear')
    this.check(run)
    if (answer.kind === 'ask') {
      // One pending question; keep at most four completed pairs as context,
      // never refs, observations, approvals or a source of literal write values.
      const prior = run.clarification
      run.question = { instruction: prior?.instruction ?? run.task.instruction, question: answer.message }
      if (prior) {
        run.question.history = [...(prior.history ?? []), { question: prior.question, answer: run.task.instruction }].slice(-4)
      }
      run.questionTarget = target
      result.awaitingAnswer = true
      if (target) result.desktopTarget = target.target
    } else run.questionTarget = undefined
    run.clarification = undefined
    this.emit(result)
  }

  private async advance(run: Run, script?: Script): Promise<void> {
    try {
      this.check(run)
      const remaining = TURN_LIMIT - run.step
      if (remaining < 1) throw new Error('limit')
      const step = ++run.step
      const generation = script && desktopInputArbiter.idleGeneration()
      if (run.previewOnly && run.task.desktop) throw new Error('scope')
      const task = run.previewOnly ? { ...run.task, mode: 'guide' as const } : run.task
      this.emit({ phase: 'observing', step })
      await this.validate(run)
      this.check(run)
      const { controls, image, mode } = task
      if (mode === 'operate' && !controls) throw new Error('scope')
      const inputGeneration = mode === 'operate' ? desktopInputArbiter.idleGeneration() : undefined
      if (script && (task.desktop || generation !== inputGeneration)) throw new Error('stale')
      if ((!run.instructionVersion || run.directBrowser) && inputGeneration !== undefined && isDesktopBrowserTask(task)) {
        // Resolve locally even when no windows exist. No inventory or model
        // request is needed, and only a direct user instruction can get here.
        const { token, label } = await this.ports.native.request('browser')
        this.check(run)
        return this.review(run, inputGeneration, { kind: 'browser', command: { token } }, { kind: 'openBrowser', label })
      }
      let windowId = task.windowId
      let desktopTarget: KundiveTarget | undefined
      if (task.desktop && run.clarification && run.questionTarget) {
        windowId = run.questionTarget.id
        desktopTarget = run.questionTarget.target
      } else if (task.desktop) {
        const candidates = desktopCandidates(await this.ports.native.request('windows'))
        await this.validate(run)
        this.check(run)
        const raw = await this.model(run, routeInput(task, candidates, run.verified, run.instructionVersion, run.clarification))
        this.check(run)
        const route = resolveRoute(raw, candidates)
        if (route.kind !== 'window') return await this.finish(run, route)
        const { id, app, title } = route.selected
        windowId = id
        desktopTarget = { app, title }
        this.emit({ phase: 'observing', step, desktopTarget })
        this.check(run)
        if (inputGeneration !== undefined && desktopInputArbiter.idleGeneration() !== inputGeneration) throw new Error('stale')
      }
      const context = desktopTarget ? { desktopTarget } : {}
      const observation = await this.ports.native.request('observe', { windowId, controls, image, mode })
      this.check(run)
      const observedAt = Date.now()
      if (!image && !observation.controls.length) throw new Error('no-controls')
      if (observation.image && this.ports.inspectImage) {
        await this.ports.inspectImage(observation.image, run.controller.signal)
        this.check(run)
      }
      await this.validate(run)
      this.check(run)
      if (run.instructionVersion && !task.desktop && image && observation.image) {
        this.ports.rememberImage?.(observation.image, observedAt)
      }
      let plan: SingleStep
      if (script) {
        recheckScript(script.steps, task, observation, run.clarification)
        plan = script.steps[0].step
      } else {
        const liveRef = run.liveMention ? matchLiveTarget(run.liveMention, observation) : undefined
        run.liveMention = undefined
        const input = planInput(task, observation, run.verified, run.previousReply, run.instructionVersion,
          desktopTarget, run.clarification, remaining, run.asr, liveRef)
        const text = await this.model(run, input, desktopTarget)
        this.check(run)
        let reply: ReturnType<typeof parsePlan>
        try { reply = parsePlan(text, task, observation, run.clarification, remaining) } catch (error) {
          // A rejected prediction is disposable. Never suppress validation,
          // native inspection or permission errors while waiting for final speech.
          if (run.previewOnly) return this.pauseDrive()
          throw error
        }
        if (reply.kind === 'act') {
          // Don't even mark step one if a later step is a known replay.
          for (const item of reply.steps) progressKey(run, item.step, item.label)
          script = { steps: reply.steps, total: reply.steps.length }
          plan = reply.steps[0].step
        } else plan = reply
      }
      if (script && inputGeneration !== undefined && desktopInputArbiter.idleGeneration() !== inputGeneration) throw new Error('stale')
      if (plan.kind === 'ask' || plan.kind === 'done') return await this.finish(run, plan,
        desktopTarget ? { id: windowId, target: desktopTarget } : undefined)
      const { message } = plan
      const token = observation.token
      await this.ports.native.request('mark', plan.kind === 'highlight' ? { token, rect: plan.rect } : { token, ref: plan.ref })
      this.check(run)
      if (plan.kind === 'highlight' || plan.kind === 'point') return this.guide(run, { phase: 'guiding', step, message, ...context })
      const label = observation.controls.find(c => c.ref === plan.ref)!.label
      const action = describeAction(plan, label)
      if (inputGeneration === undefined) {
        const preview = script?.steps.slice(1).map(item => describeAction(item.step, item.label))
        return this.guide(run, { phase: 'guiding', step, message, action, ...(preview && { preview }), ...context })
      }
      const description = plan.kind === 'press' ? `press ${label} → ${plan.desired}` : `${plan.kind} ${label}`
      const key = progressKey(run, plan, label, desktopTarget)
      this.review(run, inputGeneration, { kind: 'control', key, description, desired: action.desired, script,
        command: { token, ref: plan.ref, action: plan.kind, ...(action.text ? { text: action.text } : {}) } }, action, message, desktopTarget)
    } catch (err) { this.fail(run, err) }
  }

  private review(run: Run, inputGeneration: number, operation: Operation, action: NonNullable<KundiveState['action']>,
    message?: string, target?: KundiveTarget) {
    if (desktopInputArbiter.idleGeneration() !== inputGeneration) throw new Error('stale')
    const approvalId = randomUUID(), expiresAt = Date.now() + 30_000
    this.pending = { operation, id: approvalId, expires: expiresAt, inputGeneration, target }
    this.expiry = setTimeout(() => this.fail(run, new Error('expired')), 30_000)
    const script = operation.kind === 'control' && operation.script
    this.emit({ phase: 'approval', step: run.step, message, action, approvalId, expiresAt, ...(target && { desktopTarget: target }),
      ...(script && { script: { position: script.total - script.steps.length + 1, total: script.total } }) })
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
    this.emit({ phase: 'executing', step, ...(this.state.script && { script: this.state.script }),
      ...(pending.target && { desktopTarget: pending.target }) })
    let resumeFrames: (() => void) | undefined
    try {
      const reservation = this.ports.reserveInput?.()
      if (reservation) resumeFrames = await reservation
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
        const { operation } = pending
        await this.ports.native.request('arm', { token: operation.command.token })
        this.check(run)
        if (Date.now() >= pending.expires) throw new Error('expired')
        this.inFlight = operation.kind
        if (operation.kind === 'browser') {
          const result = await this.ports.native.request('openBrowser', operation.command)
          this.check(run)
          if (result.opened !== true) throw new Error('unverified')
          return this.end({ phase: 'done', step, message: /\p{Script=Han}/u.test(run.task.instruction)
            ? '系统已接受打开默认浏览器的请求。' : 'The system accepted the request to open your default browser.' })
        }
        const result = await this.ports.native.request('execute', operation.command)
        this.check(run)
        if (result.verified !== true) throw new Error('unverified')
        this.inFlight = false
        run.progress++
        run.completed.set(operation.key, { text: operation.command.text, desired: operation.desired, version: run.instructionVersion })
        run.questionTarget = undefined
        // Keep only bounded, descriptive history. Never send tokens, refs or text values.
        const detail = pending.target ? JSON.stringify({ ...pending.target, action: operation.description }) : operation.description
        run.verified.push(run.instructionVersion ? `[${run.instructionVersion}] ${detail}` : detail)
        if (run.verified.length > 8) run.verified.shift()
        await this.ports.native.request('disarm')
        this.check(run)
      } finally {
        if (this.lease === lease) {
          lease.release()
          this.lease = undefined
        }
      }
      resumeFrames?.()
      resumeFrames = undefined
      if (run.holdAfterReceipt) {
        run.holdAfterReceipt = false
        this.pauseDrive()
        return
      }
      const script = pending.operation.kind === 'control' && pending.operation.script
      if (!script) return await this.advance(run)
      // The helper already read back the final result. No completion inference,
      // redundant screenshot or automatic execution of the next step.
      if (script.steps.length === 1) return await this.finish(run, { kind: 'done', message: '' })
      await this.advance(run, { steps: script.steps.slice(1), total: script.total })
    } catch (err) { this.fail(run, err) }
    finally { resumeFrames?.() }
  }
}
