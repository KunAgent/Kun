import type { ChatBlock, RuntimeChildMetadata } from '../../agent/types'
import { externalSubagentSourceForThread } from '../../agent/external-subagent'
import { formatChildActivityLabel, readChildActivityFromBlock } from '../chat/explore-peek-summary'
import { firstUsefulLine, isFastContextToolBlock, splitTaskLine } from '../chat/fast-context-card-copy'
import { isSubagentBlock } from '../chat/message-timeline-process-grouping'
import { ultraActionKey } from '../chat/message-timeline-tool-action'
import { isTerminal, parseDelegateDetail, readChildMeta, resolveStatus, type CardStatus } from '../chat/subagent-call-card-support'
import { externalAgentIdentity, mergeExternalDetail, readExternalSubagentView } from '../chat/subagent-external-card'

function metric(value?: number): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined
}

function readRow(block: ChatBlock) {
  if (block.kind !== 'tool' && block.kind !== 'approval') return
  const approval = block.kind === 'approval'
  if (approval && block.status !== 'pending') return
  const external = readExternalSubagentView(block)
  if (!approval && !external && !isSubagentBlock(block)) return
  const child = readChildMeta(block)
  const detail = mergeExternalDetail(parseDelegateDetail(approval ? undefined : block.detail), external)
  const launcher = child.childLauncher || detail.launcher
  // The timeline also styles explicit explore-role delegations as Fast Context.
  // Those (including Ultra) are real delegations, not internal lookups.
  const rawTool = approval ? block.toolName : block.meta?.toolName
  const tool = typeof rawTool === 'string' ? rawTool.trim() : ''
  if (!external && (tool.startsWith('worker_') || tool === 'fast_context' || tool === 'explore_agent')) return
  const delegated = launcher === 'delegate_task' || tool === 'delegate_task'
  if (launcher === 'manager-worker' || launcher === 'fast_context' || (!approval && !delegated && isFastContextToolBlock(block))) return
  // Only the owning adapter may supply an external transcript ID.
  const childId = external ? external.childThreadId : child.childId || detail.childId
  if (approval && !childId) return
  let status: CardStatus = resolveStatus(block, child, detail)
  if (external?.status === 'awaiting' || (approval && !isTerminal(status))) status = 'awaiting-permission'
  else if (!isTerminal(status) && (external?.status ?? child.childStatus ?? detail.status) === 'queued') status = 'queued'
  const profile = child.childProfile || detail.profile
  const raw = block.meta?.child as Partial<RuntimeChildMetadata> | undefined
  const start = Date.parse(external?.startedAt ?? child.attemptStartedAt ?? detail.attemptStartedAt ?? (approval ? '' : block.createdAt ?? ''))
  return {
    id: childId ? `child:${childId}` : `block:${block.id}`,
    childId, status, approval, profile,
    source: external?.source ?? externalSubagentSourceForThread(childId),
    identity: external ? externalAgentIdentity(external) : child.childProfileName || detail.profileName || detail.generatedAgentName,
    model: child.childModel || detail.model,
    ultra: approval ? undefined : ultraActionKey(block),
    title: firstUsefulLine(child.childLabel) || firstUsefulLine(detail.title) ||
      (!approval && !external ? firstUsefulLine(splitTaskLine(block), 48) : undefined) || firstUsefulLine(block.summary),
    activity: formatChildActivityLabel(readChildActivityFromBlock(block)),
    summary: firstUsefulLine(status === 'failed' ? detail.error : detail.summary, 96),
    readOnly: !external && raw?.childToolPolicy === 'readOnly',
    background: child.detached === true || detail.detached === true,
    start: metric(start),
    duration: metric(child.durationMs ?? detail.durationMs),
    attempt: metric(child.attemptDurationMs ?? detail.attemptDurationMs),
    tokens: metric(child.totalTokens ?? detail.totalTokens),
    resume: child.resumeCount ?? detail.resumeCount ?? 0,
    sequence: child.childSeq
  } satisfies { ultra: ReturnType<typeof ultraActionKey>; [key: string]: unknown }
}

export type ConversationRow = NonNullable<ReturnType<typeof readRow>>

// Approval blocks supplement a run, rather than replacing its role, usage or source.
// Never revive a settled child from a stale running snapshot of the same attempt.
export function conversationRows(blocks: readonly ChatBlock[]): ConversationRow[] {
  const rows = new Map<string, ConversationRow>()
  const pending = new Set<string>()
  for (const block of blocks) {
    const row = readRow(block)
    if (!row) continue
    if (row.approval) pending.add(row.id)
    const prev = rows.get(row.id)
    if (prev && !prev.approval) {
      // External ownership survives replay even if this snapshot is stale.
      prev.source ??= row.source
      if (row.approval || row.resume < prev.resume) continue
      if (row.resume === prev.resume && (
        (isTerminal(prev.status) && !isTerminal(row.status)) ||
        (prev.sequence !== undefined && row.sequence !== undefined && prev.sequence > row.sequence && !isTerminal(row.status))
      )) continue
      row.source ??= prev.source
      row.profile ??= prev.profile
      row.identity ??= prev.identity
      row.model ??= prev.model
      row.ultra ??= prev.ultra
      row.tokens ??= prev.tokens
      row.duration ??= prev.duration
      row.background ||= prev.background
      row.readOnly ||= prev.readOnly
    }
    rows.set(row.id, row)
  }
  for (const id of pending) {
    const row = rows.get(id)
    if (row && !isTerminal(row.status)) row.status = 'awaiting-permission'
  }
  return Array.from(rows.values()).reverse()
}

export function executionMs(row: ConversationRow, now: number): number | undefined {
  if (row.status === 'queued') return undefined
  const recorded = row.duration ?? row.attempt
  if (isTerminal(row.status) || row.start === undefined || now < row.start) return recorded
  const previous = row.duration !== undefined && row.attempt !== undefined ? Math.max(0, row.duration - row.attempt) : 0
  return Math.max(recorded ?? 0, previous + now - row.start)
}
