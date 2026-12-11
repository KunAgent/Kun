import { Worker } from 'node:worker_threads'
import type {
  SessionUsageAggregateQuery,
  SessionUsageAggregateResponse
} from '../contracts/usage-query.js'
import type { SessionUsageRecord } from '../ports/session-store.js'
import { UsageIndexUnavailableError } from './usage-errors.js'
import { runtimeFileUrl } from '../runtime/runtime-file-paths.js'
import type { PooledUsageWorkerResponse } from './usage-query-worker.js'

export const USAGE_QUERY_TIMEOUT_MS = 20_000
export const USAGE_WORKER_IDLE_TTL_MS = 15_000
const USAGE_QUERY_RESULT_TTL_MS = 1_000
const USAGE_QUERY_RECENT_MAX = 32
const USAGE_QUERY_MAX_PENDING = 64

function usageTimeout(): UsageIndexUnavailableError {
  return new UsageIndexUnavailableError('usage_query_timeout', 'Usage index query timed out')
}

type UsageJob = {
  controller: AbortController
  subscribers: number
  request: Promise<SessionUsageAggregateResponse>
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(signal.reason)
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

type RecentResult = { value: SessionUsageAggregateResponse; settledAt: number }

/**
 * Single-concurrency reusable worker lane that terminates its V8 isolate after
 * a short idle window, avoiding repeated isolate churn and unbounded fan-out.
 */
class UsageWorkerLane {
  private worker: Worker | null = null
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private nextRequestId = 1
  private closed = false

  constructor(private readonly idleTtlMs: number) {}

  async close(): Promise<void> {
    this.closed = true
    await this.disposeWorker()
  }

  private clearIdleTimer(): void {
    if (!this.idleTimer) return
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  private scheduleIdleDispose(): void {
    this.clearIdleTimer()
    if (!this.worker) return
    this.worker.unref()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      void this.disposeWorker()
    }, this.idleTtlMs)
    this.idleTimer.unref?.()
  }

  private async disposeWorker(): Promise<void> {
    this.clearIdleTimer()
    const current = this.worker
    this.worker = null
    if (!current) return
    await current.terminate().catch(() => undefined)
  }

  private ensureWorker(): Worker {
    if (this.closed) {
      throw new UsageIndexUnavailableError('usage_index_unavailable', 'Usage query executor is closed')
    }
    this.clearIdleTimer()
    if (this.worker) {
      this.worker.ref()
      return this.worker
    }
    const created = new Worker(runtimeFileUrl(import.meta.url, 'manager/usage-query-worker.js'))
    this.worker = created
    return created
  }

  run(input: {
    sqlitePath: string
    query: SessionUsageAggregateQuery
    liveRecords: SessionUsageRecord[]
  }, signal: AbortSignal): Promise<SessionUsageAggregateResponse> {
    signal.throwIfAborted()
    const worker = this.ensureWorker()
    const requestId = this.nextRequestId++
    return new Promise((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
        worker.off('message', onMessage)
        worker.off('error', onError)
        worker.off('exit', onExit)
      }
      const failAndReset = (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        if (this.worker === worker) this.worker = null
        void worker.terminate().catch(() => undefined)
        reject(error)
      }
      const onMessage = (message: PooledUsageWorkerResponse) => {
        if (settled || message.id !== requestId) return
        settled = true
        cleanup()
        if (this.closed) void this.disposeWorker()
        else this.scheduleIdleDispose()
        if (message.ok) resolve(message.result)
        else reject(new UsageIndexUnavailableError('usage_index_unavailable', message.error))
      }
      const onError = (error: Error) => {
        const message = error instanceof Error ? error.message : String(error)
        failAndReset(new UsageIndexUnavailableError('usage_index_unavailable', message, { cause: error }))
      }
      const onExit = (code: number) => {
        failAndReset(new UsageIndexUnavailableError(
          'usage_index_unavailable',
          `Usage query worker exited with code ${code}`
        ))
      }
      const onAbort = () => failAndReset(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      worker.on('message', onMessage)
      worker.once('error', onError)
      worker.once('exit', onExit)
      try { worker.postMessage({ id: requestId, ...input }) } catch (error) { failAndReset(error) }
    })
  }
}

export class UsageQueryExecutor {
  private readonly inflight = new Map<string, UsageJob>()
  private pending = 0
  private closed = false
  private readonly recent = new Map<string, RecentResult>()
  private readonly globalLane: UsageWorkerLane
  private readonly scopedLane: UsageWorkerLane
  private globalQueryTail: Promise<void> = Promise.resolve()
  private scopedQueryTail: Promise<void> = Promise.resolve()
  private epoch = 0

  constructor(
    private readonly sqlitePath: string,
    private readonly workerRunner?: (
      query: SessionUsageAggregateQuery,
      liveRecords: SessionUsageRecord[]
    ) => Promise<SessionUsageAggregateResponse>,
    idleTtlMs = USAGE_WORKER_IDLE_TTL_MS
  ) {
    const ttl = Math.max(50, Math.floor(idleTtlMs))
    this.globalLane = new UsageWorkerLane(ttl)
    this.scopedLane = new UsageWorkerLane(ttl)
  }

  invalidate(): void {
    this.epoch += 1
    this.recent.clear()
  }

  async close(): Promise<void> {
    this.closed = true
    this.invalidate()
    const closing = Promise.all([this.globalLane.close(), this.scopedLane.close()])
    for (const job of this.inflight.values()) {
      job.controller.abort(new UsageIndexUnavailableError('usage_index_unavailable', 'Usage query executor is closed'))
    }
    await closing
  }

  execute(
    query: SessionUsageAggregateQuery,
    liveRecords: SessionUsageRecord[] = [],
    signal?: AbortSignal
  ): Promise<SessionUsageAggregateResponse> {
    if (signal?.aborted) return Promise.reject(signal.reason)
    if (this.closed) return Promise.reject(new UsageIndexUnavailableError('usage_index_unavailable', 'Usage query executor is closed'))
    const epoch = this.epoch
    this.pruneRecent()
    const queryKey = JSON.stringify({ query, liveRecords })
    const key = `${epoch}:${queryKey}`
    const cached = this.recent.get(key)
    if (cached && Date.now() - cached.settledAt <= USAGE_QUERY_RESULT_TTL_MS) {
      return Promise.resolve(cached.value)
    }
    const active = this.inflight.get(key)
    if (active && !active.controller.signal.aborted) return this.subscribe(active, signal)
    if (this.pending >= USAGE_QUERY_MAX_PENDING) {
      return Promise.reject(new UsageIndexUnavailableError('usage_index_unavailable', 'Usage query queue is full'))
    }
    const controller = new AbortController()
    const deadline = Date.now() + USAGE_QUERY_TIMEOUT_MS
    const timer = setTimeout(() => controller.abort(usageTimeout()), USAGE_QUERY_TIMEOUT_MS)
    timer.unref?.()
    const globalQuery = isGlobalUsageQuery(query)
    const run = (): Promise<SessionUsageAggregateResponse> => {
      if (Date.now() >= deadline) controller.abort(usageTimeout())
      controller.signal.throwIfAborted()
      return this.workerRunner
        ? untilAborted(this.workerRunner(query, liveRecords), controller.signal)
        : (globalQuery ? this.globalLane : this.scopedLane).run({ sqlitePath: this.sqlitePath, query, liveRecords }, controller.signal)
    }
    ++this.pending
    const tail = globalQuery ? this.globalQueryTail : this.scopedQueryTail
    const execution = tail.then(run).finally(() => { --this.pending })
    const next = execution.then(() => undefined, () => undefined)
    if (globalQuery) this.globalQueryTail = next
    else this.scopedQueryTail = next
    const request = untilAborted(execution, controller.signal).then((value) => {
      if (this.epoch === epoch) {
        this.recent.set(key, { value, settledAt: Date.now() })
        this.pruneRecent()
      }
      return value
    }).finally(() => {
      clearTimeout(timer)
      if (this.inflight.get(key)?.controller === controller) this.inflight.delete(key)
    })
    const job = { controller, subscribers: 0, request }
    this.inflight.set(key, job)
    return this.subscribe(job, signal)
  }

  private subscribe(job: UsageJob, signal?: AbortSignal): Promise<SessionUsageAggregateResponse> {
    ++job.subscribers
    // Keep deduplication for local callers; an individual HTTP cancellation
    // must not stop a query another caller is still waiting for.
    if (!signal) return job.request
    return untilAborted(job.request, signal).finally(() => {
      if (--job.subscribers === 0 && signal.aborted) job.controller.abort(signal.reason)
    })
  }

  private pruneRecent(): void {
    const now = Date.now()
    for (const [key, value] of this.recent) {
      if (now - value.settledAt > USAGE_QUERY_RESULT_TTL_MS) this.recent.delete(key)
    }
    while (this.recent.size > USAGE_QUERY_RECENT_MAX) {
      const oldest = this.recent.keys().next().value
      if (oldest === undefined) break
      this.recent.delete(oldest)
    }
  }
}

function isGlobalUsageQuery(query: SessionUsageAggregateQuery): boolean {
  return query.groupBy === 'day' ||
    query.groupBy === 'model' ||
    query.groupBy === 'provider_local_cost' ||
    query.groupBy === 'thread' && !query.threadId
}
