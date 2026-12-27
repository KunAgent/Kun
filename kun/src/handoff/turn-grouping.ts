import type { TurnItem } from '../contracts/items.js'

/** Only model-independent, displayable evidence. Never forward raw tool bodies,
 * provider metadata, approval details, or the private interruption checkpoint. */
export type ConversationTurn = {
  turnId: string
  turnNumber: number
  users: string[]
  assistantText?: string
  interrupted?: boolean
  answer?: boolean
  results: string[]
}

function resultFact(item: Extract<TurnItem, { kind: 'tool_result' }>): string {
  const output = item.output && typeof item.output === 'object' ? item.output as Record<string, unknown> : {}
  const code = output.exitCode ?? output.exit_code
  const exit = typeof code === 'number' && Number.isFinite(code) ? code : undefined
  const failed = item.isError || item.status === 'failed' || output.ok === false || Boolean(output.error) ||
    (exit !== undefined && exit !== 0)
  const name = item.toolName.slice(0, 80).replace(/[^\w.:-]/g, '_')
  return `${name} ${failed ? '失败' : '完成'}${exit === undefined ? '' : ` 退出码 ${exit}`}`
}

/** Global turn numbers match read_thread_history, even after a cut or parked delta.
 * Filter at item granularity: a context boundary can split a single turn. */
export function groupConversationTurns(
  items: readonly TurnItem[], currentTurnId: string, effective: readonly TurnItem[] = items
): ConversationTurn[] {
  const numbers = new Map<string, number>()
  for (const item of items) {
    if (!numbers.has(item.turnId)) numbers.set(item.turnId, numbers.size + 1)
  }
  const grouped = new Map<string, ConversationTurn>()
  const calls = new Map<string, Extract<TurnItem, { kind: 'tool_call' }>>()
  for (const item of effective) {
    if (item.turnId === currentTurnId) continue
    let turn = grouped.get(item.turnId)
    if (!turn) {
      turn = { turnId: item.turnId, turnNumber: numbers.get(item.turnId)!, users: [], results: [] }
      grouped.set(item.turnId, turn)
    }
    switch (item.kind) {
      case 'user_message': {
        const text = (item.displayText ?? item.text).trim()
        if (text && !item.messageSource && !item.watchAction && item.role === 'user') turn.users.push(text)
        break
      }
      case 'assistant_text':
        if (item.text.trim()) turn.assistantText = item.text.trim()
        if (item.status !== 'completed') turn.interrupted = true
        break
      case 'interruption_note':
        turn.interrupted = true
        break
      case 'user_input':
        if (item.status === 'submitted' && item.answeredBy !== 'kun_watch') turn.answer = true
        break
      case 'tool_call':
        if (item.status === 'aborted' || item.status === 'running') turn.interrupted = true
        calls.set(item.callId, item)
        break
      case 'tool_result': {
        const call = calls.get(item.callId)
        if (!call || call.turnId !== item.turnId || call.toolName !== item.toolName ||
            !['completed', 'failed'].includes(call.status) || !['completed', 'failed'].includes(item.status)) break
        calls.delete(item.callId)
        if (item.toolName === 'new_context' || item.toolName === 'compact_context') break
        if (item.toolName === 'user_input' && !item.isError && item.status === 'completed' &&
            (item.output as { status?: unknown } | null)?.status === 'submitted') turn.answer = true
        turn.results.push(resultFact(item))
        if (turn.results.length > 3) turn.results.shift()
        break
      }
    }
  }
  return [...grouped.values()]
}
