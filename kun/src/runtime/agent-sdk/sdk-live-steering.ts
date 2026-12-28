import { randomUUID } from 'node:crypto'
import type { SteeringEntry } from '../../contracts/turns.js'
import type { DelegatedSteering } from '../../services/delegated-steering.js'
import { sdkUserInput, type SdkTurnContext } from './agent-sdk-runtime-contracts.js'
import type { SdkMessage } from './sdk-protocol.js'
import { awaitAbortable } from './agent-sdk-runtime-stream.js'

type Input = { text: string; images?: SdkTurnContext['images'] }

/** One admission window per Kun turn. One input stream per SDK query: the SDK
 * ends stdin when its iterable ends, so never start a second streamInput(). */
export class SdkLiveSteering {
  private readonly pending = new Map<string, SteeringEntry>()
  private pumping: Promise<void> = Promise.resolve()
  private stopInput?: () => void
  private sealed = false
  get isSealed(): boolean { return this.sealed }

  constructor(
    private readonly steering: DelegatedSteering,
    private readonly abort: AbortController,
    private readonly flush: () => Promise<void>,
    private readonly resolveImages: (ids: string[]) => Promise<SdkTurnContext['images']>
  ) {}

  private async take(): Promise<void> {
    await this.flush()
    for (const entry of await this.steering.take()) this.pending.set(randomUUID(), entry)
  }

  private async materialize(entries: SteeringEntry[]): Promise<Input> {
    const ids = entries.flatMap(entry => entry.attachmentIds ?? [])
    const images = ids.length ? await awaitAbortable(() => this.resolveImages(ids), this.abort.signal) : undefined
    if (ids.length && images?.length !== ids.length) throw new Error('Claude steering image unavailable')
    return { text: entries.map(entry => entry.text).join('\n\n'), images }
  }

  /** A pull is not an acknowledgement: the CLI may already have emitted
   * result. Only replay of our own top-level UUID retires live guidance. */
  observe(message: SdkMessage): void {
    if (message.type === 'user' && message.isReplay === true && !message.parent_tool_use_id &&
        typeof message.uuid === 'string') this.pending.delete(message.uuid)
    if (message.type === 'result') this.stop()
  }

  prompt(initial: Input): AsyncIterable<unknown> {
    const { signal } = this.abort
    let closed = false
    let wake: (() => void) | undefined
    let dirty = true
    let unsubscribe: (() => void) | undefined
    const stop = () => {
      if (closed) return
      closed = true
      unsubscribe?.()
      signal.removeEventListener('abort', stop)
      wake?.()
    }
    this.stopInput = stop
    signal.addEventListener('abort', stop, { once: true })
    const owner = this
    return (async function* () {
      try {
        if (closed || signal.aborted) return
        yield sdkUserInput(initial.text, initial.images)
        if (closed || signal.aborted || owner.sealed) return
        // Subscribe only after the SDK consumed the primary prompt. The first
        // unconditional drain also covers startup and synchronous notifications.
        unsubscribe = owner.steering.subscribe(() => { dirty = true; wake?.() })
        const sent = new Set<string>()
        while (!closed) {
          if (!dirty) await new Promise<void>(resolve => { wake = resolve })
          wake = undefined
          if (closed) return
          dirty = false
          owner.pumping = owner.pumping.then(() => owner.take())
          await owner.pumping
          for (const [uuid, entry] of owner.pending) {
            if (closed) return
            if (sent.has(uuid)) continue
            const input = await owner.materialize([entry])
            if (closed) return
            sent.add(uuid)
            yield { ...sdkUserInput(input.text, input.images), uuid, priority: 'next' }
          }
        }
      } catch (error) {
        if (!closed) {
          owner.abort.abort(error)
        }
      } finally { stop() }
    })()
  }

  stop(): void {
    this.stopInput?.()
    this.stopInput = undefined
  }

  /** After a successful result, promote undelivered entries to the next
   * query's primary prompt. Do not count this against graph/SVG retries. */
  async followUp(): Promise<Input | undefined> {
    this.stop()
    await this.pumping
    this.abort.signal.throwIfAborted()
    while (!this.sealed && !this.pending.size) {
      if (this.steering.sealIfEmpty()) this.sealed = true
      else await this.take()
      this.abort.signal.throwIfAborted()
    }
    if (!this.pending.size) return undefined
    const input = await this.materialize([...this.pending.values()])
    this.pending.clear()
    return input
  }

  /** Cancellation, error or exhausted budget: persist admissions, never send. */
  async finish(): Promise<void> {
    this.stop()
    await this.pumping.catch(() => undefined)
    while (!this.sealed) {
      if (this.steering.sealIfEmpty()) this.sealed = true
      else await this.steering.take()
    }
    this.pending.clear()
  }
}
