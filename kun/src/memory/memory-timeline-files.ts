import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { MemoryRecord } from '../contracts/memory.js'
import { MemoryTimelineEntry, MemoryTimelineProposal } from '../contracts/memory-timeline.js'
import { canonicalMemoryHash } from './memory-record-normalizer.js'
import { revisionSnapshot } from './memory-revisions.js'
import { allowsTimelineConsolidation } from './memory-timeline-policy.js'
import { conflict, initialTimeline, projectionBounds, resolveTimeline, type Timeline } from './memory-timeline.js'

// A retired, body-free legacy record reserves the ID even for pre-timeline writers.
// Only this marker activates the first manifest. An interrupted prepare is invisible.
const marker = 'kun:memory-timeline:v1'
const projectionFields = ['timelineFrom', 'timelineUntil', 'timelineUnresolved', 'timelineBodyUnavailable', 'timelineManaged', 'timelinePending']
const durable = { durable: true, allowDirectWriteFallback: false }
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const event = MemoryTimelineEntry.extend({ content: digest.optional() })
const manifest = z.object({
  version: z.literal(1), metadata: z.record(z.string(), z.unknown()),
  entries: z.array(event).min(1).max(256), proposals: z.array(MemoryTimelineProposal).max(32),
  receipts: z.array(z.object({ id: z.string(), digest }).strict()).max(1024)
}).strict()
type Manifest = z.infer<typeof manifest>

// Detect accidental edits of dates, references or access metadata, not just body damage.
// This checksum is not authentication against a process with write access to the store.
const sealedManifest = manifest.extend({ checksum: digest })
function serialize(data: Manifest) {
  return JSON.stringify({ ...data, checksum: hash(JSON.stringify(data)) })
}
function proposalRefs(data: Manifest) {
  return data.proposals.flatMap(({ change }) => 'content' in change && change.content ? [digest.parse(change.content)] : [])
}
function sameScope(metadata: Record<string, unknown>, record: MemoryRecord) {
  return metadata.scope === record.scope && metadata.workspace === record.workspace && metadata.project === record.project
}

function directory(root: string, id: string) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,127}$/u.test(id)) return conflict('unsafe memory id')
  return join(root, 'timelines-v1', id)
}
async function metadataAt(path: string) {
  try { return await lstat(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
async function safeDirectory(root: string, id: string) {
  const dir = directory(root, id)
  for (const path of [join(root, 'timelines-v1'), dir, join(dir, 'bodies')]) {
    const stat = await metadataAt(path)
    if (stat && !stat.isDirectory()) return conflict('unsafe timeline directory')
  }
  return dir
}
export async function removeTimeline(root: string, id: string) {
  await rm(await safeDirectory(root, id), { recursive: true, force: true })
}
export async function assertNewMemoryPath(root: string, id: string, path: string) {
  if (await metadataAt(path) || await metadataAt(directory(root, id))) conflict('memory id is reserved or requires recovery')
}
export function isTimelineMarker(record: MemoryRecord) {
  return record.provenance?.origin === marker && record.content === marker && !!record.deletedAt && !!record.disabledAt
}
async function readManifest(root: string, id: string) {
  const dir = await safeDirectory(root, id)
  const path = join(dir, 'timeline.json')
  if (!(await metadataAt(path))?.isFile()) return conflict('timeline manifest missing')
  const raw = await readFile(path, 'utf8')
  const { checksum, ...data } = sealedManifest.parse(JSON.parse(raw))
  if (checksum !== hash(JSON.stringify(data))) return conflict('timeline manifest integrity failure')
  if (data.metadata.id !== id || data.metadata.authority !== 'reference' || data.metadata.agentContext ||
    data.metadata.expiresAt || data.metadata.validFrom || data.metadata.validTo || !allowsTimelineConsolidation(data.metadata) ||
    data.metadata.content !== undefined || projectionFields.some(key => key in data.metadata) ||
    data.entries[0].kind !== 'base') return conflict('invalid timeline metadata')
  if (!Number.isSafeInteger(data.metadata.revision) || Number(data.metadata.revision) < data.entries.at(-1)!.revision) {
    return conflict('invalid timeline revision')
  }
  proposalRefs(data) // A proposal on disk must contain a digest, never arbitrary text or a path.
  const seen = new Set<number>()
  for (const [i, entry] of data.entries.entries()) {
    const previous = data.entries[i - 1]
    if (entry.parent !== previous?.revision || (entry.kind === 'cancel') !== !entry.content ||
        (entry.kind === 'override' && !entry.effectiveTo) || (entry.effectiveTo && Date.parse(entry.effectiveTo) <= Date.parse(entry.effectiveFrom)) ||
        (previous && (entry.kind === 'base' || entry.revision <= previous.revision || Date.parse(entry.recordedAt) < Date.parse(previous.recordedAt))) ||
        (['correct', 'cancel', 'revert'].includes(entry.kind) ? !seen.has(entry.target!) : entry.target !== undefined)) {
      return conflict('invalid timeline chain')
    }
    seen.add(entry.revision)
  }
  return { data, dir, raw }
}
async function readBody(dir: string, ref: string) {
  const path = join(dir, 'bodies', `${digest.parse(ref)}.md`)
  const stat = await metadataAt(path)
  if (!stat?.isFile() || stat.size > 128_000) return conflict('missing or invalid timeline body')
  const bytes = await readFile(path)
  const text = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(text)) || hash(text) !== ref || text.length > 32000 || !text.trim()) return conflict('timeline body integrity failure')
  return text
}

// Only body I/O and validation can degrade. Never catch manifest, scope or revision errors here.
async function availableBody(dir: string, ref: string) {
  try { return await readBody(dir, ref) } catch { return undefined }
}

function project(data: Manifest, at: number, content?: string): MemoryRecord {
  const { selected } = resolveTimeline(data.entries, at, at)
  const changed = selected && selected.kind !== 'base'
  const record = MemoryRecord.parse({ ...data.metadata, timelineManaged: true, timelinePending: data.proposals.length,
    ...projectionBounds(data.entries, at), timelineUnresolved: selected ? undefined : true,
    content: content ?? '[unresolved]', ...(changed ? {
      observedAt: selected.recordedAt, normalizedValue: undefined, provenance: { kind: 'user', origin: 'timeline' },
      sources: [{ id: `revision_${selected.revision}`, kind: 'user', trust: 'explicit-user' }]
    } : {}) })
  if (selected && content === undefined) {
    // Keep the ID/revision manageable, but never fall back to an older value or expose evidence as the body.
    return { ...record, timelineUnresolved: true, timelineBodyUnavailable: true, history: [], sources: [],
      correctedFrom: undefined, normalizedValue: undefined, provenance: undefined }
  }
  return record
}

/** Normal retrieval reads only the selected body. Branches and older bodies never enter the index. */
export async function readTimelineProjection(root: string, markerRecord: MemoryRecord, at: number) {
  const { data, dir } = await readManifest(root, markerRecord.id)
  if (!sameScope(data.metadata, markerRecord)) return conflict('timeline scope mismatch')
  const ref = resolveTimeline(data.entries, at, at).selected?.content
  return project(data, at, ref ? await availableBody(dir, ref) : undefined)
}

async function currentManifest(root: string, record: MemoryRecord) {
  const loaded = await readManifest(root, record.id)
  const { data } = loaded
  if (data.metadata.revision !== record.revision || !sameScope(data.metadata, record) ||
    data.metadata.projectIdentity !== record.projectIdentity) return conflict('memory changed while reading')
  return loaded
}

async function checkOwner(path: string, current: MemoryRecord, file: string, raw: string) {
  const record = MemoryRecord.parse(JSON.parse(await readFile(path, 'utf8')))
  if (!isTimelineMarker(record) || record.id !== current.id || !sameScope(current, record) ||
      await readFile(file, 'utf8') !== raw) return conflict('memory changed')
}

/** Only after the forget barrier. The still-sealed proposals are the retry list.
 * Older builds cleared that list first: match any orphan to both its digest and
 * this record's barrier, never to a directory name alone. */
export async function cleanForgottenTimeline(root: string, path: string, current: MemoryRecord,
  matches: (body: string, ref: string) => boolean, loaded?: Awaited<ReturnType<typeof currentManifest>>) {
  const { data, dir, raw } = loaded ?? await currentManifest(root, current)
  const retired = new Set(proposalRefs(data))
  const bodies = join(dir, 'bodies')
  if (data.metadata.deletedAt && await metadataAt(bodies)) {
    const referenced = new Set(data.entries.map(entry => entry.content))
    for (const item of await readdir(bodies, { withFileTypes: true })) {
      if (!item.isFile() || !/^[a-f0-9]{64}\.md$/u.test(item.name)) continue
      const ref = item.name.slice(0, -3)
      if (referenced.has(ref) || retired.has(ref)) continue
      const body = await readBody(dir, ref)
      if (matches(body, ref)) retired.add(ref)
    }
  }
  for (const entry of data.entries) if (entry.content) retired.delete(entry.content)
  if (!retired.size) return
  await checkOwner(path, current, join(dir, 'timeline.json'), raw)
  for (const ref of retired) await rm(join(bodies, `${ref}.md`), { force: true })
}

/** Under the mutation lock: only restrict visibility. Never turn a projection or a missing body into a revision. */
export async function restrictTimeline(root: string, path: string, current: MemoryRecord,
  action: 'disable' | 'forget', now: string, matches?: (body: string, ref: string) => boolean): Promise<MemoryRecord> {
  const loaded = await currentManifest(root, current)
  const { data, dir, raw } = loaded
  const file = join(dir, 'timeline.json')
  const state = action === 'disable' ? { disabledAt: current.disabledAt ?? now } : { deletedAt: current.deletedAt ?? now }
  const patch = { ...state, updatedAt: now, revision: current.revision + 1 }
  if (action === 'forget') {
    if (!matches) return conflict('forget barrier unavailable')
    await cleanForgottenTimeline(root, path, current, matches, loaded)
    data.proposals = []
  }
  data.metadata = { ...data.metadata, ...patch }
  await checkOwner(path, current, file, raw)
  await atomicWriteFile(file, serialize(data), durable)
  return { ...current, ...patch, timelinePending: data.proposals.length }
}

/** The sealed references still prove exact bytes when a normalized fingerprint can't be computed. */
export async function timelineForgettingEvidence(root: string, path: string, record: MemoryRecord) {
  const { data, dir, raw } = await currentManifest(root, record)
  const refs = new Set(proposalRefs(data))
  for (const entry of data.entries) if (entry.content) refs.add(entry.content)
  const bodies: string[] = [], unavailable: string[] = []
  for (const ref of refs) {
    const body = await availableBody(dir, ref)
    if (body === undefined) unavailable.push(ref)
    else bodies.push(body)
  }
  await checkOwner(path, record, join(dir, 'timeline.json'), raw)
  const { sources, history, correctedFrom } = MemoryRecord.parse({ ...data.metadata, content: '[unresolved]' })
  return { sources, history, correctedFrom, bodies, unavailable }
}

export async function loadTimeline(root: string, record: MemoryRecord) {
  const { data, dir, raw } = await currentManifest(root, record)
  const bodies = new Map<string, string>()
  const fetch = async (ref: string) => {
    if (!bodies.has(ref)) bodies.set(ref, await readBody(dir, ref))
    return bodies.get(ref)!
  }
  for (const entry of data.entries) if (entry.content) entry.content = await fetch(entry.content)
  for (const { change } of data.proposals) if ('content' in change && change.content) change.content = await fetch(change.content)
  return { timeline: { entries: data.entries, proposals: data.proposals, receipts: data.receipts },
    original: MemoryRecord.parse({ ...data.metadata, content: data.entries[0].content }), raw, bodies }
}

function serializeBaseline(record: MemoryRecord) {
  return serialize(manifest.parse({ version: 1, metadata: { ...record, content: undefined }, receipts: [], proposals: [],
    entries: [{ ...initialTimeline(record).entries[0], content: hash(record.content) }]
  }))
}

// A seal alone doesn't establish ownership. Require our exact prepare format and an
// intact body, then anchor the old value to the legacy writer's retained revision.
async function verifyPrepare(root: string, current: MemoryRecord, baseline: string) {
  const { data, dir, raw } = await readManifest(root, current.id)
  const content = await readBody(dir, data.entries[0].content!)
  if (raw === baseline) return raw
  const prior = MemoryRecord.parse({ ...data.metadata, content })
  if (prior.deletedAt || prior.disabledAt || prior.supersededAt || !sameScope(prior, current) ||
      prior.projectIdentity !== current.projectIdentity || prior.createdAt !== current.createdAt ||
      prior.sourceThreadId !== current.sourceThreadId || prior.sourceTurnId !== current.sourceTurnId ||
      prior.supersedes !== current.supersedes || raw !== serializeBaseline(prior)) {
    return conflict('uncommitted timeline needs recovery')
  }
  // History can lose a prefix to its size budget. Never infer an ancestor from just
  // matching dates or a lower revision when its own snapshot has been evicted.
  const index = current.history.findIndex(item => item.revision === prior.revision)
  if (index < 0 || index > prior.history.length) return conflict('uncommitted timeline needs recovery')
  const edits = current.history.slice(index)
  const retained = prior.history.slice(prior.history.length - index)
  if (prior.revision + edits.length !== current.revision || edits.at(-1)!.changedAt !== current.updatedAt ||
      edits.some((item, i) => item.revision !== prior.revision + i || item.operation !== 'update' ||
        !(Date.parse(item.changedAt) >= Date.parse(i ? edits[i - 1].changedAt : prior.updatedAt))) ||
      JSON.stringify(revisionSnapshot(prior)) !== JSON.stringify(edits[0].snapshot) ||
      JSON.stringify(retained) !== JSON.stringify(current.history.slice(0, index))) {
    return conflict('uncommitted timeline needs recovery')
  }
  return raw
}

export async function commitTimeline(root: string, path: string, current: MemoryRecord, next: MemoryRecord,
  timeline: Timeline, at: number, loaded?: Awaited<ReturnType<typeof loadTimeline>>) {
  const dir = await safeDirectory(root, current.id)
  const file = join(dir, 'timeline.json')
  const metadata: Record<string, unknown> = { ...next }
  for (const key of ['content', ...projectionFields]) delete metadata[key]
  // Prepare only the unchanged baseline before retiring the legacy record. A crash on
  // either side of the marker leaves the same value/revision, independent of retry time
  // or operation ID. Only the final manifest replacement publishes a requested change.
  const baseline = loaded ? undefined : serializeBaseline(current)
  const prepared = baseline && await metadataAt(file) ? await verifyPrepare(root, current, baseline) : undefined
  const references = new Map<string, string>()
  function ref(body: string) {
    const key = hash(body)
    references.set(key, body)
    return key
  }
  const data = manifest.parse({ version: 1, metadata, receipts: timeline.receipts,
    entries: timeline.entries.map(entry => ({ ...entry, content: entry.content && ref(entry.content) })),
    proposals: timeline.proposals.map(p => ({ ...p, change: 'content' in p.change && p.change.content
      ? { ...p.change, content: ref(p.change.content) } : p.change })) })
  const selected = resolveTimeline(timeline.entries, at, at).selected
  const result = project(data, at, selected?.content)
  for (const [key, text] of references) {
    if (loaded?.bodies.has(key)) continue
    const body = join(dir, 'bodies', `${key}.md`)
    if (await metadataAt(body)) await readBody(dir, key)
    else await atomicWriteFile(body, text, durable)
  }
  // The owner serializes mutations. Re-check disk after preparing all immutable bodies.
  if (loaded) {
    await checkOwner(path, current, file, loaded.raw)
  } else if (baseline) {
    const existing = await metadataAt(file) ? await verifyPrepare(root, current, baseline) : undefined
    if (existing !== prepared || !(await metadataAt(path))?.isFile()) return conflict('memory changed')
    const owner = await readFile(path, 'utf8')
    if (canonicalMemoryHash(MemoryRecord.parse(JSON.parse(owner))) !== canonicalMemoryHash(current)) return conflict('memory changed')
    if (existing !== baseline) {
      await atomicWriteFile(file, baseline, durable)
      if (await readFile(path, 'utf8') !== owner || (await readManifest(root, current.id)).raw !== baseline) {
        return conflict('memory changed')
      }
    }
    await atomicWriteFile(path, JSON.stringify({ id: current.id, scope: current.scope, workspace: current.workspace,
      project: current.project, content: marker, provenance: { kind: 'user', origin: marker }, createdAt: current.createdAt,
      updatedAt: next.updatedAt, disabledAt: next.updatedAt, deletedAt: next.updatedAt }), durable)
  }
  await atomicWriteFile(file, serialize(data), durable)
  // A rejected branch must not remove a shared body. Crash leftovers are never referenced and erase removes the directory.
  if (loaded) for (const key of loaded.bodies.keys()) if (!references.has(key)) {
    await rm(join(dir, 'bodies', `${key}.md`), { force: true }).catch(() => {})
  }
  return result
}
