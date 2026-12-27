/**
 * Applies AcpEventMapper drafts to the durable timeline:
 * deltas go through `applyAssistantDelta` with a cumulative running item (the
 * mapper's draft item carries only the chunk), `item_created` persists the
 * item (which emits its own event), started/finished milestones persist the
 * item AND record the milestone event, `item_updated` goes through
 * `updateItem` (which emits its own event), and everything else is a plain
 * recorded event.
 */
import type { TurnItem } from '../../contracts/items.js'
import type { AcpOutputLocator } from '../../contracts/acp-tool-output.js'
import type { RuntimeEventDraft } from '../../services/runtime-event-recorder.js'
import type { TurnService } from '../../services/turn-service.js'
import type { RuntimeEventRecorder } from '../../services/runtime-event-recorder.js'
import {
  makeAssistantReasoningItem,
  makeAssistantTextItem
} from '../../domain/item.js'
import { isExternalSubagentThreadId } from '../../contracts/external-subagent.js'
import type { ExternalSubagentRouting } from '../external-subagent-routing.js'
import { DelegatedItemTimes } from '../delegated-item-times.js'

export type AcpDraftEmitterDeps = {
  turns: Pick<
    TurnService,
    'applyItem' | 'applyAssistantDelta' | 'updateItem'
  >
  events: Pick<RuntimeEventRecorder, 'record'>
  /** Mirrors external subagents into their side threads (external-subagent-store). */
  subagents?: ExternalSubagentRouting
}

export const ACP_DELTA_COALESCE_MAX_BYTES = 4 * 1024
export const ACP_DELTA_COALESCE_MAX_DELAY_MS = 40

export type AcpDraftEmitterOptions = {
  /**
   * Kun-gateway turns are metered call by call by the loopback gateway
   * (`source: 'harness-gateway'`); the agent's own report of the same calls
   * would count them twice.
   */
  gatewayMetered?: boolean
  usageRoute?: { providerId?: string; accountId?: string }
  /** Coalesce fine-grained text/reasoning chunks into bounded persistence events. */
  coalesceDeltas?: boolean | { maxBytes?: number; maxDelayMs?: number }
}

type PendingDelegatedDelta = {
  kind: 'assistant_text_delta' | 'assistant_reasoning_delta'
  itemKind: 'assistant_text' | 'assistant_reasoning'
  itemId: string
  createdAt: string
  deltaOffset: number
  parts: string[]
  bytes: number
  cumulativeText: string
}

export class AcpDraftEmitter {
  // Keyed by item id so transports that stream several items per turn (Codex
  // interleaves agentMessage/reasoning itemIds) never corrupt each other's
  // offsets. ACP also segments on text/thought/tool boundaries.
  private readonly textAccums = new Map<string, string>()
  private readonly reasoningAccums = new Map<string, string>()
  private readonly materializedItems = new Set<string>()
  private readonly itemTimes = new DelegatedItemTimes()
  private readonly coalesceEnabled: boolean
  private readonly coalesceMaxBytes: number
  private readonly coalesceMaxDelayMs: number
  private pendingDelta: PendingDelegatedDelta | undefined
  private deltaTimer: ReturnType<typeof setTimeout> | undefined
  private deltaWriteTail: Promise<void> = Promise.resolve()
  private deltaWriteError: unknown
  private hasDeltaWriteError = false
  /** Bound by Kun after session/new or session/load, never taken from tool parameters. */
  outputLocator?: AcpOutputLocator

  constructor(
    private readonly deps: AcpDraftEmitterDeps,
    private readonly threadId: string,
    private readonly turnId: string,
    private readonly options: AcpDraftEmitterOptions = {}
  ) {
    const cfg = options.coalesceDeltas
    this.coalesceEnabled = Boolean(cfg)
    this.coalesceMaxBytes = Math.max(
      1,
      Math.floor((typeof cfg === 'object' ? cfg.maxBytes : undefined) ?? ACP_DELTA_COALESCE_MAX_BYTES)
    )
    this.coalesceMaxDelayMs = Math.max(
      1,
      Math.floor((typeof cfg === 'object' ? cfg.maxDelayMs : undefined) ?? ACP_DELTA_COALESCE_MAX_DELAY_MS)
    )
  }

  async emitAll(drafts: readonly RuntimeEventDraft[]): Promise<void> {
    for (const draft of drafts) await this.emit(draft)
  }

  async flush(): Promise<void> {
    this.cancelDeltaTimer()
    this.enqueuePendingDelta()
    await this.deltaWriteTail
    this.throwDeltaWriteError()
  }

  dispose(): void {
    this.cancelDeltaTimer()
    this.pendingDelta = undefined
  }

  async emit(input: RuntimeEventDraft): Promise<void> {
    this.throwDeltaWriteError()
    if (input.kind === 'usage') {
      if (this.options.gatewayMetered) return
      input = { ...this.options.usageRoute, ...input }
    }
    if (this.deps.subagents && isExternalSubagentThreadId(input.threadId)) {
      await this.flush()
      // A subagent's own step: persisted on its side thread, never this turn.
      if ('item' in input && input.item) await this.deps.subagents.store.apply(input)
      else await this.deps.subagents.store.record(input)
      return
    }
    const drafted = 'item' in input ? (input.item as TurnItem | undefined) : undefined
    const located = drafted?.kind === 'tool_result' && this.outputLocator
      ? { ...drafted, meta: { ...drafted.meta, acpOutputLocator: this.outputLocator } } : drafted
    const item = located ? this.itemTimes.stamp(located) : undefined
    const draft = item ? { ...input, item } as RuntimeEventDraft : input
    switch (draft.kind) {
      case 'assistant_text_delta':
      case 'assistant_reasoning_delta': {
        if (!item || !('text' in item) || typeof item.text !== 'string') {
          await this.flush()
          await this.deps.events.record(draft)
          return
        }
        const textKind = draft.kind === 'assistant_text_delta'
        const accums = textKind ? this.textAccums : this.reasoningAccums
        const acc = accums.get(item.id) ?? ''
        if (draft.deltaOffset !== acc.length) {
          // Offsets are cumulative; a mismatch means a chunk was dropped or
          // replayed — surface it instead of corrupting the stored text.
          throw new Error(
            `Delegated assistant delta offset mismatch for ${item.id}: ` +
              `expected ${acc.length}, got ${String(draft.deltaOffset)}`
          )
        }
        const next = acc + item.text
        accums.set(item.id, next)
        const itemKind = item.kind === 'assistant_reasoning' || !textKind
          ? 'assistant_reasoning' as const
          : 'assistant_text' as const
        if (!this.coalesceEnabled) {
          await this.persistDelta({
            kind: draft.kind,
            itemKind,
            itemId: item.id,
            createdAt: item.createdAt,
            deltaOffset: draft.deltaOffset,
            parts: [item.text],
            bytes: Buffer.byteLength(item.text, 'utf8'),
            cumulativeText: next
          })
          return
        }
        if (
          this.pendingDelta &&
          (this.pendingDelta.kind !== draft.kind || this.pendingDelta.itemId !== item.id)
        ) {
          await this.flush()
        }
        const chunkBytes = Buffer.byteLength(item.text, 'utf8')
        if (
          this.pendingDelta &&
          this.pendingDelta.bytes > 0 &&
          this.pendingDelta.bytes + chunkBytes > this.coalesceMaxBytes
        ) {
          await this.flush()
        }
        if (!this.pendingDelta) {
          this.pendingDelta = {
            kind: draft.kind,
            itemKind,
            itemId: item.id,
            createdAt: item.createdAt,
            deltaOffset: draft.deltaOffset,
            parts: [item.text],
            bytes: chunkBytes,
            cumulativeText: next
          }
          if (chunkBytes >= this.coalesceMaxBytes) await this.flush()
          else this.armDeltaTimer(draft.deltaOffset === 0)
        } else {
          this.pendingDelta.parts.push(item.text)
          this.pendingDelta.bytes += chunkBytes
          this.pendingDelta.cumulativeText = next
          if (this.pendingDelta.bytes >= this.coalesceMaxBytes) await this.flush()
        }
        return
      }
      case 'item_created':
        await this.flush()
        if (item) {
          await this.deps.turns.applyItem(this.threadId, item)
          this.materializedItems.add(item.id)
          await this.deps.subagents?.store.syncParentItem(item)
          return
        }
        await this.deps.events.record(draft)
        return
      case 'tool_call_started':
      case 'tool_call_finished':
        await this.flush()
        if (item) {
          await this.deps.turns.applyItem(this.threadId, item)
          this.materializedItems.add(item.id)
          await this.deps.subagents?.store.syncParentItem(item)
        }
        await this.deps.events.record(draft)
        return
      case 'item_updated':
        await this.flush()
        if (item) {
          const updated = await this.deps.turns.updateItem(this.threadId, item.id, item)
          if (!updated) {
            // Placeholder not yet persisted (out-of-order arrival raced the
            // create): append it so the timeline never loses the call.
            await this.deps.turns.applyItem(this.threadId, item)
          }
          await this.deps.subagents?.store.syncParentItem(item)
          return
        }
        await this.deps.events.record(draft)
        return
      default:
        await this.flush()
        await this.deps.events.record(draft)
    }
  }

  // First burst per delegated item: collapse same-tick notifications, but
  // don't make the user wait a full batch interval for text or reasoning.
  private armDeltaTimer(first: boolean): void {
    if (this.deltaTimer) return
    this.deltaTimer = setTimeout(() => {
      this.deltaTimer = undefined
      this.enqueuePendingDelta()
    }, first ? 0 : this.coalesceMaxDelayMs)
    this.deltaTimer.unref?.()
  }

  private cancelDeltaTimer(): void {
    if (!this.deltaTimer) return
    clearTimeout(this.deltaTimer)
    this.deltaTimer = undefined
  }

  private enqueuePendingDelta(): void {
    const pending = this.pendingDelta
    if (!pending) return
    this.pendingDelta = undefined
    this.deltaWriteTail = this.deltaWriteTail.then(async () => {
      if (this.hasDeltaWriteError) return
      try {
        await this.persistDelta(pending)
      } catch (error) {
        this.hasDeltaWriteError = true
        this.deltaWriteError = error
      }
    })
  }

  private async persistDelta(pending: PendingDelegatedDelta): Promise<void> {
    const chunk = pending.parts.length === 1 ? pending.parts[0]! : pending.parts.join('')
    const running =
      pending.itemKind === 'assistant_reasoning'
        ? makeAssistantReasoningItem({
            id: pending.itemId,
            threadId: this.threadId,
            turnId: this.turnId,
            text: pending.cumulativeText,
            status: 'running'
          })
        : makeAssistantTextItem({
            id: pending.itemId,
            threadId: this.threadId,
            turnId: this.turnId,
            text: pending.cumulativeText,
            status: 'running'
          })
    await this.deps.turns.applyAssistantDelta(
      this.threadId,
      { ...running, createdAt: pending.createdAt },
      chunk,
      pending.deltaOffset
    )
  }

  private throwDeltaWriteError(): void {
    if (this.hasDeltaWriteError) throw this.deltaWriteError
  }
}
