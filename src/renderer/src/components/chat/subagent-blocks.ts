import type { ChatBlock } from '../../agent/types'
import { isFastContextToolBlock } from './fast-context-card-copy'

/**
 * Built-in child-agent tools (or any block carrying child runtime metadata)
 * are rendered as "Kun Crew" subagent cards, not generic tool rows.
 */
export function isSubagentBlock(block: ChatBlock): boolean {
  if (block.kind !== 'tool') return false
  if (isFastContextToolBlock(block)) return true
  const meta = block.meta
  if (meta?.child && typeof meta.child === 'object') return true
  const toolName = typeof meta?.toolName === 'string' ? meta.toolName.trim() : ''
  return (
    toolName === 'delegate_task' ||
    toolName === 'generate_subagent' ||
    toolName === 'fast_context' ||
    toolName === 'explore_agent' ||
    toolName === 'ppt_agent'
  )
}

export function subagentParentTurnId(block: ChatBlock): string {
  if (block.kind !== 'tool') return ''
  const child = block.meta?.child
  if (child && typeof child === 'object') {
    const parent = (child as Record<string, unknown>).parentTurnId
    if (typeof parent === 'string' && parent.trim()) return parent.trim()
  }
  return ''
}

export function isExploreSubagentBlock(block: ChatBlock): boolean {
  return block.kind === 'tool' && isFastContextToolBlock(block)
}

/** Only adjacent non-retrieval calls in the same parent turn share a card. */
export function sameSubagentGroup(first: ChatBlock, next: ChatBlock): boolean {
  return !isExploreSubagentBlock(first) && !isExploreSubagentBlock(next) &&
    first.turnId === next.turnId && (subagentParentTurnId(first) || first.turnId) === (subagentParentTurnId(next) || next.turnId)
}
