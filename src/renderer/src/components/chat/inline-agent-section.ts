import type { ChatBlock } from '../../agent/types'
import type { ProcessSection } from './message-timeline-process-grouping'
import { isExploreSubagentBlock } from './subagent-blocks'

/** Retain the original groups across the work fold; retrieval and worker cards have their own presenters. */
export function inlineAgentSection(section: ProcessSection): boolean {
  return section.kind === 'subagent' && inlineAgentBlocks(section.blocks)
}

export function inlineAgentBlocks(blocks: readonly ChatBlock[]): boolean {
  return blocks.length > 0 && blocks.every(block =>
    block.kind === 'tool' && block.meta?.toolName === 'delegate_task' && !block.meta.bridgedHarnessId &&
    !block.meta.externalSubagent && !isExploreSubagentBlock(block))
}
