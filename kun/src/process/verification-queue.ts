import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { AbortableSemaphore } from '../shared/abortable-semaphore.js'
import { verificationMemoryPressure } from './verification-memory.js'

export type VerificationProgress = {
  status: 'queued' | 'running'
  summary: string
  queue_position?: number
  queued_at?: number
  queue_reason?: 'busy' | 'memory'
}

type Progress = (progress: VerificationProgress) => void | Promise<void>

/** Only apply to already-sanitized child environments. */
export function verificationEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, VITEST_MAX_WORKERS: '1' }
}

export class VerificationQueue {
  private readonly slots = new AbortableSemaphore(1, 'Verification')
  // Keep insertion order even when more requests arrive during the first probe.
  private readonly pending = new Set<(position: number) => void>()

  constructor(
    private readonly pressured = verificationMemoryPressure,
    private readonly pause: (signal: AbortSignal) => Promise<void> = signal => delay(5000, undefined, { signal })
  ) {}

  private remove(notify: (position: number) => void): void {
    if (!this.pending.delete(notify)) return
    let position = 0
    for (const update of this.pending) update(++position)
  }

  async acquire(signal: AbortSignal, report?: Progress): Promise<() => void> {
    signal.throwIfAborted()
    const queuedAt = Date.now()
    let updates = Promise.resolve()
    let previous = ''
    let reason: 'busy' | 'memory' = 'busy'
    const notify = (position: number) => {
      const key = `${reason}:${position}`
      if (!report || signal.aborted || key === previous) return
      previous = key
      const progress: VerificationProgress = {
        status: 'queued', queue_position: position, queued_at: queuedAt, queue_reason: reason,
        summary: reason === 'memory'
          ? 'Memory pressure is high. Checks will start automatically when it drops.'
          : `Waiting for verification (position ${position}). No command started yet.`
      }
      // Serialize transient updates so an old position cannot overwrite a newer one.
      updates = updates.then(() => signal.aborted ? undefined : report(progress)).catch(() => undefined)
    }
    const busy = this.slots.snapshot().active > 0
    const admission = this.slots.acquire(signal)
    this.pending.add(notify)
    if (busy) notify(this.pending.size)
    let release: (() => void) | undefined
    try {
      release = await admission
      signal.throwIfAborted()
      // Only one probe at a time. Keep the FIFO permit until memory recovers;
      // cancellation interrupts both the probe and the sleep, not running jobs.
      while (await this.pressured(signal)) {
        signal.throwIfAborted()
        reason = 'memory'
        notify(1)
        await this.pause(signal)
      }
      signal.throwIfAborted()
      this.remove(notify)
      if (previous && report) {
        await updates
        signal.throwIfAborted()
        await report({ status: 'running', summary: 'Verification slot acquired. Starting checks.' })
        signal.throwIfAborted()
      }
      return release
    } catch (error) {
      this.remove(notify)
      release?.()
      throw error
    }
  }
}

// One budget for all threads, subagents and worktrees in this runtime.
const queue = new VerificationQueue()
export function acquireVerificationSlot(signal: AbortSignal, report?: Progress): Promise<() => void> {
  return queue.acquire(signal, report)
}

/** A detached command keeps its slot past tool return, even if a lifecycle
 * notification fails. Attach before any post-launch awaits. */
export function releaseVerificationOnExit(child: ChildProcess, release: () => void): void {
  const done = () => {
    child.off('exit', done)
    child.off('close', done)
    release()
  }
  child.once('exit', done)
  child.once('close', done)
  if (child.exitCode != null || child.signalCode != null) done()
}

export async function withVerificationSlot<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
  report?: Progress
): Promise<T> {
  const release = await acquireVerificationSlot(signal, report)
  try {
    signal.throwIfAborted()
    return await work()
  } finally {
    release()
  }
}
