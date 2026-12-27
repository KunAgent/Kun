import type { TurnItem } from '../contracts/items.js'

import { findSessionEvent, type SessionEventSource } from '../adapters/session-event-query.js'
import { isPostToolFailureProgressText } from '../loop/continuation-instructions.js'
import { RecoverableFastContextFailure, type FastContextEvidencePack } from './fast-context-evidence.js'

/** Keep scanning past a recoverable synthesis error: a later provider or
 * runtime failure must still win, even if the child already has citations. */
export async function findChildFailure(
  store: SessionEventSource, threadId: string, turnId: string, allowPartial: boolean, includePriorTurns = false
) {
  let partialReason: FastContextEvidencePack['partialReason']
  let truncatedCalls = 0
  const fatal = await findSessionEvent(store, threadId, event => {
    // Overflow is discarded before a tool_call item exists. Count it once
    // from the response telemetry, never as an execution or source error.
    if (event.kind === 'pipeline_stage' && (includePriorTurns || event.turnId === turnId) && event.stage === 'response_received') {
      const count = event.details?.truncatedToolCallCount
      if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) truncatedCalls += count
    }
    if ((event.kind !== 'error' && event.kind !== 'turn_failed') || event.turnId !== turnId ||
      event.severity === 'warning' || event.severity === 'info' || !event.message?.trim()) return false
    if (!allowPartial || event.modelRequestFailure) return true
    const reason = RecoverableFastContextFailure.safeParse(event.code)
    if (!reason.success) return true
    partialReason ??= reason.data
    return false
  })
  return { fatal, partialReason, truncatedCalls }
}

/** Retrieval has a stricter terminal boundary than ordinary delegation:
 * never promote an earlier progress message or a tool payload into an answer. */
export function fastContextFinalAnswer(items: readonly TurnItem[], turnId: string): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.turnId !== turnId) continue
    if (item.kind === 'tool_call' || item.kind === 'tool_result') break
    if (item.kind !== 'assistant_text') continue
    const text = item.text.trim()
    if (item.status !== 'completed' || !text) break
    // Some providers serialize a proposed source call as assistant text when
    // tools are disabled. It is neither a conclusion nor an executed request.
    if (/<(?:[｜|]{1,2}DSML[｜|]{1,2}\s*(?:invoke|function_calls|tool_calls?)|tool_calls?)\b/i.test(text) &&
      /\btask_indexes\b|\bname=["'](?:grep|read|glob)["']/i.test(text)) break
    const sentences = text.split(/[。！？\n]|[.!?]\s+/).filter(sentence => sentence.trim())
    if (!sentences.length || sentences.every(isPostToolFailureProgressText)) break
    return text
  }
  return undefined
}

export function childToolEvidence(items: readonly TurnItem[], turnId: string): string[] {
  const results = new Map(items
    .filter((item): item is Extract<TurnItem, { kind: 'tool_result' }> =>
      item.turnId === turnId && item.kind === 'tool_result')
    .map((item) => [item.callId, item]))
  return items
    .filter((item): item is Extract<TurnItem, { kind: 'tool_call' }> =>
      item.turnId === turnId && item.kind === 'tool_call')
    .filter((item) => {
      const result = results.get(item.callId)
      return Boolean(result && !result.isError && result.status === 'completed')
    })
    .slice(0, 32)
    .map((item) => {
      const result = results.get(item.callId)!
      const target = toolEvidenceTarget(item.arguments)
      const digest = evidenceDigest(result.output)
      return `${item.toolName}${target ? ` ${target}` : ''}: completed${digest ? ` — ${digest}` : ''}`
    })
}

function evidenceDigest(output: unknown): string {
  const serialized = typeof output === 'string' ? output : safeJson(output)
  return serialized.replace(/\s+/g, ' ').trim().slice(0, 500)
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function toolEvidenceTarget(args: Record<string, unknown>): string {
  for (const key of ['path', 'filePath', 'file_path', 'query', 'command']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 300)
  }
  return ''
}

/** Evidence already gathered before a provider switch is still valid. */
export function childContinuationEvidence(items: readonly TurnItem[]): string[] {
  return [...new Set(items.map((item) => item.turnId))]
    .flatMap((turnId) => childToolEvidence(items, turnId))
    .slice(-32)
}
