import { z } from 'zod'

const instant = z.string().datetime({ offset: true }).refine(s => Number.isFinite(Date.parse(s)))
const revision = z.number().int().positive().safe()
const key = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/u)
const body = z.string().min(1).max(32_000).refine(s => Boolean(s.trim()))
const reason = z.string().trim().min(1).max(512)
export const MemoryChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set'), content: body, effectiveFrom: instant.optional() }).strict(),
  z.object({ kind: z.literal('override'), content: body, effectiveFrom: instant, effectiveTo: instant }).strict(),
  z.object({ kind: z.literal('correct'), target: revision, effectiveFrom: instant, effectiveTo: instant.optional(), content: body.optional() }).strict(),
  z.object({ kind: z.literal('revert'), target: revision }).strict(),
  z.object({ kind: z.literal('cancel'), target: revision }).strict()
]).superRefine((change, ctx) => {
  if ('effectiveTo' in change && change.effectiveTo && Date.parse(change.effectiveTo) <= Date.parse(change.effectiveFrom)) {
    ctx.addIssue({ code: 'custom', message: 'The end must follow the start', path: ['effectiveTo'] })
  }
})
export type MemoryChange = z.infer<typeof MemoryChange>

const mutation = { operationId: key, expectedRevision: revision }
export const MemoryTimelineRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('query'), effectiveAt: instant.optional(), knownAt: instant.optional() }).strict(),
  z.object({ action: z.literal('commit'), ...mutation, change: MemoryChange, reason }).strict(),
  z.object({ action: z.literal('propose'), ...mutation, change: MemoryChange, reason }).strict(),
  z.object({ action: z.literal('accept'), ...mutation, proposalId: key }).strict(),
  z.object({ action: z.literal('reject'), ...mutation, proposalId: key }).strict()
])
export type MemoryTimelineRequest = z.infer<typeof MemoryTimelineRequest>

export const MemoryTimelineEntry = z.object({
  revision, parent: revision.optional(), recordedAt: instant,
  kind: z.enum(['base', 'set', 'override', 'correct', 'revert', 'cancel']),
  effectiveFrom: instant, effectiveTo: instant.optional(), target: revision.optional(),
  content: body.optional(), reason, source: z.enum(['original', 'user', 'approved-proposal', 'edit'])
}).strict()
export type MemoryTimelineEntry = z.infer<typeof MemoryTimelineEntry>

/** Replay only the known prefix. A correction replaces the tip of a chain, while
 * cancelling it reveals exactly its immediate predecessor, not the whole chain.
 * The editor and the resolver must agree on which events can still be targeted. */
export function availableTimelineEntries<T extends Pick<MemoryTimelineEntry, 'revision' | 'recordedAt' | 'kind' | 'target'>>(
  entries: readonly T[], knownAt = Infinity
): Map<number, T> {
  const seen = new Map<number, T>(), active = new Map<number, T>()
  for (const entry of entries) {
    if (Date.parse(entry.recordedAt) > knownAt) continue
    seen.set(entry.revision, entry)
    if (entry.kind === 'cancel' || entry.kind === 'correct') {
      const previous = active.get(entry.target!)
      active.delete(entry.target!)
      if (entry.kind === 'cancel') {
        if (previous?.kind === 'correct') {
          const restored = seen.get(previous.target!)
          if (restored) active.set(restored.revision, restored)
        }
        continue
      }
    }
    active.set(entry.revision, entry)
  }
  return active
}
export const MemoryTimelineProposal = z.object({
  id: key, base: revision, recordedAt: instant, reason, change: MemoryChange,
  source: z.enum(['proposal', 'stale'])
}).strict()
export type MemoryTimelineProposal = z.infer<typeof MemoryTimelineProposal>
export const MemoryTimelineResult = z.object({
  memoryId: z.string(), revision, managed: z.boolean(), effectiveAt: instant, knownAt: instant,
  status: z.enum(['resolved', 'unknown', 'conflict']), selectedRevision: revision.optional(), content: body.optional(),
  entries: z.array(MemoryTimelineEntry), proposals: z.array(MemoryTimelineProposal),
  outcome: z.enum(['query', 'committed', 'pending', 'rejected', 'replay'])
}).strict()
export type MemoryTimelineResult = z.infer<typeof MemoryTimelineResult>
