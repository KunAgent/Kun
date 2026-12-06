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

export function terminateWorkParseWorker(): void {
  cancelIdleTerminate()
  if (!worker) return
  worker.terminate()
  worker = null
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  cancelIdleTerminate()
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
      if (pending.size === 0) scheduleIdleTerminate()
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
      for (const entry of pending.values()) {
        entry.reject(new Error('Markdown parse worker failed'))
      }
      pending.clear()
      terminateWorkParseWorker()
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
