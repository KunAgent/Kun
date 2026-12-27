import { timelineForgettingEvidence } from './memory-timeline-files.js'
import { ROUTINE_MEMORY_PREFIX } from './agent-memory-scope.js'
import { routineContent, routineSentence, ROUTINE_ORIGIN } from './routine-facts.js'
import { memoryRecordPath } from './memory-canonical-files.js'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import type { MemoryCreateRequest, MemoryRecord, MemorySourceEvidence } from '../contracts/memory.js'

const Barrier = z.object({
  memoryId: z.string(), scopeHash: z.string(), contentHashes: z.array(z.string()),
  operationId: z.string().optional(), conversationScopeHash: z.string().optional(), sourceHashes: z.array(z.string()), at: z.string(), erased: z.boolean()
}).strict()
const Ledger = z.object({ version: z.literal(1), barriers: z.array(Barrier) }).strict()
export type MemoryForgettingLedger = z.infer<typeof Ledger>
type MemoryIdentity = Pick<MemoryCreateRequest, 'scope' | 'workspace' | 'project' | 'agentContext'> & { projectIdentity?: string }

export class MemoryForgottenError extends Error {
  constructor() { super('memory was forgotten; its content or source cannot be recaptured'); this.name = 'MemoryForgottenError' }
}
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// Keep the v1 ledger readable: tagged byte digests cannot collide with untagged normalized hashes.
const exactPrefix = 'body-sha256:'
const contentHash = (content: string): string => hash(content.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase())
function scopeHash(input: MemoryIdentity): string {
  const agent = input.agentContext
  if (agent?.codeProject) return hash(['code', agent.agentId, agent.sourceConversationId, agent.codeProject, agent.sourceTaskId, agent.sourceHandoffId])
  if (!agent && input.scope === 'project' && input.projectIdentity) return hash(['project', input.projectIdentity])
  return hash(agent ? ['agent', agent.agentId, agent.sourceConversationId, agent.sourceTaskId, agent.sourceHandoffId]
    : [input.scope ?? 'workspace', input.workspace ?? '', input.project ?? ''])
}
function conversationScopeHash(input: MemoryIdentity): string | undefined {
  const agent = input.agentContext
  return agent && hash(['agent-conversation', agent.agentId, agent.sourceConversationId])
}
function sourceHashes(sources: readonly Partial<MemorySourceEvidence>[]): string[] {
  return sources.flatMap((source) => {
    // A turn, message hash or memory-local source ID may cover several unrelated facts.
    // Only a specific evidence unit can carry a source-level recapture barrier.
    const anchors: unknown[][] = []
    const anchoredLocator = source.locator && /^(?:[A-Za-z][A-Za-z0-9+.-]*:|[/\\])/u.test(source.locator) ? source.locator : undefined
    if (source.itemId) anchors.push(['item', source.threadId, source.turnId, source.itemId])
    if (source.receiptId) anchors.push(['receipt', source.threadId, source.turnId, source.receiptId])
    if (anchoredLocator) anchors.push(['locator', anchoredLocator])
    const excerpt = source.excerpt?.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
    return anchors.map((anchor) => hash(['source-unit-v2', anchor,
      excerpt ? ['statement', excerpt] : ['whole-unit']]))
  })
}

type RoutineIdentity = Pick<MemoryCreateRequest, 'agentContext' | 'factKey' | 'normalizedValue'>
function routineHashes(record: RoutineIdentity): string[] {
  if (!record.agentContext?.originFingerprint?.startsWith(ROUTINE_MEMORY_PREFIX) || !record.factKey || !record.normalizedValue) return []
  // A manual edit may use different words for the same canonical value.
  return [contentHash(routineContent({ key: record.factKey, value: record.normalizedValue }))]
}

// Keep the original v2 hashes for untyped consumers. Only split a source when
// the exact quoted unit proves it supports two different allowlisted predicates.
function compoundSiblings(input: MemoryCreateRequest | MemoryRecord) {
  const siblings = new Map<string, { key: string; canonical: string }>()
  if (input.provenance?.origin !== ROUTINE_ORIGIN || !routineHashes(input).length) return siblings
  for (const source of input.sources ?? []) {
    if (source.kind !== 'user' || source.trust !== 'explicit-user' || !source.excerpt) continue
    const facts = routineSentence(source.excerpt)
    if (facts.length !== 2 || !facts.some(fact => fact.key === input.factKey)) continue
    const other = facts.find(fact => fact.key !== input.factKey)!
    for (const unit of sourceHashes([source])) siblings.set(unit, { key: other.key, canonical: contentHash(routineContent(other)) })
  }
  return siblings
}
const predicateTag = (key: string) => 'routine-key:' + hash(key)

// Only the barrier of this exact record can authorize cleanup of legacy orphaned bodies.
export function forgottenBodyMatcher(ledger: MemoryForgettingLedger, record: MemoryRecord) {
  const entry = ledger.barriers.find(b => b.memoryId === record.id && !b.erased && b.scopeHash === scopeHash(record))
  if (!entry) return undefined
  const hashes = new Set(entry.contentHashes)
  return (body: string, ref: string) => hashes.has(contentHash(body)) || hashes.has(exactPrefix + ref)
}

export async function readMemoryForgetting(rootDir: string): Promise<MemoryForgettingLedger> {
  try { return Ledger.parse(JSON.parse(await readFile(join(rootDir, 'lifecycle', 'barriers.json'), 'utf8'))) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, barriers: [] }
    // A damaged barrier must fail closed, never silently revive forgotten knowledge.
    throw new Error('memory forgetting ledger is unavailable', { cause: error })
  }
}

export function memoryBlockedByForgetting(ledger: MemoryForgettingLedger,
  input: MemoryCreateRequest | MemoryRecord, id?: string): boolean {
  const scope = scopeHash(input)
  const content = contentHash(input.content)
  const exact = exactPrefix + createHash('sha256').update(input.content).digest('hex')
  const sources = new Set(sourceHashes(input.sources ?? []))
  const canonical = routineHashes(input)
  const siblings = compoundSiblings(input)
  const derived = new Set(input.consolidation?.sourceMemoryIds ?? [])
  if (input.supersedes) derived.add(input.supersedes)
  const conversation = conversationScopeHash(input)
  return ledger.barriers.some((barrier) => barrier.memoryId === id ||
    (!barrier.conversationScopeHash || barrier.conversationScopeHash === conversation) && (derived.has(barrier.memoryId) ||
      barrier.scopeHash === scope && [content, exact, ...canonical].some(value => barrier.contentHashes.includes(value)) ||
      barrier.sourceHashes.some((source) => {
        if (!sources.has(source)) return false
        const sibling = siblings.get(source)
        if (!sibling || barrier.scopeHash !== scope) return true
        const tag = barrier.sourceHashes.find(value => value.startsWith('routine-key:'))
        if (tag) return tag !== predicateTag(sibling.key)
        // Old ledgers: never exempt a new capture or an ambiguous source. A
        // surviving record can be edited if the other canonical value is proven.
        return !id || !('revision' in input) || !barrier.contentHashes.includes(sibling.canonical)
      })))
}

export async function assertMemoryNotForgotten(rootDir: string,
  input: MemoryCreateRequest | MemoryRecord, id?: string): Promise<void> {
  if (memoryBlockedByForgetting(await readMemoryForgetting(rootDir), input, id)) throw new MemoryForgottenError()
}

/** A barrier commits before content removal, making interrupted erasure fail closed. */
export async function recordMemoryForgetting(rootDir: string, records: readonly MemoryRecord[],
  erased: boolean, at: string, operationId?: string, conversationOnly = false): Promise<MemoryForgettingLedger> {
  const ledger = await readMemoryForgetting(rootDir)
  for (const record of records) {
    const previous = ledger.barriers.find((item) => item.memoryId === record.id)
    const evidence = record.timelineManaged
      ? await timelineForgettingEvidence(rootDir, memoryRecordPath(rootDir, record.id), record)
      : { ...record, bodies: [record.content], unavailable: [] }
    const entry = Barrier.parse({
      memoryId: record.id, scopeHash: scopeHash(record), at, operationId: operationId ?? previous?.operationId,
      erased: erased || previous?.erased === true,
      conversationScopeHash: conversationOnly && (!previous || previous.conversationScopeHash) ? conversationScopeHash(record) : undefined,
      contentHashes: [...new Set([...(previous?.contentHashes ?? []),
        ...evidence.bodies.map(contentHash), ...evidence.unavailable.map(ref => exactPrefix + ref),
        ...routineHashes(record),
        ...evidence.history.flatMap((item) => [contentHash(item.snapshot.content), ...routineHashes(item.snapshot)]),
        ...(evidence.correctedFrom ? [contentHash(evidence.correctedFrom)] : [])])],
      sourceHashes: [...new Set([...(previous?.sourceHashes ?? []), ...sourceHashes(evidence.sources),
        ...(record.provenance?.origin === ROUTINE_ORIGIN && record.factKey && routineHashes(record).length ? [predicateTag(record.factKey)] : []),
        ...evidence.history.flatMap((item) => sourceHashes(item.snapshot.sources))])]
    })
    ledger.barriers = [...ledger.barriers.filter((item) => item.memoryId !== record.id), entry]
  }
  await atomicWriteFile(join(rootDir, 'lifecycle', 'barriers.json'), JSON.stringify(ledger),
    { durable: true, allowDirectWriteFallback: false })
  return ledger
}

export function applyMemoryForgetting(ledger: MemoryForgettingLedger, record: MemoryRecord): MemoryRecord | undefined {
  const barrier = ledger.barriers.find((item) => item.memoryId === record.id)
  if (barrier?.erased) return undefined
  if (barrier) return { ...record, deletedAt: record.deletedAt ?? barrier.at }
  // The forgetting mutation explicitly marks its target and known descendants. A source
  // collision must not retroactively hide an unrelated, already saved sibling record.
  // Fresh writes still pass memoryBlockedByForgetting under the canonical mutation lock.
  const derived = new Set(record.consolidation?.sourceMemoryIds ?? [])
  if (record.supersedes) derived.add(record.supersedes)
  const conversation = conversationScopeHash(record)
  if (ledger.barriers.some((entry) => derived.has(entry.memoryId) &&
    (!entry.conversationScopeHash || entry.conversationScopeHash === conversation))) return undefined
  return record
}

export { checkedDescendants as memoryDescendants } from './memory-impact.js'
