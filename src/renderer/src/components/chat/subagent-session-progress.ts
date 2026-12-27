import type { ChatBlock, NormalizedThread } from '../../agent/types'
import { stripThinkTags } from './explore-peek-summary'

export function delegatedSession(
  thread: NormalizedThread | undefined,
  variant: 'subagent' | 'explore' | 'external',
  graphChild: boolean
): NormalizedThread | undefined {
  if (variant !== 'subagent' || graphChild || thread?.relation !== 'side' ||
      !thread.parentThreadId || thread.executionUnit || thread.planBuildRunId ||
      thread.agentId === 'explore' || thread.agentId === 'fast_context') return undefined
  return thread
}

// The full timeline remains authoritative, including approvals and interactive tools.
// Show a compact roll-up, never a second copy of the transcript.
export function sessionProgress(blocks: ChatBlock[], thread: NormalizedThread, busy: boolean) {
  let tools = 0
  let failed = 0
  let pending = false
  let latest = ''
  let conclusion = false
  for (const block of blocks) {
    if (block.kind === 'approval') {
      if (block.status === 'pending' || block.status === 'submitting') pending = true
    } else if (block.kind === 'tool') {
      tools++
      if (block.status === 'error') failed++
      latest = stripThinkTags(block.summary ?? '')
      conclusion = false
    } else if (block.kind === 'assistant') {
      const text = stripThinkTags(block.text)
      if (!text) continue
      latest = text
      conclusion = !busy && thread.latestTurnStatus === 'completed' &&
        (!thread.latestTurnId || thread.latestTurnId === block.turnId)
    } else if (block.kind === 'user') {
      latest = ''
      conclusion = false
    }
  }
  return { tools, failed, pending, latest: latest.slice(0, 160), conclusion: conclusion && !pending }
}
