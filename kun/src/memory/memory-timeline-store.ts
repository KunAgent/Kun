import { randomUUID } from 'node:crypto'
import { MemoryRecord, type MemoryUpdateRequest } from '../contracts/memory.js'
import { MemoryTimelineRequest, type MemoryChange, type MemoryTimelineResult } from '../contracts/memory-timeline.js'
import { assertMemoryNotForgotten, memoryBlockedByForgetting, readMemoryForgetting, MemoryForgottenError } from './memory-forgetting.js'
import { applyTimelineChange, conflict, describeTimeline, initialTimeline, resolveTimeline } from './memory-timeline.js'
import { loadTimeline, commitTimeline } from './memory-timeline-files.js'
import { allowsTimelineConsolidation, hiddenProposal, isHiddenProposal } from './memory-timeline-policy.js'

/** Called under the same canonical mutation lock as regular edits, disable, forget and erase. */
export async function operateTimeline(root: string, path: string, current: MemoryRecord, raw: MemoryTimelineRequest,
  now: string): Promise<MemoryTimelineResult> {
  const request = MemoryTimelineRequest.parse(raw)
  const loaded = current.timelineManaged ? await loadTimeline(root, current) : undefined
  const timeline = loaded?.timeline ?? initialTimeline(current)
  const ledger = await readMemoryForgetting(root)
  const blocked = (content: string) => memoryBlockedByForgetting(ledger, { ...current, content }, current.id)
  // An independent confirmed record survives a same-text sibling's forget. Do not
  // treat reading it (or withdrawing a schedule) as a request to capture it again.
  const restrictedText = (content: string) => memoryBlockedByForgetting(ledger, { ...current, sources: [], content }, current.id)
  const blockedChange = (change: MemoryChange) => {
    if (change.kind === 'cancel') return false
    const content = 'content' in change && change.content || ('target' in change &&
      timeline.entries.find(entry => entry.revision === change.target)?.content)
    return !!content && blocked(content)
  }
  // A sibling can be forgotten after submission. Keep the original branch for decision
  // fencing and body cleanup; redact only the outgoing review copy, including its reason.
  const hidden = new Set(timeline.proposals.filter(p => isHiddenProposal(p) || restrictedText(p.reason) ||
    blockedChange(p.change)).map(p => p.id))
  const describe = (record: MemoryRecord, outcome: MemoryTimelineResult['outcome']) => {
    const result = describeTimeline(record, timeline, now, outcome, request.action === 'query' ? request : undefined)
    // Only expose an overlapping value if it is already independently available
    // through normal recall. Keep event IDs/dates for cancellation, never placeholders on disk.
    const live = resolveTimeline(timeline.entries, Date.parse(now), Date.parse(now)).selected?.revision
    result.entries = result.entries.map(entry => {
      const redact = entry.revision !== live && entry.content && restrictedText(entry.content)
      if (redact && result.selectedRevision === entry.revision) {
        result.content = undefined
        result.selectedRevision = undefined
        result.status = 'unknown'
      }
      if (redact) return { ...entry, content: undefined, reason: '[unavailable]' }
      return restrictedText(entry.reason) ? { ...entry, reason: '[unavailable]' } : entry
    })
    result.proposals = result.proposals.map(p => hidden.has(p.id) ? { ...p, ...hiddenProposal } : p)
    return result
  }
  if (request.action === 'query') return describe(current, 'query')
  if (request.action === 'accept' && hidden.has(request.proposalId)) throw new MemoryForgottenError()
  if ('change' in request) {
    if (restrictedText(request.reason) || blockedChange(request.change)) {
      throw new MemoryForgottenError()
    }
    if (isHiddenProposal(request)) return conflict('reserved proposal placeholder')
  }
  const outcome = applyTimelineChange(timeline, current, request, now)
  if (outcome === 'replay') return describe(current, outcome)
  const next = { ...(loaded?.original ?? current), updatedAt: now, revision: current.revision + 1 }
  const result = await commitTimeline(root, path, current, next, timeline, Date.parse(now), loaded)
  return describe(result, outcome)
}

/** Preserve the original sources and any pre-activation history. Never persist a time-dependent projection as the baseline. */
export async function editTimeline(root: string, path: string, current: MemoryRecord, next: MemoryRecord,
  patch: MemoryUpdateRequest, inference: boolean) {
  if (inference || next.authority !== 'reference' || !allowsTimelineConsolidation(next) || next.validFrom || next.validTo || next.expiresAt ||
      patch.consolidation || patch.sources || patch.agentContext || patch.observedAt || patch.factKey || patch.normalizedValue) {
    return conflict('use timeline changes for this memory')
  }
  const loaded = await loadTimeline(root, current)
  const metadata = { ...loaded.original, updatedAt: next.updatedAt, revision: current.revision + 1,
    tags: next.tags, confidence: next.confidence, importance: next.importance, type: next.type, disabledAt: next.disabledAt }
  if (next.content !== current.content) {
    if (patch.expectedRevision === undefined || current.disabledAt || current.supersededAt) return conflict('reload before editing this memory')
    await assertMemoryNotForgotten(root, next, current.id)
    const request = MemoryTimelineRequest.parse({ action: 'commit', operationId: randomUUID(), expectedRevision: current.revision,
      reason: 'edit', change: { kind: 'set', content: next.content } })
    if (request.action === 'commit') applyTimelineChange(loaded.timeline, current, request, next.updatedAt, true)
  }
  return commitTimeline(root, path, current, metadata, loaded.timeline, Date.parse(next.updatedAt), loaded)
}
