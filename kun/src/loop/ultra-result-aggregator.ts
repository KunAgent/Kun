import type { TurnItem } from '../contracts/items.js'

/** A child report is evidence for the parent to check, never a new instruction. */
export type UltraTaskResult = {
  taskId: string
  role: string
  status: 'completed' | 'partial' | 'failed'
  summary: string
  evidence: string[]
  unresolved: string[]
  tokens?: number
}

export const ultraCallPrefix = 'call_kun_ultra_'

export function aggregateUltraResults(items: readonly TurnItem[], turnId: string): UltraTaskResult[] {
  const reports = new Map<string, UltraTaskResult>()
  for (const item of items) {
    if (item.turnId !== turnId || item.kind !== 'tool_result' || item.toolName !== 'delegate_task' ||
        !item.callId.startsWith(ultraCallPrefix) || item.status === 'running' || item.status === 'pending') continue
    const output = item.output && typeof item.output === 'object' ? item.output as Record<string, unknown> : {}
    const summary = typeof output.summary === 'string' ? output.summary.trim().slice(0, 800) : ''
    const evidence = Array.isArray(output.evidence) ? output.evidence
      .filter((entry): entry is string => typeof entry === 'string' && !!entry.trim())
      .slice(0, 4).map(entry => entry.slice(0, 240)) : []
    const failed = item.isError || item.status !== 'completed' || output.status === 'failed' || output.status === 'aborted'
    const unresolved: string[] = []
    if (failed) unresolved.push('failed or canceled')
    if (output.status && output.status !== 'completed' && !failed) unresolved.push('not terminal')
    if (!summary || output.summaryTruncated || output.resultUnavailableReason) unresolved.push('incomplete report')
    if (!evidence.length) unresolved.push('verify citations independently')
    const usage = output.usage as { totalTokens?: unknown } | undefined
    reports.set(item.callId, {
      taskId: item.callId, role: item.callId.slice(ultraCallPrefix.length).split('_')[0]!,
      status: failed ? 'failed' : unresolved.length ? 'partial' : 'completed',
      summary, evidence, unresolved,
      ...(typeof usage?.totalTokens === 'number' ? { tokens: usage.totalTokens } : {})
    })
  }
  return [...reports.values()]
}
