/**
 * Async front-end for `parseWorkDocument`.
 * Documents up to `WORK_PARSE_WORKER_THRESHOLD` parse synchronously — a
 * worker round-trip costs more than the parse at that size. Larger
 * documents go through a shared Web Worker so agent-streamed snapshots and
 * file opens never block the UI thread; stale requests are answered but
 * callers drop superseded results via their own cancellation.
 */
import {
  deserializeWorkContext,
  parseWorkDocument,
  type ParsedWorkDocument
} from './document-codec'
import type { ParseWorkerRequest, ParseWorkerResponse } from './parse-worker'

export const WORK_PARSE_WORKER_THRESHOLD = 50_000
export const WORK_PARSE_WORKER_IDLE_TERMINATE_MS = 30_000

type Pending = {
  resolve: (parsed: ParsedWorkDocument) => void
  reject: (error: Error) => void
}

let worker: Worker | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
let terminateWhenIdle = false
let requestId = 0
const pending = new Map<number, Pending>()

function cancelIdleTerminate(): void {
  if (!idleTimer) return
  clearTimeout(idleTimer)
  idleTimer = null
}

function scheduleIdleTerminate(): void {
  cancelIdleTerminate()
  if (!worker || pending.size > 0) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (pending.size === 0) terminateWorkParseWorker()
  }, WORK_PARSE_WORKER_IDLE_TERMINATE_MS)
}

/**
 * Terminates the shared worker immediately when idle, or marks it for
 * immediate teardown once in-flight parse requests finish so callers never
 * see a stalled promise.
 */
export function disposeIdleWorkParseWorker(): boolean {
  if (!worker) return false
  if (pending.size === 0) {
    terminateWorkParseWorker()
    return true
  }
  cancelIdleTerminate()
  terminateWhenIdle = true
  return false
}

export function terminateWorkParseWorker(): void {
  cancelIdleTerminate()
  terminateWhenIdle = false
  if (worker) {
    worker.terminate()
    worker = null
  }
  if (pending.size > 0) {
    const error = new Error('Markdown parse worker terminated')
    const entries = [...pending.values()]
    pending.clear()
    for (const entry of entries) {
      entry.reject(error)
    }
  }
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  cancelIdleTerminate()
  terminateWhenIdle = false
  if (!worker) {
    try {
      worker = new Worker(new URL('./parse-worker.ts', import.meta.url), { type: 'module' })
    } catch {
      return null
    }
    worker.onmessage = (event: MessageEvent<ParseWorkerResponse>) => {
      const response = event.data
      const entry = pending.get(response.id)
      if (!entry) return
      pending.delete(response.id)
      if (pending.size === 0) {
        if (terminateWhenIdle) terminateWorkParseWorker()
        else scheduleIdleTerminate()
      }
      if (!response.ok) {
        entry.reject(new Error(response.error))
        return
      }
      entry.resolve({
        doc: response.doc,
        ctx: deserializeWorkContext(response.ctx),
        blocks: response.blocks
      })
    }
    worker.onerror = () => {
      const error = new Error('Markdown parse worker failed')
      const entries = [...pending.values()]
      pending.clear()
      terminateWorkParseWorker()
      for (const entry of entries) {
        entry.reject(error)
      }
    }
  }
  return worker
}

export function parseWorkDocumentAsync(markdown: string): Promise<ParsedWorkDocument> {
  if (markdown.length < WORK_PARSE_WORKER_THRESHOLD) {
    return Promise.resolve(parseWorkDocument(markdown))
  }
  const target = getWorker()
  if (!target) return Promise.resolve(parseWorkDocument(markdown))
  return new Promise<ParsedWorkDocument>((resolve, reject) => {
    requestId += 1
    pending.set(requestId, { resolve, reject })
    const request: ParseWorkerRequest = { id: requestId, markdown }
    target.postMessage(request)
  })
}

/**
 * Parse `markdown` on the best available path — synchronously below the
 * worker threshold, off-thread above it — and invoke `onParsed` with the
 * result. Returns a cancel function: once cancelled, `onParsed` is never
 * called again, so superseded snapshots are dropped by the caller.
 */
export function scheduleWorkParse(
  markdown: string,
  onParsed: (parsed: ParsedWorkDocument) => void
): () => void {
  if (markdown.length < WORK_PARSE_WORKER_THRESHOLD || typeof Worker === 'undefined') {
    onParsed(parseWorkDocument(markdown))
    return () => undefined
  }
  let cancelled = false
  void parseWorkDocumentAsync(markdown)
    .then((parsed) => {
      if (!cancelled) onParsed(parsed)
    })
    .catch(() => {
      if (!cancelled) onParsed(parseWorkDocument(markdown))
    })
  return () => {
    cancelled = true
  }
}
