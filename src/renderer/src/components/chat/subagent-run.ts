import type { ChatBlock } from '../../agent/types'
import { isFastContextToolBlock } from './fast-context-card-copy'
import { ultraActionKey } from './message-timeline-tool-action'
import { mergeExternalDetail, readExternalSubagentView } from './subagent-external-card'
import { parseDelegateDetail, readChildMeta, resolveStatus, type CardStatus } from './subagent-call-card-support'

/** Shared lifecycle evidence for the conversation branch and its corresponding lane. */
export function readSubagentCard(block: ChatBlock) {
  const child = readChildMeta(block)
  const external = readExternalSubagentView(block)
  const detail = mergeExternalDetail(parseDelegateDetail(block.kind === 'tool' ? block.detail : undefined), external)
  const ultra = block.kind === 'tool' && !external ? ultraActionKey(block) : undefined
  const resolved = external?.status === 'awaiting' ? 'awaiting-permission' : resolveStatus(block, child, detail)
  // Ultra reports aborted attempts separately, including non-manual interruptions.
  const aborted = child.childStatus === 'aborted' || (detail.status === 'aborted' && child.childStatus !== 'failed')
  const status: CardStatus = ultra && aborted && resolved === 'failed' ? 'stopped' : resolved
  const launcher = child.childLauncher || detail.launcher
  const isFastContext = launcher === 'fast_context' || (launcher as string | undefined) === 'explore_agent' ||
    (block.kind === 'tool' && isFastContextToolBlock(block))
  const profileId = child.childProfile || detail.profile || (isFastContext ? 'explore' : undefined)
  // The adapter owns external children. The parent bridge, model and provider are NOT child routes.
  const harnessId = external?.source || detail.harnessId
  return { child, external, detail, status, isFastContext, launcher, profileId, ultra, harnessId } as const
}

export type BranchStatus = CardStatus | 'unrecorded'

export function subagentMember(block: ChatBlock) {
  const card = readSubagentCard(block)
  const { child, external, detail, status, isFastContext } = card
  // A running wrapper alone does not establish that its child is running.
  const reportedStatus = external?.status ?? child.childStatus ?? detail.status
  const branchStatus: BranchStatus = status === 'running' && reportedStatus !== 'running'
    ? (reportedStatus === 'queued' ? 'queued' : 'unrecorded')
    : status
  return {
    block, status, card, ultra: card.ultra, branchStatus,
    startMs: Date.parse(external?.startedAt ?? child.attemptStartedAt ?? detail.attemptStartedAt ?? block.createdAt ?? ''),
    durationMs: child.attemptDurationMs ?? detail.attemptDurationMs ?? child.durationMs ?? detail.durationMs,
    isFastContext: isFastContext && !external,
    seq: child.childSeq ?? 0,
    childId: external ? undefined : child.childId || detail.childId
  }
}
