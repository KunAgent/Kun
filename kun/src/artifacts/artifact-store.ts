/**
 * Content-addressed Artifact Store (P0 #5).
 *
 * A unified mechanism for large tool results — MCP payloads, browser output,
 * big JSON, remote logs, attachments — so the model only ever sees a bounded
 * summary + a stable artifact id, and can fetch specific byte/line ranges on
 * demand. Content is addressed by hash, so identical results dedupe. Two
 * implementations: an in-memory store (tests / ephemeral runtime) and a
 * file-backed store (persistent, survives restart for replay/audit).
 */

import { mkdir, readFile, readdir, rm, stat as fsStat, open as fsOpen } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { artifactId, summarizeForModel, type ArtifactSummary } from './artifact-summary.js'
import { applyPosixMode } from '../security/posix-permissions.js'

export type ArtifactSourceKind = 'mcp' | 'web' | 'bash' | 'attachment' | 'remote-log' | 'tool' | 'other'

export type StoredArtifactMeta = {
  id: string
  byteSize: number
  lineCount: number
  mimeType?: string
  source?: ArtifactSourceKind
  /** Tool / origin label, e.g. an MCP tool name or `web_fetch`. */
  origin?: string
  /** All origins observed since this metadata record was created. */
  origins?: string[]
  /** Absent on legacy metadata whose historical dedupe owners are unknown. */
  originHistoryComplete?: true
  /** Only explicitly linked artifacts participate in owner-based reclamation. */
  retention?: 'linked'
  /** Stable session/run owner ids for linked artifact lifetime. */
  linkedOwners?: string[]
  createdAt: string
}

export type PutArtifactInput = {
  content: string
  mimeType?: string
  source?: ArtifactSourceKind
  origin?: string
  /** Non-empty owners opt a newly-created artifact into linked retention. */
  linkedOwners?: string[]
  /** Inline preview budget handed to the model. Default 4000. */
  maxInlineChars?: number
}

export type PutArtifactResult = {
  meta: StoredArtifactMeta
  summary: ArtifactSummary
  /** True when this content already existed (deduped by hash). */
  deduped: boolean
}

export type ReadRangeOptions = {
  /** Byte offset (UTF-8) for a raw slice. */
  offset?: number
  length?: number
  /** 1-indexed inclusive line range (takes precedence over byte offset). */
  startLine?: number
  endLine?: number
  /** Optional raw byte ceiling for line-range reads. */
  maxBytes?: number
}

export interface ArtifactStore {
  put(input: PutArtifactInput): Promise<PutArtifactResult>
  releaseOwner?(ownerId: string): Promise<{ released: number; deleted: number }>
  releaseOwners?(ownerIds: readonly string[]): Promise<{ released: number; deleted: number }>
  delete?(id: string): Promise<void>
  list?(): Promise<StoredArtifactMeta[]>
  get(id: string): Promise<string | null>
  readRange(id: string, options: ReadRangeOptions): Promise<string | null>
  stat(id: string): Promise<StoredArtifactMeta | null>
}

const DEFAULT_MAX_INLINE = 4_000

/** Hard cap on any single artifact read: bytes and lines (P0 #5). A read that
 * would exceed these is clamped and a cursor is returned so the caller pages. */
export const ARTIFACT_MAX_READ_BYTES = 1_048_576
export const ARTIFACT_MAX_READ_LINES = 2_000

/** Artifact ids are content hashes; reject anything else so an id can never
 * escape the store directory (path traversal) when used in a file path. */
const ARTIFACT_ID_PATTERN = /^art_[0-9a-f]{1,64}$/

export function isValidArtifactId(id: string): boolean {
  return ARTIFACT_ID_PATTERN.test(id)
}

export type BoundedArtifactRead = {
  content: string
  range: ReadRangeOptions
  /** True when more content remains beyond what was returned. */
  truncated: boolean
  /** Byte cursor for the next page (byte-range reads). */
  nextOffset?: number
  /** Line cursor for the next page (line-range reads). */
  nextStartLine?: number
}

/**
 * Read an artifact with a HARD upper bound (P0 #5). Any request — including one
 * with no range, or a range larger than the cap — is clamped to at most
 * {@link ARTIFACT_MAX_READ_BYTES} / {@link ARTIFACT_MAX_READ_LINES}, and a
 * cursor (`nextOffset` / `nextStartLine`) is returned when content remains so a
 * caller can page instead of pulling a multi-GB artifact into memory/context.
 * Byte accounting is derived from the requested window + the artifact size (not
 * the decoded string) so the cursor is exact even when a byte slice lands on a
 * multibyte UTF-8 boundary.
 */
type RawByteWindowResult = {
  content: string
  bytesConsumed: number
}

type RawLineWindowResult = {
  content: string
  endLine: number
  byteTruncated: boolean
  nextOffset?: number
}

const READ_BYTE_WINDOW = Symbol('readArtifactByteWindow')
const READ_LINE_WINDOW = Symbol('readArtifactLineWindow')
const NEWLINE_BYTE = 0x0a
const NEWLINE_BUFFER = Buffer.from([NEWLINE_BYTE])

function assertFiniteRangeOption(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isFinite(value)) {
    throw new RangeError(`artifact read range "${name}" must be a finite number`)
  }
  return Math.floor(value)
}

export async function readArtifactBounded(
  store: ArtifactStore,
  id: string,
  meta: StoredArtifactMeta,
  requested: ReadRangeOptions
): Promise<BoundedArtifactRead | null> {
  const lineMode = requested.startLine !== undefined || requested.endLine !== undefined
  if (lineMode) {
    const startLine = Math.max(1, assertFiniteRangeOption('startLine', requested.startLine) ?? 1)
    const requestedEnd =
      assertFiniteRangeOption('endLine', requested.endLine) ??
      startLine + ARTIFACT_MAX_READ_LINES - 1
    if (requestedEnd < startLine) {
      const exists = await store.readRange(id, { startLine, endLine: requestedEnd })
      if (exists === null) return null
      return { content: '', range: { startLine, endLine: requestedEnd }, truncated: false }
    }
    const endLine = Math.min(requestedEnd, startLine + ARTIFACT_MAX_READ_LINES - 1)
    const maxBytes = Math.min(
      Math.max(0, assertFiniteRangeOption('maxBytes', requested.maxBytes) ?? ARTIFACT_MAX_READ_BYTES),
      ARTIFACT_MAX_READ_BYTES
    )
    const lineWindowStore = store as ArtifactStore & {
      [READ_LINE_WINDOW]?: (
        id: string,
        startLine: number,
        endLine: number,
        maxBytes: number
      ) => Promise<RawLineWindowResult | null>
    }
    if (typeof lineWindowStore[READ_LINE_WINDOW] === 'function') {
      const result = await lineWindowStore[READ_LINE_WINDOW](id, startLine, endLine, maxBytes)
      if (result === null) return null
      const range: ReadRangeOptions = { startLine, endLine: result.endLine }
      const hasMoreLines = result.endLine < meta.lineCount
      const truncated = result.byteTruncated || hasMoreLines
      const partialLine = result.nextOffset !== undefined
      return {
        content: result.content,
        range,
        truncated,
        ...(partialLine ? { nextOffset: result.nextOffset } : {}),
        ...(!partialLine && hasMoreLines ? { nextStartLine: result.endLine + 1 } : {})
      }
    }
    const rawContent = await store.readRange(id, { startLine, endLine, maxBytes })
    if (rawContent === null) return null
    const rawBuffer = Buffer.from(rawContent, 'utf8')
    let content = rawContent
    let actualEndLine = endLine
    let byteTruncated = false
    let partialLine = false
    if (rawBuffer.length > maxBytes) {
      byteTruncated = true
      const sliced = sliceLineWindowFromBuffer(rawBuffer, 1, endLine - startLine + 1, maxBytes)
      content = sliced.content
      actualEndLine = startLine + sliced.endLine - 1
      partialLine = sliced.nextOffset !== undefined
    } else if (rawContent.length > 0 && startLine <= meta.lineCount) {
      const expectedLines = Math.min(endLine, meta.lineCount) - startLine + 1
      const returnedLines = rawContent.split('\n').length
      if (returnedLines < expectedLines) {
        byteTruncated = true
        actualEndLine = startLine + returnedLines - 1
      }
    }
    const range: ReadRangeOptions = { startLine, endLine: actualEndLine }
    const hasMoreLines = actualEndLine < meta.lineCount
    const truncated = byteTruncated || hasMoreLines
    return {
      content,
      range,
      truncated,
      ...(!partialLine && hasMoreLines ? { nextStartLine: actualEndLine + 1 } : {})
    }
  }
  const offset = Math.max(0, assertFiniteRangeOption('offset', requested.offset) ?? 0)
  const requestedLen = assertFiniteRangeOption('length', requested.length) ?? ARTIFACT_MAX_READ_BYTES
  const length = Math.min(Math.max(0, requestedLen), ARTIFACT_MAX_READ_BYTES)
  const byteWindowStore = store as ArtifactStore & {
    [READ_BYTE_WINDOW]?: (
      id: string,
      offset: number,
      length: number
    ) => Promise<RawByteWindowResult | null>
  }
  let content: string
  let bytesConsumed: number
  if (typeof byteWindowStore[READ_BYTE_WINDOW] === 'function') {
    const result = await byteWindowStore[READ_BYTE_WINDOW](id, offset, length)
    if (result === null) return null
    content = result.content
    bytesConsumed = result.bytesConsumed
  } else {
    const raw = await store.readRange(id, { offset, length })
    if (raw === null) return null
    content = raw
    bytesConsumed = Math.min(length, Math.max(0, meta.byteSize - offset))
  }
  const range: ReadRangeOptions = { offset, length: bytesConsumed }
  const truncated = bytesConsumed > 0
    ? offset + bytesConsumed < meta.byteSize
    : length === 0 && offset < meta.byteSize
  return { content, range, truncated, ...(truncated ? { nextOffset: offset + bytesConsumed } : {}) }
}

function buildMeta(input: PutArtifactInput, id: string, nowIso: () => string): StoredArtifactMeta {
  const byteSize = Buffer.byteLength(input.content, 'utf8')
  const lineCount = input.content.length === 0 ? 0 : input.content.split('\n').length
  const linkedOwners = normalizeOwners(input.linkedOwners)
  return {
    id,
    byteSize,
    lineCount,
    ...(input.mimeType ? { mimeType: input.mimeType } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    origins: input.origin ? [input.origin] : [],
    originHistoryComplete: true,
    ...(linkedOwners.length > 0 ? { retention: 'linked' as const, linkedOwners } : {}),
    createdAt: nowIso()
  }
}

function mergeMeta(meta: StoredArtifactMeta, input: PutArtifactInput): StoredArtifactMeta {
  let next = meta
  if (input.origin && !next.origins?.includes(input.origin)) {
    next = {
      ...next,
      origins: [...(next.origins ?? [next.origin].filter(Boolean) as string[]), input.origin]
    }
  }
  // Never adopt a legacy/unlinked artifact into automatic retention merely
  // because identical content is later produced by a child result.
  if (next.retention === 'linked') {
    const incomingOwners = normalizeOwners(input.linkedOwners)
    if (incomingOwners.length === 0) {
      // A normal put is an unscoped retention claim. Promote the deduplicated
      // artifact to ordinary retention so releasing child owners cannot delete
      // content now referenced by an unrelated subsystem.
      const { retention: _retention, linkedOwners: _linkedOwners, ...unlinked } = next
      next = unlinked
    } else {
      const linkedOwners = normalizeOwners([
        ...(next.linkedOwners ?? []),
        ...incomingOwners
      ])
      if (linkedOwners.length !== (next.linkedOwners?.length ?? 0)) {
        next = { ...next, linkedOwners }
      }
    }
  }
  return next
}

function normalizeOwners(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))]
}

function sliceContent(content: string, options: ReadRangeOptions): string {
  if (options.startLine !== undefined || options.endLine !== undefined) {
    const start = Math.max(1, assertFiniteRangeOption('startLine', options.startLine) ?? 1)
    const end = assertFiniteRangeOption('endLine', options.endLine) ?? Number.MAX_SAFE_INTEGER
    const maxBytes = options.maxBytes !== undefined
      ? Math.max(0, assertFiniteRangeOption('maxBytes', options.maxBytes)!)
      : undefined
    return sliceLineWindowFromBuffer(Buffer.from(content, 'utf8'), start, end, maxBytes).content
  }
  if (options.offset !== undefined || options.length !== undefined) {
    const buffer = Buffer.from(content, 'utf8')
    const offset = Math.max(0, assertFiniteRangeOption('offset', options.offset) ?? 0)
    const rawLength = assertFiniteRangeOption('length', options.length)
    const length = rawLength !== undefined ? Math.max(0, rawLength) : Math.max(0, buffer.length - offset)
    const slice = buffer.subarray(offset, offset + length + 3)
    return decodeUtf8WindowWithBytes(slice, length, offset + slice.length >= buffer.length).content
  }
  return content
}

export class InMemoryArtifactStore implements ArtifactStore {
  private readonly contents = new Map<string, string>()
  private readonly metas = new Map<string, StoredArtifactMeta>()

  constructor(private readonly nowIso: () => string = () => new Date().toISOString()) {}

  async put(input: PutArtifactInput): Promise<PutArtifactResult> {
    const id = artifactId(input.content)
    const summary = summarizeForModel({
      content: input.content,
      maxInlineChars: input.maxInlineChars ?? DEFAULT_MAX_INLINE
    })
    const deduped = this.contents.has(id)
    if (!deduped) {
      this.contents.set(id, input.content)
      this.metas.set(id, buildMeta(input, id, this.nowIso))
    } else {
      const current = this.metas.get(id)!
      const next = mergeMeta(current, input)
      if (next !== current) this.metas.set(id, next)
    }
    return { meta: this.metas.get(id)!, summary, deduped }
  }

  async get(id: string): Promise<string | null> {
    return this.contents.get(id) ?? null
  }

  async delete(id: string): Promise<void> {
    this.contents.delete(id)
    this.metas.delete(id)
  }

  async releaseOwner(ownerId: string): Promise<{ released: number; deleted: number }> {
    return this.releaseOwners([ownerId])
  }

  async releaseOwners(ownerIds: readonly string[]): Promise<{ released: number; deleted: number }> {
    const owners = new Set(ownerIds.filter(Boolean))
    if (owners.size === 0) return { released: 0, deleted: 0 }
    let released = 0
    let deleted = 0
    for (const [id, current] of this.metas) {
      if (current.retention !== 'linked' || !current.linkedOwners?.length) continue
      const linkedOwners = current.linkedOwners.filter((owner) => !owners.has(owner))
      const matched = current.linkedOwners.length - linkedOwners.length
      if (matched === 0) continue
      released += matched
      if (linkedOwners.length === 0) {
        this.contents.delete(id)
        this.metas.delete(id)
        deleted += 1
      } else {
        this.metas.set(id, { ...current, linkedOwners })
      }
    }
    return { released, deleted }
  }

  async list(): Promise<StoredArtifactMeta[]> {
    return [...this.metas.values()].map((meta) => structuredClone(meta))
  }

  async readRange(id: string, options: ReadRangeOptions): Promise<string | null> {
    const content = this.contents.get(id)
    if (content === undefined) return null
    return sliceContent(content, options)
  }

  async [READ_BYTE_WINDOW](
    id: string,
    offset: number,
    length: number
  ): Promise<RawByteWindowResult | null> {
    const content = this.contents.get(id)
    if (content === undefined) return null
    const buffer = Buffer.from(content, 'utf8')
    const start = Math.max(0, Math.min(offset, buffer.length))
    const slice = buffer.subarray(start, start + length + 3)
    return decodeUtf8WindowWithBytes(slice, length, start + slice.length >= buffer.length)
  }

  async [READ_LINE_WINDOW](
    id: string,
    startLine: number,
    endLine: number,
    maxBytes: number
  ): Promise<RawLineWindowResult | null> {
    const content = this.contents.get(id)
    if (content === undefined) return null
    return sliceLineWindowFromBuffer(Buffer.from(content, 'utf8'), startLine, endLine, maxBytes)
  }

  async stat(id: string): Promise<StoredArtifactMeta | null> {
    return this.metas.get(id) ?? null
  }
}

export class FileArtifactStore implements ArtifactStore {
  private ready?: Promise<void>
  private writeQueue: Promise<unknown> = Promise.resolve()
  private linkedOwnersIndex: {
    byOwner: Map<string, Set<string>>
    byArtifact: Map<string, Set<string>>
  } | null = null

  constructor(
    private readonly dir: string,
    private readonly nowIso: () => string = () => new Date().toISOString(),
    private readonly limits: { maxTotalBytes?: number; maxArtifacts?: number } = {}
  ) {}

  private async ensureDir(): Promise<void> {
    if (!this.ready) {
      this.ready = mkdir(this.dir, { recursive: true, mode: 0o700 })
        .then(async () => { await applyPosixMode(this.dir, 0o700) })
    }
    return this.ready
  }

  private contentPath(id: string): string {
    return join(this.dir, `${id}.bin`)
  }

  private metaPath(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  async put(input: PutArtifactInput): Promise<PutArtifactResult> {
    await this.ensureDir()
    const id = artifactId(input.content)
    const summary = summarizeForModel({
      content: input.content,
      maxInlineChars: input.maxInlineChars ?? DEFAULT_MAX_INLINE
    })
    return this.enqueueWrite(async () => {
      let deduped = true
      try {
        await Promise.all([fsStat(this.contentPath(id)), fsStat(this.metaPath(id))])
      } catch {
        deduped = false
      }
      let meta: StoredArtifactMeta
      if (!deduped) {
        meta = buildMeta(input, id, this.nowIso)
        await this.enforceQuota(meta.byteSize)
        await atomicWriteFile(this.contentPath(id), input.content)
        await atomicWriteFile(this.metaPath(id), JSON.stringify(meta))
        this.indexArtifactMeta(meta)
      } else {
        const existingMeta = await this.stat(id)
        if (existingMeta) {
          const next = mergeMeta(existingMeta, input)
          meta = next
          if (next !== existingMeta) {
            await atomicWriteFile(this.metaPath(id), JSON.stringify(meta))
            this.indexArtifactMeta(meta)
          }
        } else {
          // Existing `.bin` had corrupt metadata: historical owners/origins are
          // unknown, so do not opt into linked retention or claim full history.
          const {
            retention: _retention,
            linkedOwners: _linkedOwners,
            originHistoryComplete: _originHistoryComplete,
            ...rebuilt
          } = buildMeta(input, id, this.nowIso)
          meta = rebuilt
          await atomicWriteFile(this.metaPath(id), JSON.stringify(meta))
          this.indexArtifactMeta(meta)
        }
      }
      return { meta, summary, deduped }
    })
  }

  async get(id: string): Promise<string | null> {
    if (!isValidArtifactId(id)) return null
    try {
      return await readFile(this.contentPath(id), 'utf8')
    } catch {
      return null
    }
  }

  async delete(id: string): Promise<void> {
    if (!isValidArtifactId(id)) throw new Error(`invalid artifact id: ${id}`)
    await this.enqueueWrite(async () => {
      await Promise.all([
        rm(this.contentPath(id), { force: true }),
        rm(this.metaPath(id), { force: true })
      ])
      this.removeArtifactFromOwnerIndex(id)
    })
  }

  async releaseOwner(ownerId: string): Promise<{ released: number; deleted: number }> {
    return this.releaseOwners([ownerId])
  }

  async releaseOwners(ownerIds: readonly string[]): Promise<{ released: number; deleted: number }> {
    const owners = new Set(ownerIds.filter(Boolean))
    if (owners.size === 0) return { released: 0, deleted: 0 }
    return this.enqueueWrite(async () => {
      const index = await this.ensureLinkedOwnersIndex()
      const candidateIds = new Set<string>()
      for (const ownerId of owners) {
        const ids = index.byOwner.get(ownerId)
        if (!ids) continue
        for (const id of ids) candidateIds.add(id)
      }
      if (candidateIds.size === 0) return { released: 0, deleted: 0 }
      let released = 0
      let deleted = 0
      for (const id of candidateIds) {
        const current = await this.stat(id)
        if (!current || current.retention !== 'linked' || !current.linkedOwners?.length) {
          this.removeArtifactFromOwnerIndex(id)
          continue
        }
        const linkedOwners = current.linkedOwners.filter((owner) => !owners.has(owner))
        const matched = current.linkedOwners.length - linkedOwners.length
        if (matched === 0) {
          this.indexArtifactMeta(current)
          continue
        }
        released += matched
        if (linkedOwners.length === 0) {
          await Promise.all([
            rm(this.contentPath(current.id), { force: true }),
            rm(this.metaPath(current.id), { force: true })
          ])
          this.removeArtifactFromOwnerIndex(current.id)
          deleted += 1
          continue
        }
        const updated: StoredArtifactMeta = { ...current, linkedOwners }
        await atomicWriteFile(this.metaPath(current.id), JSON.stringify(updated))
        this.indexArtifactMeta(updated)
      }
      return { released, deleted }
    })
  }

  async readRange(id: string, options: ReadRangeOptions): Promise<string | null> {
    if (!isValidArtifactId(id)) return null
    if (options.startLine !== undefined || options.endLine !== undefined) {
      const start = Math.max(1, assertFiniteRangeOption('startLine', options.startLine) ?? 1)
      const end = assertFiniteRangeOption('endLine', options.endLine) ?? Number.MAX_SAFE_INTEGER
      const maxBytes = options.maxBytes !== undefined
        ? Math.max(0, assertFiniteRangeOption('maxBytes', options.maxBytes)!)
        : undefined
      const result = await this.readLineRange(id, start, end, maxBytes)
      return result?.content ?? null
    }
    if (options.offset !== undefined || options.length !== undefined) {
      const offset = Math.max(0, assertFiniteRangeOption('offset', options.offset) ?? 0)
      const rawLength = assertFiniteRangeOption('length', options.length)
      const result = await this.readByteRange(id, offset, rawLength)
      return result?.content ?? null
    }
    return this.get(id)
  }

  async [READ_BYTE_WINDOW](
    id: string,
    offset: number,
    length: number
  ): Promise<RawByteWindowResult | null> {
    if (!isValidArtifactId(id)) return null
    return this.readByteRange(id, offset, length)
  }

  async [READ_LINE_WINDOW](
    id: string,
    startLine: number,
    endLine: number,
    maxBytes: number
  ): Promise<RawLineWindowResult | null> {
    if (!isValidArtifactId(id)) return null
    return this.readLineRange(id, startLine, endLine, maxBytes)
  }

  /** True seek read of a byte window — never loads the whole artifact. */
  private async readByteRange(
    id: string,
    offset: number,
    length?: number
  ): Promise<RawByteWindowResult | null> {
    let handle: import('node:fs/promises').FileHandle | undefined
    try {
      handle = await fsOpen(this.contentPath(id), 'r')
      const { size } = await handle.stat()
      const start = Math.max(0, Math.min(offset, size))
      const want = length !== undefined ? Math.max(0, length) : size - start
      const count = Math.min(want + 3, size - start)
      if (count <= 0) return { content: '', bytesConsumed: 0 }
      const buffer = Buffer.alloc(count)
      const { bytesRead } = await handle.read(buffer, 0, count, start)
      if (bytesRead <= 0) return { content: '', bytesConsumed: 0 }
      const slice = buffer.subarray(0, bytesRead)
      return decodeUtf8WindowWithBytes(slice, want, start + bytesRead >= size)
    } catch {
      return null
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  /**
   * Stream a 1-indexed inclusive line window, stopping once `endLine` or
   * `maxBytes` is reached — skipping earlier lines in O(1) memory without
   * decoding them so a huge single line can never OOM the process.
   */
  private async readLineRange(
    id: string,
    startLine?: number,
    endLine?: number,
    maxBytes?: number
  ): Promise<RawLineWindowResult | null> {
    const start = Math.max(1, startLine ?? 1)
    const end = endLine ?? Number.MAX_SAFE_INTEGER
    let handle: import('node:fs/promises').FileHandle | undefined
    try {
      handle = await fsOpen(this.contentPath(id), 'r')
    } catch {
      return null
    }
    try {
      if (start > end) return { content: '', endLine: end, byteTruncated: false }
      const collector = new LineWindowCollector(start, end, maxBytes)
      const chunk = Buffer.alloc(64 * 1_024)
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
        if (bytesRead === 0) break
        const done = collector.push(chunk.subarray(0, bytesRead))
        if (done) return done
      }
      return collector.finish()
    } catch {
      return null
    } finally {
      await handle.close().catch(() => undefined)
    }
  }

  async stat(id: string): Promise<StoredArtifactMeta | null> {
    if (!isValidArtifactId(id)) return null
    try {
      const parsed: unknown = JSON.parse(await readFile(this.metaPath(id), 'utf8'))
      return isValidStoredArtifactMeta(parsed, id) ? parsed : null
    } catch {
      return null
    }
  }

  async list(): Promise<StoredArtifactMeta[]> {
    await this.ensureDir()
    const entries = (await readdir(this.dir).catch(() => []))
      .filter((entry) => entry.endsWith('.json'))
    if (entries.length === 0) return []
    const metas: StoredArtifactMeta[] = []
    const concurrency = 32
    let nextIndex = 0
    await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, async () => {
      while (nextIndex < entries.length) {
        const entry = entries[nextIndex]!
        nextIndex += 1
        try {
          const meta: unknown = JSON.parse(await readFile(join(this.dir, entry), 'utf8'))
          if (isValidStoredArtifactMeta(meta)) metas.push(meta)
        } catch {
          // Ignore corrupt or concurrently removed metadata files.
        }
      }
    }))
    return metas
  }

  private async enforceQuota(incomingBytes: number): Promise<void> {
    const maxTotalBytes = this.limits.maxTotalBytes ?? 512 * 1024 * 1024
    const maxArtifacts = this.limits.maxArtifacts ?? 2_000
    if (incomingBytes > maxTotalBytes) throw new Error(`artifact exceeds ${maxTotalBytes} byte store quota`)
    const metas = await this.list()
    const totalBytes = metas.reduce((sum, meta) => sum + meta.byteSize, 0)
    if (totalBytes + incomingBytes > maxTotalBytes || metas.length + 1 > maxArtifacts) {
      throw new Error('artifact store quota exceeded; remove unneeded artifacts before retrying')
    }
  }

  private async ensureLinkedOwnersIndex(): Promise<{
    byOwner: Map<string, Set<string>>
    byArtifact: Map<string, Set<string>>
  }> {
    if (!this.linkedOwnersIndex) {
      this.linkedOwnersIndex = { byOwner: new Map(), byArtifact: new Map() }
      for (const meta of await this.list()) {
        this.indexArtifactMeta(meta)
      }
    }
    return this.linkedOwnersIndex
  }

  private indexArtifactMeta(meta: StoredArtifactMeta): void {
    if (!this.linkedOwnersIndex) return
    this.removeArtifactFromOwnerIndex(meta.id)
    if (meta.retention !== 'linked' || !meta.linkedOwners?.length) return
    const owners = new Set(meta.linkedOwners.filter(Boolean))
    if (owners.size === 0) return
    this.linkedOwnersIndex.byArtifact.set(meta.id, owners)
    for (const owner of owners) {
      let ids = this.linkedOwnersIndex.byOwner.get(owner)
      if (!ids) {
        ids = new Set()
        this.linkedOwnersIndex.byOwner.set(owner, ids)
      }
      ids.add(meta.id)
    }
  }

  private removeArtifactFromOwnerIndex(id: string): void {
    const index = this.linkedOwnersIndex
    if (!index) return
    const owners = index.byArtifact.get(id)
    if (!owners) return
    for (const owner of owners) {
      const ids = index.byOwner.get(owner)
      if (!ids) continue
      ids.delete(id)
      if (ids.size === 0) index.byOwner.delete(owner)
    }
    index.byArtifact.delete(id)
  }

  private async enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.writeQueue
    const run = previous.catch(() => undefined).then(operation)
    this.writeQueue = run.then(() => undefined, () => undefined)
    return run
  }
}

class LineWindowCollector {
  private lineNo = 1
  private fileOffset = 0
  private windowStartOffset = 0
  private windowStarted = false
  private readonly completedChunks: Buffer[] = []
  private completedBytes = 0
  private completedLineCount = 0
  private currentLineChunks: Buffer[] = []
  private currentLineBytes = 0

  constructor(
    private readonly start: number,
    private readonly end: number,
    private readonly maxBytes?: number
  ) {}

  push(chunk: Buffer): RawLineWindowResult | null {
    let pos = 0
    while (pos < chunk.length) {
      if (this.lineNo < this.start) {
        const nl = chunk.indexOf(NEWLINE_BYTE, pos)
        if (nl === -1) {
          this.fileOffset += chunk.length - pos
          return null
        }
        this.fileOffset += nl - pos + 1
        this.lineNo += 1
        pos = nl + 1
        continue
      }
      if (!this.windowStarted) {
        this.windowStarted = true
        this.windowStartOffset = this.fileOffset
      }
      const nl = chunk.indexOf(NEWLINE_BYTE, pos)
      const segEnd = nl === -1 ? chunk.length : nl
      const seg = chunk.subarray(pos, segEnd)
      const separatorBytes = this.completedLineCount > 0 ? 1 : 0
      if (
        this.maxBytes !== undefined &&
        this.completedBytes + separatorBytes + this.currentLineBytes + seg.length > this.maxBytes
      ) {
        if (this.completedLineCount > 0) {
          return {
            content: Buffer.concat(this.completedChunks, this.completedBytes).toString('utf8'),
            endLine: this.start + this.completedLineCount - 1,
            byteTruncated: true
          }
        }
        if (this.maxBytes === 0) {
          return {
            content: '',
            endLine: this.start,
            byteTruncated: true,
            nextOffset: this.windowStartOffset
          }
        }
        const firstByte = this.currentLineChunks[0]?.[0] ?? seg[0]
        const firstCharLimit = firstByte !== undefined
          ? Math.min(this.maxBytes + 3, Math.max(this.maxBytes, utf8CharByteLength(firstByte)))
          : this.maxBytes
        const take = Math.max(0, Math.min(seg.length, firstCharLimit - this.currentLineBytes))
        if (take > 0) {
          this.currentLineChunks.push(Buffer.from(seg.subarray(0, take)))
          this.currentLineBytes += take
        }
        if (take === seg.length && nl === -1) {
          this.fileOffset += chunk.length - pos
          return null
        }
        const reachedLineEnd = nl !== -1 && take === seg.length
        const raw = Buffer.concat(this.currentLineChunks, this.currentLineBytes)
        const decoded = decodeUtf8WindowWithBytes(raw, this.maxBytes, reachedLineEnd)
        if (reachedLineEnd && decoded.bytesConsumed === raw.length) {
          this.currentLineChunks = [raw]
          this.currentLineBytes = raw.length
          this.commitCurrentLine()
          this.fileOffset += nl - pos + 1
          this.lineNo += 1
          return {
            content: decoded.content,
            endLine: this.start,
            byteTruncated: this.lineNo <= this.end
          }
        }
        return {
          content: decoded.content,
          endLine: this.start,
          byteTruncated: true,
          nextOffset: this.windowStartOffset + decoded.bytesConsumed
        }
      }
      if (seg.length > 0) {
        this.currentLineChunks.push(Buffer.from(seg))
        this.currentLineBytes += seg.length
      }
      if (nl === -1) {
        this.fileOffset += chunk.length - pos
        return null
      }
      this.commitCurrentLine()
      this.fileOffset += nl - pos + 1
      this.lineNo += 1
      pos = nl + 1
      if (this.lineNo > this.end) {
        return {
          content: Buffer.concat(this.completedChunks, this.completedBytes).toString('utf8'),
          endLine: this.end,
          byteTruncated: false
        }
      }
    }
    return null
  }

  finish(): RawLineWindowResult {
    if (
      this.maxBytes !== undefined &&
      this.completedLineCount === 0 &&
      this.lineNo === this.start &&
      this.currentLineBytes > this.maxBytes
    ) {
      const raw = Buffer.concat(this.currentLineChunks, this.currentLineBytes)
      const decoded = decodeUtf8WindowWithBytes(raw, this.maxBytes, true)
      if (decoded.bytesConsumed < raw.length) {
        return {
          content: decoded.content,
          endLine: this.start,
          byteTruncated: true,
          nextOffset: this.windowStartOffset + decoded.bytesConsumed
        }
      }
      return {
        content: decoded.content,
        endLine: this.start,
        byteTruncated: false
      }
    }
    if (this.lineNo >= this.start && this.lineNo <= this.end && this.currentLineBytes > 0) {
      this.commitCurrentLine()
    }
    return {
      content: Buffer.concat(this.completedChunks, this.completedBytes).toString('utf8'),
      endLine: this.end,
      byteTruncated: false
    }
  }

  private commitCurrentLine(): void {
    if (this.completedLineCount > 0) {
      this.completedChunks.push(NEWLINE_BUFFER)
      this.completedBytes += 1
    }
    if (this.currentLineChunks.length > 0) {
      this.completedChunks.push(...this.currentLineChunks)
      this.completedBytes += this.currentLineBytes
      this.currentLineChunks = []
      this.currentLineBytes = 0
    }
    this.completedLineCount += 1
  }
}

function sliceLineWindowFromBuffer(
  buffer: Buffer,
  start: number,
  end: number,
  maxBytes?: number
): RawLineWindowResult {
  if (start > end) return { content: '', endLine: end, byteTruncated: false }
  const collector = new LineWindowCollector(start, end, maxBytes)
  return collector.push(buffer) ?? collector.finish()
}

function isValidStoredArtifactMeta(
  value: unknown,
  expectedId?: string
): value is StoredArtifactMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<StoredArtifactMeta>
  if (typeof candidate.id !== 'string' || !isValidArtifactId(candidate.id)) return false
  if (expectedId !== undefined && candidate.id !== expectedId) return false
  if (
    typeof candidate.byteSize !== 'number' ||
    !Number.isFinite(candidate.byteSize) ||
    candidate.byteSize < 0
  ) {
    return false
  }
  if (
    typeof candidate.lineCount !== 'number' ||
    !Number.isFinite(candidate.lineCount) ||
    candidate.lineCount < 0
  ) {
    return false
  }
  return true
}

function utf8CharByteLength(lead: number): number {
  if (lead >= 0xc2 && lead <= 0xdf) return 2
  if (lead >= 0xe0 && lead <= 0xef) return 3
  if (lead >= 0xf0 && lead <= 0xf4) return 4
  return 1
}

function pendingIncompleteUtf8TailBytes(bytes: Buffer): number {
  const maxCheck = Math.min(3, bytes.length)
  for (let tailLen = maxCheck; tailLen >= 1; tailLen -= 1) {
    const tail = bytes.subarray(bytes.length - tailLen)
    const lead = tail[0]!
    if (lead < 0x80 || (lead & 0xc0) === 0x80) continue
    const decoder = new StringDecoder('utf8')
    if (decoder.write(tail) === '') return tailLen
  }
  return 0
}

function decodeUtf8WindowWithBytes(
  buffer: Buffer,
  requestedBytes: number,
  atEof: boolean
): RawByteWindowResult {
  const boundedLen = Math.min(requestedBytes, buffer.length)
  if (boundedLen === 0) return { content: '', bytesConsumed: 0 }
  const bounded = buffer.subarray(0, boundedLen)
  const boundedAtEof = atEof && boundedLen === buffer.length
  const decoder = new StringDecoder('utf8')
  const text = boundedAtEof
    ? decoder.write(bounded) + decoder.end()
    : decoder.write(bounded)
  if (text.length > 0 || boundedAtEof) {
    const pending = boundedAtEof ? 0 : pendingIncompleteUtf8TailBytes(bounded)
    return { content: text, bytesConsumed: boundedLen - pending }
  }
  // Very small ranges can end before the first multibyte code point completes.
  // Include that one complete character so the cursor advances without losing
  // bytes or looping forever; the overrun is at most three bytes.
  const extendedLen = Math.min(requestedBytes + 3, buffer.length)
  const extended = buffer.subarray(0, extendedLen)
  const extendedAtEof = atEof && extendedLen === buffer.length
  const extendedDecoder = new StringDecoder('utf8')
  const extendedText = extendedAtEof
    ? extendedDecoder.write(extended) + extendedDecoder.end()
    : extendedDecoder.write(extended)
  const pending = extendedAtEof ? 0 : pendingIncompleteUtf8TailBytes(extended)
  const consumed = extendedLen - pending
  if (consumed > 0) return { content: extendedText, bytesConsumed: consumed }
  return { content: extendedText + extendedDecoder.end(), bytesConsumed: extendedLen }
}
