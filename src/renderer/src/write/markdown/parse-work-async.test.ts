import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkDocument, serializeWorkContext } from './document-codec'
import {
  disposeIdleWorkParseWorker,
  parseWorkDocumentAsync,
  terminateWorkParseWorker,
  WORK_PARSE_WORKER_THRESHOLD
} from './parse-work-async'
import type { ParseWorkerRequest, ParseWorkerResponse } from './parse-worker'

class MockParseWorker {
  static instances: MockParseWorker[] = []
  onmessage: ((event: MessageEvent<ParseWorkerResponse>) => void) | null = null
  onerror: (() => void) | null = null
  terminated = false
  posted: ParseWorkerRequest[] = []

  constructor() {
    MockParseWorker.instances.push(this)
  }

  postMessage(message: ParseWorkerRequest): void {
    this.posted.push(message)
  }

  terminate(): void {
    this.terminated = true
  }

  replyOk(request: ParseWorkerRequest): void {
    const parsed = parseWorkDocument('# ok')
    this.onmessage?.({
      data: {
        id: request.id,
        ok: true,
        doc: parsed.doc,
        ctx: serializeWorkContext(parsed.ctx),
        blocks: parsed.blocks
      }
    } as MessageEvent<ParseWorkerResponse>)
  }
}

const originalWorker = globalThis.Worker
const largeMarkdown = 'a'.repeat(WORK_PARSE_WORKER_THRESHOLD + 10)

afterEach(() => {
  terminateWorkParseWorker()
  MockParseWorker.instances = []
  globalThis.Worker = originalWorker
  vi.useRealTimers()
})

describe('parseWorkDocumentAsync worker disposal', () => {
  it('defers worker termination until an in-flight parse completes when disposeIdleWorkParseWorker is called', async () => {
    globalThis.Worker = MockParseWorker as unknown as typeof Worker

    const pendingParse = parseWorkDocumentAsync(largeMarkdown)
    expect(MockParseWorker.instances).toHaveLength(1)
    const worker = MockParseWorker.instances[0]!
    expect(worker.posted).toHaveLength(1)

    // Window-hide memory trim must not kill an active parse or leave it hanging.
    disposeIdleWorkParseWorker()
    expect(worker.terminated).toBe(false)

    worker.replyOk(worker.posted[0]!)
    await expect(pendingParse).resolves.toMatchObject({ blocks: expect.any(Array) })
    expect(worker.terminated).toBe(true)
  })

  it('rejects in-flight promises cleanly instead of hanging when terminateWorkParseWorker is forced', async () => {
    globalThis.Worker = MockParseWorker as unknown as typeof Worker

    const pendingParse = parseWorkDocumentAsync(largeMarkdown)
    const worker = MockParseWorker.instances[0]!

    terminateWorkParseWorker()
    expect(worker.terminated).toBe(true)
    await expect(pendingParse).rejects.toThrow(/terminated/i)
  })
})
