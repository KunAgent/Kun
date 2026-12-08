/**
 * Codex App Server notification → Kun timeline draft mapping.
 *
 * Codex streams deltas per itemId and sends full ThreadItem snapshots on
 * item/completed; the mapper tracks cumulative delta offsets per item so the
 * shared emitter's idempotency check holds, and converts Codex tool-ish items
 * (commandExecution, fileChange, mcpToolCall, webSearch, collab/subAgent
 * calls) into Kun tool_call/tool_result items.
 */
import type { TurnItem } from '../../contracts/items.js'
import { delegatedPlanTodoList } from '../delegated-plan-todos.js'
import type { RuntimeEventDraft } from '../../services/runtime-event-recorder.js'
import {
  makeAssistantReasoningItem,
  makeAssistantTextItem,
  makeToolCallItem,
  makeToolResultItem
} from '../../domain/item.js'
import { CODEX_NOTIFICATIONS, type CodexThreadItem } from './codex-protocol.js'
import { codexContextOccupancy } from './codex-context-occupancy.js'
import { CodexSubagentTracker } from './codex-subagent-tracker.js'

export type CodexMapperContext = {
  threadId: string
  turnId: string
  /** Codex-side thread id, for filtering interleaved threads on one process. */
  codexThreadId: string
  model?: string
  nowIso?: () => string
  /** Child mappers set false: a spawned agent's own items never spawn trackers. */
  subagents?: false
}

type ItemRecord = Record<string, unknown>

const TOOL_ITEM_KINDS = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'webSearch',
  'dynamicToolCall',
  'collabAgentToolCall',
  'subAgentActivity',
  'imageGeneration'
])

export class CodexEventMapper {
  private readonly textOffsets = new Map<string, number>()
  private readonly reasoningOffsets = new Map<string, number>()
  private latestTurnDiff = ''
  /** Thread total at the last counted report; a repeat carries no new usage. */
  private lastCountedTotalTokens?: number
  private readonly toolItemIds = new Map<string, string>()
  private readonly subagents?: CodexSubagentTracker

  constructor(private readonly ctx: CodexMapperContext) {
    if (ctx.subagents !== false) {
      this.subagents = new CodexSubagentTracker({
        threadId: ctx.threadId,
        turnId: ctx.turnId,
        kunItemId: (id) => this.kunItemId(id),
        createChildMapper: (threadId, turnId, codexThreadId, model) =>
          new CodexEventMapper({ threadId, turnId, codexThreadId, subagents: false, ...(model ? { model } : {}) })
      })
    }
  }

  /** codex itemId → Kun timeline item id (stable, namespaced). */
  kunItemId(codexItemId: string): string {
    return `cx_${codexItemId}`
  }

  get turnDiff(): string {
    return this.latestTurnDiff
  }

  /** Returns drafts for one decoded server notification; [] when filtered. */
  mapNotification(method: string, params: unknown): RuntimeEventDraft[] {
    const p = params as Record<string, unknown> | undefined
    if (!p) return []
    // Everything interesting is turn/thread-scoped; drop other threads on a
    // shared process.
    if (
      typeof p.threadId === 'string' &&
      p.threadId !== this.ctx.codexThreadId
    ) {
      // A spawned subagent's thread goes to its side thread; others are dropped.
      return this.subagents?.routeForeign(method, p) ?? []
    }
    switch (method) {
      case CODEX_NOTIFICATIONS.agentMessageDelta:
        return this.delta('assistant_text_delta', p, 'text')
      case CODEX_NOTIFICATIONS.reasoningTextDelta:
      case CODEX_NOTIFICATIONS.reasoningSummaryTextDelta:
      case CODEX_NOTIFICATIONS.planDelta:
        return this.delta('assistant_reasoning_delta', p, 'reasoning')
      case CODEX_NOTIFICATIONS.itemStarted:
        return this.itemStarted(p.item as CodexThreadItem)
      case CODEX_NOTIFICATIONS.itemCompleted:
        return this.itemCompleted(p.item as CodexThreadItem)
      case CODEX_NOTIFICATIONS.turnPlanUpdated:
        return [this.planUpdated(p)]
      case CODEX_NOTIFICATIONS.threadTokenUsageUpdated:
        return this.tokenUsage(p)
      case CODEX_NOTIFICATIONS.threadCompacted:
        return [{
          kind: 'compaction_completed',
          threadId: this.ctx.threadId,
          turnId: this.ctx.turnId,
          auto: true,
          ...(typeof p.summary === 'string' && p.summary.trim() ? { summary: p.summary.trim() } : {})
        }]
      case CODEX_NOTIFICATIONS.turnDiffUpdated:
        if (typeof p.diff === 'string') this.latestTurnDiff = p.diff
        return []
      default:
        return []
    }
  }

  // -- deltas ------------------------------------------------------------------

  private delta(
    kind: 'assistant_text_delta' | 'assistant_reasoning_delta',
    params: Record<string, unknown>,
    lane: 'text' | 'reasoning'
  ): RuntimeEventDraft[] {
    const itemId = typeof params.itemId === 'string' ? params.itemId : ''
    const text = typeof params.delta === 'string' ? params.delta : ''
    if (!itemId || !text) return []
    const offsets = lane === 'text' ? this.textOffsets : this.reasoningOffsets
    const deltaOffset = offsets.get(itemId) ?? 0
    offsets.set(itemId, deltaOffset + text.length)
    const id = this.kunItemId(itemId)
    const item =
      lane === 'text'
        ? makeAssistantTextItem({
            id,
            threadId: this.ctx.threadId,
            turnId: this.ctx.turnId,
            text,
            status: 'running'
          })
        : makeAssistantReasoningItem({
            id,
            threadId: this.ctx.threadId,
            turnId: this.ctx.turnId,
            text,
            status: 'running'
          })
    return [
      {
        kind,
        threadId: this.ctx.threadId,
        turnId: this.ctx.turnId,
        item,
        deltaOffset
      }
    ]
  }

  // -- item lifecycle -------------------------------------------------------------

  private itemStarted(item: CodexThreadItem): RuntimeEventDraft[] {
    const subagent = item?.id ? this.subagents?.handleItem('started', item) : undefined
    if (subagent) return subagent
    if (!item?.id || !TOOL_ITEM_KINDS.has(item.type)) return []
    const kunId = this.kunItemId(item.id)
    this.toolItemIds.set(item.id, kunId)
    return [
      {
        kind: 'tool_call_started',
        threadId: this.ctx.threadId,
        turnId: this.ctx.turnId,
        item: this.toToolCallItem(item, kunId, 'running')
      }
    ]
  }

  private itemCompleted(item: CodexThreadItem): RuntimeEventDraft[] {
    if (!item?.id) return []
    const subagent = this.subagents?.handleItem('completed', item)
    if (subagent) return subagent
    const record = item as ItemRecord
    if (TOOL_ITEM_KINDS.has(item.type)) {
      const kunId = this.toolItemIds.get(item.id) ?? this.kunItemId(item.id)
      const status = record.status === 'failed' ? 'failed' : 'completed'
      return [
        {
          kind: 'tool_call_finished',
          threadId: this.ctx.threadId,
          turnId: this.ctx.turnId,
          item: this.toToolResultItem(item, kunId, status)
        }
      ]
    }
    if (item.type === 'agentMessage' && typeof record.text === 'string') {
      const id = this.kunItemId(item.id)
      return [
        {
          kind: 'item_updated',
          threadId: this.ctx.threadId,
          turnId: this.ctx.turnId,
          item: makeAssistantTextItem({
            id,
            threadId: this.ctx.threadId,
            turnId: this.ctx.turnId,
            text: record.text,
            status: 'completed'
          })
        }
      ]
    }
    if (item.type === 'reasoning') {
      const id = this.kunItemId(item.id)
      const text =
        typeof record.content === 'string'
          ? record.content
          : typeof record.summary === 'string'
            ? record.summary
            : ''
      if (!text) return []
      return [
        {
          kind: 'item_updated',
          threadId: this.ctx.threadId,
          turnId: this.ctx.turnId,
          item: makeAssistantReasoningItem({
            id,
            threadId: this.ctx.threadId,
            turnId: this.ctx.turnId,
            text,
            status: 'completed'
          })
        }
      ]
    }
    return []
  }

  private toToolCallItem(
    item: CodexThreadItem,
    kunId: string,
    status: 'pending' | 'running' | 'completed' | 'failed'
  ): TurnItem {
    const { toolName, toolKind, args } = this.toolDescriptor(item)
    return makeToolCallItem({
      id: kunId,
      turnId: this.ctx.turnId,
      threadId: this.ctx.threadId,
      callId: item.id,
      toolName,
      toolKind,
      arguments: args,
      status
    })
  }

  private toToolResultItem(
    item: CodexThreadItem,
    kunId: string,
    status: 'completed' | 'failed'
  ): TurnItem {
    const { toolName, toolKind } = this.toolDescriptor(item)
    return makeToolResultItem({
      id: `${kunId}_result`,
      turnId: this.ctx.turnId,
      threadId: this.ctx.threadId,
      callId: item.id,
      toolName,
      toolKind,
      output: this.toolOutput(item),
      isError: status === 'failed',
      status
    })
  }

  private toolDescriptor(item: CodexThreadItem): {
    toolName: string
    toolKind: 'tool_call' | 'command_execution' | 'file_change'
    args: Record<string, unknown>
  } {
    const record = item as ItemRecord
    switch (item.type) {
      case 'commandExecution':
        return {
          toolName: 'shell',
          toolKind: 'command_execution',
          args: {
            command: record.command,
            cwd: record.cwd,
            processId: record.processId
          }
        }
      case 'fileChange':
        return {
          toolName: 'file_change',
          toolKind: 'file_change',
          args: { changes: record.changes }
        }
      case 'mcpToolCall':
        return {
          toolName:
            typeof record.server === 'string' && typeof record.tool === 'string'
              ? `mcp:${record.server}/${record.tool}`
              : 'mcp_tool',
          toolKind: 'tool_call',
          args: { arguments: record.arguments, server: record.server }
        }
      case 'webSearch':
        return {
          toolName: 'web_search',
          toolKind: 'tool_call',
          args: { query: record.query }
        }
      default:
        return {
          toolName:
            typeof record.tool === 'string' ? record.tool : item.type,
          toolKind: 'tool_call',
          args: { prompt: record.prompt, tool: record.tool }
        }
    }
  }

  private toolOutput(item: CodexThreadItem): unknown {
    const record = item as ItemRecord
    switch (item.type) {
      case 'commandExecution':
        return {
          output: record.aggregatedOutput,
          exitCode: record.exitCode,
          durationMs: record.durationMs
        }
      case 'fileChange':
        return {
          changes: record.changes,
          ...(this.latestTurnDiff ? { unifiedDiff: this.latestTurnDiff } : {})
        }
      case 'mcpToolCall':
        return record.result ?? record.error
      case 'webSearch':
        return { results: record.results }
      default:
        return record.result ?? record
    }
  }

  // -- plan / usage ------------------------------------------------------------------

  private planUpdated(params: Record<string, unknown>): RuntimeEventDraft {
    const entries = Array.isArray(params.plan) ? params.plan : []
    const todos = delegatedPlanTodoList({
      threadId: this.ctx.threadId,
      idPrefix: 'codex_plan',
      entries: entries.map((entry) => {
        const e = entry as { step?: unknown; status?: unknown }
        return {
          content: typeof e.step === 'string' ? e.step : '',
          status:
            e.status === 'inProgress'
              ? 'in_progress'
              : e.status === 'completed'
                ? 'completed'
                : 'pending'
        }
      }),
      now: this.ctx.nowIso?.() ?? new Date().toISOString()
    })
    return {
      kind: 'todos_updated',
      threadId: this.ctx.threadId,
      turnId: this.ctx.turnId,
      todos
    }
  }

  private tokenUsage(params: Record<string, unknown>): RuntimeEventDraft[] {
    const usage = params.tokenUsage as
      | {
          last?: {
            inputTokens?: number
            outputTokens?: number
            reasoningOutputTokens?: number
            cachedInputTokens?: number
            totalTokens?: number
          }
          total?: {
            inputTokens?: number
            outputTokens?: number
            reasoningOutputTokens?: number
            cachedInputTokens?: number
            totalTokens?: number
          }
          modelContextWindow?: number | null
        }
      | undefined
    const last = usage?.last
    if (!last) return []
    const prompt = Math.max(0, Math.trunc(last.inputTokens ?? 0))
    const completion = Math.max(0, Math.trunc(last.outputTokens ?? 0))
    const total = Math.max(0, Math.trunc(last.totalTokens ?? 0))
    if (prompt + completion + total <= 0) return []
    // `last` is one model call and is summed by the harness usage ledger; a
    // re-sent notification for the same call must not be counted twice.
    const threadTotal = usage?.total?.totalTokens
    const repeated = typeof threadTotal === 'number' && threadTotal === this.lastCountedTotalTokens
    if (typeof threadTotal === 'number') this.lastCountedTotalTokens = threadTotal
    const drafts: RuntimeEventDraft[] = repeated ? [] : [
      {
        kind: 'usage',
        threadId: this.ctx.threadId,
        turnId: this.ctx.turnId,
        model: this.ctx.model,
        usage: {
          promptTokens: prompt,
          completionTokens: completion,
          totalTokens: total,
          cacheHitRate: null,
          turns: 0,
          ...(last.reasoningOutputTokens
            ? { reasoningTokens: Math.trunc(last.reasoningOutputTokens) }
            : {}),
          ...(last.cachedInputTokens
            ? {
                cachedTokens: Math.trunc(last.cachedInputTokens),
                cacheHitTokens: Math.trunc(last.cachedInputTokens)
              }
            : {})
        }
      }
    ]
    // Occupancy is the latest call, never the thread total (consumption).
    const occupancy = codexContextOccupancy(usage)
    if (occupancy) {
      drafts.push({
        kind: 'context_snapshot',
        threadId: this.ctx.threadId,
        turnId: this.ctx.turnId,
        model: this.ctx.model ?? 'codex',
        stepIndex: 0,
        contextWindowTokens: occupancy.windowTokens,
        softThresholdTokens: occupancy.autoCompactTokens,
        hardThresholdTokens: occupancy.windowTokens,
        estimatedInputTokens: occupancy.usedTokens,
        breakdown: { tools: 0, system: 0, skills: 0, messages: occupancy.usedTokens, other: 0 },
        toolCount: this.toolItemIds.size,
        activeSkillIds: [],
        contextManagement: 'sdk-managed',
        nativeHistory: 'known',
        occupancySource: 'agent'
      })
    }
    return drafts
  }
}
