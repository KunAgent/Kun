import { createHash } from 'node:crypto'
import type { MemoryRecord } from '../contracts/memory.js'
import {
  availableTimelineEntries, MemoryTimelineEntry, type MemoryChange, type MemoryTimelineProposal,
  type MemoryTimelineRequest, type MemoryTimelineResult
} from '../contracts/memory-timeline.js'
import { MemoryRevisionConflictError } from './memory-revisions.js'
import { allowsTimelineConsolidation } from './memory-timeline-policy.js'

export type Timeline = {
  entries: MemoryTimelineEntry[]
  proposals: MemoryTimelineProposal[]
  receipts: { id: string; digest: string }[]
}
export const conflict = (message: string): never => { throw new MemoryRevisionConflictError(message) }
const time = Date.parse
const iso = (s: string) => new Date(time(s)).toISOString()

/** A legacy record proves its last saved value, not when it became true in the real world. */
export function initialTimeline(record: MemoryRecord): Timeline {
  if (record.agentContext || record.authority !== 'reference' || !allowsTimelineConsolidation(record) || record.expiresAt ||
      record.validFrom || record.validTo || record.content.length > 32_000 || !record.content.trim() ||
      !Number.isFinite(time(record.updatedAt))) return conflict('this memory cannot use a timeline')
  const recordedAt = iso(record.updatedAt)
  return { entries: [{ revision: record.revision, recordedAt, effectiveFrom: recordedAt, kind: 'base',
    content: record.content, reason: 'original', source: 'original' }], proposals: [], receipts: [] }
}

// Both hydrated entries and on-disk references can be resolved without opening every Markdown body.
type Event = Pick<MemoryTimelineEntry, 'revision' | 'recordedAt' | 'effectiveFrom' | 'effectiveTo' | 'kind' | 'target'>

/** The knowledge cutoff is applied first. A dated default does not retire its predecessor early. */
export function resolveTimeline<T extends Event>(entries: T[], at: number, known: number) {
  const active = [...availableTimelineEntries(entries, known).values()].filter(event =>
    time(event.effectiveFrom) <= at && (!event.effectiveTo || time(event.effectiveTo) > at))
  const overrides = active.filter(event => event.effectiveTo)
  const defaults = active.filter(event => !event.effectiveTo).sort((a, b) =>
    time(b.effectiveFrom) - time(a.effectiveFrom) || b.revision - a.revision)
  const selected = overrides[0] ?? defaults[0]
  const ambiguous = overrides.length > 1 || (!overrides.length && defaults.length > 1 &&
    time(defaults[0].effectiveFrom) === time(defaults[1].effectiveFrom) &&
    defaults[0].kind !== 'revert' && time(defaults[0].recordedAt) !== time(defaults[0].effectiveFrom))
  return { status: ambiguous ? 'conflict' as const : selected ? 'resolved' as const : 'unknown' as const,
    selected: ambiguous ? undefined : selected }
}

// Cache intervals are derived, never authoritative. Crossing in either direction requires a re-read.
export function projectionBounds(entries: Event[], at: number) {
  let timelineFrom: number | undefined, timelineUntil: number | undefined
  for (const e of entries) for (const value of [e.recordedAt, e.effectiveFrom, e.effectiveTo]) {
    if (!value) continue
    const t = time(value)
    if (t <= at) timelineFrom = Math.max(timelineFrom ?? t, t)
    else timelineUntil = Math.min(timelineUntil ?? t, t)
  }
  return { timelineFrom, timelineUntil }
}

export function describeTimeline(record: MemoryRecord, timeline: Timeline, now: string,
  outcome: MemoryTimelineResult['outcome'], query?: Extract<MemoryTimelineRequest, { action: 'query' }>): MemoryTimelineResult {
  const effectiveAt = iso(query?.effectiveAt ?? now)
  const knownAt = new Date(Math.min(time(query?.knownAt ?? now), time(now))).toISOString()
  const entries = timeline.entries.filter(row => time(row.recordedAt) <= time(knownAt))
  const { status, selected } = resolveTimeline(entries, time(effectiveAt), time(knownAt))
  return { memoryId: record.id, revision: record.revision, managed: !!record.timelineManaged, effectiveAt, knownAt,
    outcome, status, selectedRevision: selected?.revision, content: selected?.content, entries,
    // Branches are not historical facts. Never splice today's proposals into an as-of answer.
    proposals: query?.knownAt || query?.effectiveAt ? [] : timeline.proposals.filter(p => time(p.recordedAt) <= time(knownAt)) }
}

function newEntry(timeline: Timeline, change: MemoryChange, revision: number, recordedAt: string,
  reason: string, source: MemoryTimelineEntry['source']): MemoryTimelineEntry {
  const parent = timeline.entries.at(-1)!.revision
  const common = { revision, recordedAt, parent, reason, source, kind: change.kind }
  if (change.kind === 'set' || change.kind === 'override') {
    const effectiveFrom = iso(change.effectiveFrom ?? recordedAt)
    if (time(effectiveFrom) < time(timeline.entries[0].effectiveFrom)) return conflict('date precedes the retained baseline')
    return { ...common, effectiveFrom, content: change.content,
      effectiveTo: change.kind === 'override' ? iso(change.effectiveTo) : undefined }
  }
  const target = timeline.entries.find(e => e.revision === change.target)
  if (!target?.content) return conflict('target revision is unavailable')
  if (change.kind === 'revert') {
    // A new explicit restore can copy a historical value. An earlier proposal
    // cannot silently undo a subsequent retirement, even with a fresh CAS token.
    if (source === 'approved-proposal' && !availableTimelineEntries(timeline.entries).has(change.target)) {
      return conflict('proposal target was retired; reject it and review a new restore')
    }
    return { ...common, effectiveFrom: recordedAt, target: change.target, content: target.content }
  }
  if (!availableTimelineEntries(timeline.entries).has(change.target) || target.kind === 'base') {
    return conflict('choose a current change, not a retired event or baseline')
  }
  if (change.kind === 'cancel') return { ...common, target: change.target, effectiveFrom: recordedAt }
  if (!target.effectiveTo && change.effectiveTo) return conflict('a correction cannot change the type of a rule')
  const effectiveTo = change.effectiveTo ?? target.effectiveTo
  if ((effectiveTo && time(effectiveTo) <= time(change.effectiveFrom)) ||
    time(change.effectiveFrom) < time(timeline.entries[0].effectiveFrom)) return conflict('invalid correction interval')
  return { ...common, target: change.target, effectiveFrom: iso(change.effectiveFrom),
    effectiveTo: effectiveTo && iso(effectiveTo), content: change.content ?? target.content }
}

/** Executed under the owner's canonical mutation queue. No clock or provenance comes from the model. */
export function applyTimelineChange(timeline: Timeline, record: MemoryRecord,
  request: Exclude<MemoryTimelineRequest, { action: 'query' }>, now: string, edit = false): MemoryTimelineResult['outcome'] {
  const digest = createHash('sha256').update(JSON.stringify(request)).digest('hex')
  const receipt = timeline.receipts.find(r => r.id === request.operationId)
  if (receipt) {
    if (receipt.digest !== digest) return conflict('operation id already used for a different change')
    return 'replay'
  }
  const stale = request.expectedRevision !== record.revision
  if (request.expectedRevision > record.revision || time(record.updatedAt) > time(now) ||
      time(timeline.entries.at(-1)!.recordedAt) > time(now) || timeline.proposals.some(p => time(p.recordedAt) > time(now)) ||
      (stale && request.action !== 'commit' && request.action !== 'propose')) return conflict('memory changed; refresh before confirming')
  const proposal = 'proposalId' in request ? timeline.proposals.find(p => p.id === request.proposalId) : undefined
  if ('proposalId' in request && !proposal) return conflict('proposal already decided or unavailable')
  const recordedAt = iso(now)
  let outcome: MemoryTimelineResult['outcome'] = 'committed'
  if (request.action === 'reject') outcome = 'rejected'
  else if (request.action === 'propose' || request.action === 'commit' && stale) {
    if (timeline.proposals.length >= 32) return conflict('review pending proposals before adding more')
    // A malformed proposal must not activate a legacy record. A genuine stale edit
    // may need review even when its target has since been retired.
    if (!stale) newEntry(timeline, request.change, record.revision + 1, recordedAt, request.reason, 'approved-proposal')
    if ('target' in request.change && request.change.target > request.expectedRevision) return conflict('target was not in the proposed base')
    timeline.proposals.push({ id: request.operationId, base: request.expectedRevision, change: request.change,
      recordedAt, reason: request.reason, source: stale ? 'stale' : 'proposal' })
    outcome = 'pending'
  } else {
    const input = 'change' in request ? request : proposal!
    if (timeline.entries.length >= 256) return conflict('timeline full; no history was discarded')
    timeline.entries.push(MemoryTimelineEntry.parse(newEntry(timeline, input.change, record.revision + 1, recordedAt,
      input.reason, proposal ? 'approved-proposal' : edit ? 'edit' : 'user')))
  }
  if (proposal) timeline.proposals = timeline.proposals.filter(p => p !== proposal)
  if (timeline.receipts.length >= 1024) return conflict('timeline operation limit reached')
  timeline.receipts.push({ id: request.operationId, digest })
  return outcome
}
