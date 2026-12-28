import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { isQuotaFailure, QuotaJobSchema, QuotaTargetSchema, type QuotaCommand, type QuotaJob } from '../contracts/quota-coordination.js'
import type { RuntimeEvent } from '../contracts/events.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { StartTurnRequest, Turn } from '../contracts/turns.js'
import { latestExecutedTurn, restartSourceIsCurrent } from '../domain/queue-execution-state.js'
import { AccountHealthService, minute, sameTarget, type ResolveAllowance } from './account-health.js'

const stored = QuotaJobSchema.extend({ target: QuotaTargetSchema, binding: z.string().length(64),
  lastPositive: z.number().optional(), sawZero: z.boolean() })
type Watch = z.infer<typeof stored>
const keyOf = (threadId: string, turnId: string) => `${threadId}:${turnId}`
const snapshot = (thread: ThreadRecord) => JSON.stringify([thread.workspace, thread.approvalPolicy,
  thread.sandboxMode, thread.approvalReviewer, thread.executionConfig, thread.agentSurface, thread.mode])
const binding = (thread: ThreadRecord, identity: string) => createHash('sha256').update(snapshot(thread)).update(identity).digest('hex')
const jobView = ({ threadId, turnId, status, nextCheck, createdAt }: Watch): QuotaJob =>
  ({ threadId, turnId, status, nextCheck, createdAt })
const allowed = (thread: ThreadRecord, turnId: string) => thread.status !== 'archived' && !thread.executionUnit &&
  (!thread.agentSurface || thread.agentSurface === 'code') && restartSourceIsCurrent(thread, turnId) &&
  !thread.turns.some(t => t.status === 'queued' || t.status === 'running')

/** No sender, prompt, tokens or approval grants. A positive observation is only a reminder. */
export class QuotaCoordinator {
  readonly health: AccountHealthService
  private jobs = new Map<string, Watch>()
  private exhausted = new Map<string, string>()
  private claimed = new Map<string, string>()
  private grants = new Map<string, { threadId: string; turnId: string; policy: string; expires: number }>()
  private timer?: ReturnType<typeof setInterval>
  private ticking?: Promise<void>
  private saving = Promise.resolve()
  private stopped = false
  private log: { threadId: string; turnId: string; at: number; action: string }[] = []
  constructor(private file: string, private get: (id: string) => Promise<ThreadRecord | null>,
    private resolve: ResolveAllowance, private now = Date.now) {
    this.health = new AccountHealthService(resolve, now)
  }
  async restore() {
    const data = await readFile(this.file, 'utf8').catch(() => '')
    if (!data) return
    try {
      const parsed = z.object({ jobs: z.array(stored).max(64), log: z.array(z.object({ threadId: z.string(),
        turnId: z.string(), at: z.number(), action: z.string() })).max(128) }).parse(JSON.parse(data))
      this.log = parsed.log
      for (const job of parsed.jobs) {
        // A restart invalidates the positive sample, never the need to review.
        this.jobs.set(job.threadId, job.status === 'review' ? job : { ...job, status: 'waiting', lastPositive: undefined,
          nextCheck: job.status === 'ready' ? this.now() : job.nextCheck })
      }
    } catch { /* Corrupt or incompatible snapshots cannot authorize any work. */ }
  }
  start() {
    if (this.timer || this.stopped) return
    const wake = () => { void this.tick().catch(() => undefined) }
    this.timer = setInterval(wake, 15_000)
    this.timer.unref()
    wake()
  }
  async shutdown() {
    this.stopped = true
    clearInterval(this.timer)
    await this.ticking?.catch(() => undefined)
    await this.saving
  }
  private save(job: Watch, action: string) {
    this.log = [...this.log.slice(-127), { threadId: job.threadId, turnId: job.turnId, at: this.now(), action }]
    const data = JSON.stringify({ jobs: [...this.jobs.values()], log: this.log })
    const result = this.saving.then(() => atomicWriteFile(this.file, data, { durable: true }))
    this.saving = result.catch(() => undefined)
    return result
  }
  attention() {
    return { jobs: [...this.jobs.values()].map(jobView), exhausted: [...this.exhausted]
      .filter(([id]) => !this.jobs.has(id)).map(([threadId, turnId]) => ({ threadId, turnId })) }
  }
  clearThread(threadId: string) {
    this.exhausted.delete(threadId)
    const job = this.jobs.get(threadId)
    if (!job) return
    this.jobs.delete(threadId)
    void this.save(job, 'cleared').catch(() => undefined)
  }
  record(event: RuntimeEvent) {
    if (event.kind === 'turn_started' || event.kind === 'turn_queued') this.clearThread(event.threadId)
    if (event.kind !== 'turn_failed' || !event.turnId || !isQuotaFailure(event.code ?? '', event.message ?? '', event.modelRequestFailure)) return
    this.exhausted.set(event.threadId, event.turnId)
    if (this.exhausted.size > 512) this.exhausted.delete(this.exhausted.keys().next().value!)
  }
  async command(cmd: QuotaCommand) {
    if (this.stopped) return
    if (cmd.action === 'release') {
      this.health.release(cmd.lease)
      this.grants.delete(cmd.lease)
      return { ok: true }
    }
    const { threadId } = cmd
    if (cmd.action === 'dismiss') {
      const old = this.jobs.get(threadId)
      if ((old?.turnId ?? this.exhausted.get(threadId)) !== cmd.turnId) return
      if (this.exhausted.get(threadId) === cmd.turnId) this.exhausted.delete(threadId)
      if (old) {
        this.jobs.delete(threadId)
        try { await this.save(old, 'dismissed') } catch (error) {
          // A failed durable cancellation must remain visible so it can be retried.
          if (!this.jobs.has(threadId)) this.jobs.set(threadId, { ...old, status: 'review' })
          throw error
        }
      }
      return { ok: true }
    }
    const thread = await this.get(threadId)
    if (!thread || thread.status === 'archived') return
    if (cmd.action === 'health') return this.health.inspect(cmd.target, thread.workspace, cmd.probe)
    const { target, turnId, version } = cmd
    if (!allowed(thread, turnId)) return
    const failed = latestExecutedTurn(thread)!
    if (failed.gatewayBinding || (this.exhausted.get(threadId) !== turnId &&
        !isQuotaFailure(failed.terminalCode ?? '', failed.error ?? '', undefined, failed.harnessId))) return
    const source = keyOf(threadId, turnId)
    if (this.claimed.has(source)) return
    const sample = await this.health.inspect(target, thread.workspace, 'peek', version)
    if (sample.version !== version) return
    if (cmd.action === 'reserve') {
      for (const [id, grant] of this.grants) if (grant.expires <= this.now()) this.grants.delete(id)
      const lease = !this.claimed.has(source) && this.health.reserve(source, target, version)
      if (!lease) return
      this.grants.set(lease, { threadId, turnId, policy: snapshot(thread), expires: this.now() + 90_000 })
      return { lease }
    }
    if (!sameTarget(failed, target)) return
    const identity = (await this.resolve(target, thread.workspace))?.identity
    if (!identity || !this.health.matches(target, identity, version) || this.jobs.size >= 64 || this.claimed.has(source)) return
    const previous = this.jobs.get(threadId)
    if (previous) return previous.turnId === turnId ? jobView(previous) : undefined
    const now = this.now()
    const job: Watch = { threadId, turnId, target, binding: binding(thread, identity), status: 'waiting',
      nextCheck: Math.max(now + minute, sample.cooldownUntil ?? 0), createdAt: now, sawZero: sample.left === 0 }
    this.jobs.set(threadId, job)
    try { await this.save(job, 'waiting') } catch (e) {
      if (this.jobs.get(threadId) === job) this.jobs.delete(threadId)
      throw e
    }
    return jobView(job)
  }

  /** Called inside the destination admission fence, before storing the new turn. */
  async admit(thread: ThreadRecord, turn: Turn, request: StartTurnRequest) {
    const id = request.quotaLease
    if (!id) { this.health.track(turn); return true }
    const grant = this.grants.get(id), lease = this.health.lease(id)
    if (!grant || !lease || request.clientSurface !== 'gui' || request.scheduledFor || request.enqueueIfBusy ||
        request.expectedLatestTurnId !== (thread.id === grant.threadId ? grant.turnId : null)) return false
    const verified = await this.health.inspect(lease.target, thread.workspace, 'peek', lease.version)
    if (!verified.left || verified.version !== lease.version) return false
    const origin = thread.id === grant.threadId ? thread : await this.get(grant.threadId)
    if (!origin || !allowed(origin, grant.turnId) || origin.workspace !== thread.workspace || snapshot(origin) !== grant.policy) return false
    const failed = latestExecutedTurn(origin)!
    if (failed.approvalPolicy !== turn.approvalPolicy || failed.sandboxMode !== turn.sandboxMode ||
        failed.approvalReviewer !== turn.approvalReviewer || this.claimed.has(lease.source) || !this.health.consume(id, turn)) return false
    this.grants.delete(id)
    this.claimed.set(lease.source, turn.id)
    if (this.claimed.size > 512) this.claimed.delete(this.claimed.keys().next().value!)
    return true
  }
  committed(turnId: string) {
    for (const [key, id] of this.claimed) if (id === turnId) this.clearThread(key.split(':')[0])
  }
  rollback(turnId: string) {
    this.health.finish(turnId)
    for (const [key, id] of this.claimed) if (id === turnId) this.claimed.delete(key)
  }
  tick() {
    return this.ticking ??= this.run().finally(() => { this.ticking = undefined })
  }
  private async run() {
    for (const [id, job] of this.jobs) {
      if (this.stopped || job.status === 'review') continue
      const thread = await this.get(id)
      if (this.jobs.get(id) !== job) continue
      if (!thread || !allowed(thread, job.turnId)) { this.clearThread(id); continue }
      if (job.nextCheck > this.now() && this.now() - job.createdAt < 7 * 86400_000) continue
      const source = await this.resolve(job.target, thread.workspace).catch(() => undefined)
      const now = this.now()
      let next: Watch = { ...job, status: 'review', nextCheck: 0 }
      if (source && binding(thread, source.identity) === job.binding && now - job.createdAt < 7 * 86400_000) {
        const sample = await this.health.inspect(job.target, thread.workspace, 'read', undefined, source.identity)
        if (sample.version && sample.reason !== 'auth' && this.health.matches(job.target, source.identity, sample.version)) {
          const at = sample.observedAt
          const positive = !!sample.left && at !== undefined && at >= job.createdAt
          const ready = positive && (job.sawZero || job.lastPositive !== undefined && at > job.lastPositive)
          next = { ...job, status: ready ? 'ready' : 'waiting', sawZero: job.sawZero || sample.left === 0,
            nextCheck: Math.max(now + (ready ? 5 : 1) * minute, sample.cooldownUntil ?? 0), lastPositive: positive ? at : undefined }
        }
      }
      if (this.jobs.get(id) !== job || this.stopped) continue
      this.jobs.set(id, next)
      await this.save(next, next.status)
    }
  }
}
