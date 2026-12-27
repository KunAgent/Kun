import { createHash } from 'node:crypto'
import { mkdir, open, readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { sanitizeMemoryDegradedReason } from '../adapters/hybrid/hybrid-memory-degraded-state.js'
import {
  MEMORY_FEEDBACK_SCHEMA_VERSION,
  MemoryFeedbackAggregate,
  MemoryFeedbackCheckpoint,
  MemoryFeedbackDiagnostics,
  MemoryFeedbackEvent,
  MemoryFeedbackProjection,
  type MemoryFeedbackAggregate as MemoryFeedbackAggregateValue,
  type MemoryFeedbackCheckpoint as MemoryFeedbackCheckpointValue,
  type MemoryFeedbackConfig,
  type MemoryFeedbackDiagnostics as MemoryFeedbackDiagnosticsValue,
  type MemoryFeedbackEvent as MemoryFeedbackEventValue
} from '../contracts/memory-feedback.js'
import { withMemoryMutation } from './memory-mutation-queue.js'

export type MemoryFeedbackAppendResult = 'appended' | 'replayed'

const MAX_RETRIEVED_EVENT_RECEIPTS = 10_000
const CHECKPOINT_RETRIEVED_RECEIPT_BUDGET_RATIO = 0.5

export type MemoryFeedbackStore = {
  ready(): Promise<void>
  append(event: MemoryFeedbackEventValue): Promise<MemoryFeedbackAppendResult>
  aggregate(memoryId: string): Promise<MemoryFeedbackAggregateValue | undefined>
  event(eventId: string): Promise<MemoryFeedbackEventValue | undefined>
  listAggregates(): Promise<MemoryFeedbackAggregateValue[]>
  diagnostics(): Promise<MemoryFeedbackDiagnosticsValue>
}

type FeedbackState = {
  identityHashes: Map<string, string>
  explicitEvents: Map<string, MemoryFeedbackEventValue>
  aggregates: Map<string, MemoryFeedbackAggregateValue>
  // segment -> byte length already consumed, including covered segments still
  // present on disk. Lets each operation verify nothing external changed
  // instead of reparsing the whole ledger.
  segmentBytes: Map<number, number>
  activeSegment: number
  coveredSegment: number
  checkpointAt?: string
  checkpointBytes: number
  checkpointMtimeMs: number
  storageBytes: number
  duplicateCount: number
  malformedCount: number
  degradedReason?: string
}

export class FileMemoryFeedbackStore implements MemoryFeedbackStore {
  private state: FeedbackState | undefined
  private lastFailure: string | undefined

  constructor(private readonly options: {
    dataDir: string
    config: MemoryFeedbackConfig | (() => MemoryFeedbackConfig)
    nowIso?: () => string
    appendLine?: (path: string, line: string) => Promise<void>
    writeProjection?: (path: string, contents: string) => Promise<void>
    writeCheckpoint?: (path: string, contents: string) => Promise<void>
    afterCheckpointWrite?: () => Promise<void>
  }) {}

  /** Read only the already-loaded projection. No I/O, no ranking boost for retrieval
   * alone or for task outcomes (they do not establish that a memory helped). */
  assessmentWeight(id: string, revision: number): number {
    const state = this.state
    if (!state || state.malformedCount || state.degradedReason || this.lastFailure) return 0
    const row = state.aggregates.get(id)
    const votes = row?.signalRevision === revision ? row.signals : undefined
    if (!votes) return 0
    const positive = (votes.used ?? 0) + 2 * (votes.helpful ?? 0)
    const negative = (votes.ignored ?? 0) + 3 * ((votes.contradicted ?? 0) + (votes.stale ?? 0))
    return 0.04 * (positive - negative) / (2 + positive + negative)
  }

  async ready(): Promise<void> {
    await this.withMutation(async () => {
      try {
        const state = await this.load()
        await this.persistProjection(state)
        await this.removeCoveredSegments(state)
        this.lastFailure = undefined
      } catch (error) {
        this.state = undefined
        this.lastFailure = feedbackFailure('feedback rebuild failed', error)
        throw error
      }
    })
  }

  async append(raw: MemoryFeedbackEventValue): Promise<MemoryFeedbackAppendResult> {
    const event = MemoryFeedbackEvent.parse(raw)
    return this.withMutation(async () => {
      try {
        const state = await this.load()
        if (state.malformedCount > 0) throw new Error('memory feedback ledger must be repaired before appending')
        const payloadHash = eventHash(event)
        const existingHash = state.identityHashes.get(event.id)
        if (existingHash) {
          if (existingHash !== payloadHash) throw new Error(`memory feedback event id conflict: ${event.id}`)
          // An identical replay changes nothing; only rewrite the projection
          // when it is missing instead of on every retried append.
          if (await fileBytes(this.projectionPath()) === 0) await this.persistProjection(state)
          this.lastFailure = undefined
          return 'replayed'
        }

        const line = `${JSON.stringify(event)}\n`
        await this.ensureCapacity(state, Buffer.byteLength(line))
        await this.appendEvent(state, line)
        applyEvent(state, event, payloadHash)
        if (await this.activeSegmentBytes(state) >= this.config().maxSegmentBytes) {
          await this.compact(state)
        }
        await this.persistProjection(state)
        this.lastFailure = undefined
        return 'appended'
      } catch (error) {
        this.state = undefined
        this.lastFailure = feedbackFailure('feedback append failed', error)
        throw error
      }
    })
  }

  async aggregate(memoryId: string): Promise<MemoryFeedbackAggregateValue | undefined> {
    return this.withMutation(async () => {
      const aggregate = (await this.load()).aggregates.get(memoryId)
      return aggregate ? MemoryFeedbackAggregate.parse(aggregate) : undefined
    })
  }

  async event(eventId: string): Promise<MemoryFeedbackEventValue | undefined> {
    return this.withMutation(async () => {
      const event = (await this.load()).explicitEvents.get(eventId)
      return event ? MemoryFeedbackEvent.parse(event) : undefined
    })
  }

  async listAggregates(): Promise<MemoryFeedbackAggregateValue[]> {
    return this.withMutation(async () => sortedAggregates((await this.load()).aggregates))
  }

  async diagnostics(): Promise<MemoryFeedbackDiagnosticsValue> {
    return this.withMutation(async () => {
      try {
        const state = await this.load()
        const reason = this.lastFailure ?? state.degradedReason
        return MemoryFeedbackDiagnostics.parse({
          enabled: this.config().enabled,
          state: reason ? 'degraded' : this.config().enabled ? 'ready' : 'disabled',
          projection: reason ? 'degraded' : 'ready',
          eventCount: state.identityHashes.size,
          aggregateCount: state.aggregates.size,
          duplicateCount: state.duplicateCount,
          malformedCount: state.malformedCount,
          ...(state.checkpointAt ? { lastCheckpointAt: state.checkpointAt } : {}),
          ...(reason ? { degradedReason: reason } : {})
        })
      } catch (error) {
        const reason = this.lastFailure ?? feedbackFailure('feedback rebuild failed', error)
        this.lastFailure = reason
        return MemoryFeedbackDiagnostics.parse({
          enabled: this.config().enabled,
          state: 'degraded',
          projection: 'degraded',
          eventCount: 0,
          aggregateCount: 0,
          duplicateCount: 0,
          malformedCount: 0,
          degradedReason: reason
        })
      }
    })
  }

  private async load(): Promise<FeedbackState> {
    if (this.state && await this.stateIsCurrent(this.state)) return this.state
    this.state = undefined
    const state = emptyState()
    const checkpoint = await this.readCheckpoint()
    if (checkpoint) applyCheckpoint(state, checkpoint)
    const checkpointStat = await statSafe(this.checkpointPath())
    state.checkpointBytes = checkpointStat?.size ?? 0
    state.checkpointMtimeMs = checkpointStat?.mtimeMs ?? -1
    state.storageBytes = state.checkpointBytes

    await mkdir(this.rootPath(), { recursive: true, mode: 0o700 })
    const entries = await readdir(this.rootPath())
    const newestSegment = Math.max(0, ...segmentNumbers(entries))
    for (const entry of entries.sort((left, right) => left.localeCompare(right))) {
      const segment = segmentNumber(entry)
      if (segment === undefined) continue
      const path = join(this.rootPath(), entry)
      const bytes = await fileBytes(path)
      state.segmentBytes.set(segment, bytes)
      state.storageBytes += bytes
      if (segment <= state.coveredSegment) continue
      parseSegment(await readFile(path, 'utf8'), state, segment === newestSegment)
      state.activeSegment = Math.max(state.activeSegment, segment)
    }
    state.activeSegment = Math.max(state.activeSegment, state.coveredSegment + 1)
    this.state = state
    return state
  }

  // A cheap freshness proof for the cached state: the checkpoint and every
  // uncovered segment must still exist at their previously consumed sizes.
  // Any external append, compaction, or repair falls back to a full reload.
  private async stateIsCurrent(state: FeedbackState): Promise<boolean> {
    const checkpointStat = await statSafe(this.checkpointPath())
    if ((checkpointStat?.size ?? 0) !== state.checkpointBytes) return false
    if ((checkpointStat?.mtimeMs ?? -1) !== state.checkpointMtimeMs) return false
    let entries: string[]
    try {
      entries = await readdir(this.rootPath())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    const seen = new Set<number>()
    for (const entry of entries) {
      const segment = segmentNumber(entry)
      if (segment === undefined || segment <= state.coveredSegment) continue
      seen.add(segment)
      if (await fileBytes(join(this.rootPath(), entry)) !== state.segmentBytes.get(segment)) return false
    }
    for (const segment of state.segmentBytes.keys()) {
      if (segment > state.coveredSegment && !seen.has(segment)) return false
    }
    return true
  }

  private async readCheckpoint(): Promise<MemoryFeedbackCheckpointValue | undefined> {
    try {
      return MemoryFeedbackCheckpoint.parse(JSON.parse(await readFile(this.checkpointPath(), 'utf8')) as unknown)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error('memory feedback checkpoint is invalid', { cause: error })
    }
  }

  private async ensureCapacity(state: FeedbackState, lineBytes: number): Promise<void> {
    if (state.storageBytes + lineBytes <= this.config().maxTotalBytes) return
    await this.compact(state, lineBytes)
    if (state.storageBytes + lineBytes > this.config().maxTotalBytes) {
      throw new Error('memory feedback storage capacity reached')
    }
  }

  private async appendEvent(state: FeedbackState, line: string): Promise<void> {
    const path = this.segmentPath(state.activeSegment)
    await mkdir(this.rootPath(), { recursive: true, mode: 0o700 })
    if (this.options.appendLine) {
      await this.options.appendLine(path, line)
    } else {
      const handle = await open(path, 'a', 0o600)
      try {
        await handle.writeFile(line, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
    const lineBytes = Buffer.byteLength(line)
    state.segmentBytes.set(state.activeSegment, (state.segmentBytes.get(state.activeSegment) ?? 0) + lineBytes)
    state.storageBytes += lineBytes
  }

  private async compact(state: FeedbackState, reserveBytes = 0): Promise<void> {
    if (state.identityHashes.size === 0 && state.aggregates.size === 0) return
    const coveredSegment = state.activeSegment
    const createdAt = this.now()
    const maxTotalBytes = this.config().maxTotalBytes
    const explicitEvents = [...state.explicitEvents.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
    const aggregates = sortedAggregates(state.aggregates)
    const explicitReceipts: Array<{ id: string; payloadHash: string }> = []
    const retrievedReceipts: Array<{ id: string; payloadHash: string }> = []
    for (const [id, payloadHash] of state.identityHashes.entries()) {
      if (state.explicitEvents.has(id)) explicitReceipts.push({ id, payloadHash })
      else retrievedReceipts.push({ id, payloadHash })
    }
    explicitReceipts.sort((left, right) => left.id.localeCompare(right.id))
    const recentRetrieved = retrievedReceipts.length > MAX_RETRIEVED_EVENT_RECEIPTS
      ? retrievedReceipts.slice(-MAX_RETRIEVED_EVENT_RECEIPTS)
      : retrievedReceipts

    const serializeCheckpoint = (
      eventReceipts: Array<{ id: string; payloadHash: string }>
    ): string => {
      const checkpoint = MemoryFeedbackCheckpoint.parse({
        schemaVersion: MEMORY_FEEDBACK_SCHEMA_VERSION,
        createdAt,
        coveredSegment,
        eventReceipts,
        explicitEvents,
        aggregates
      })
      return `${JSON.stringify(checkpoint)}\n`
    }

    const baseContents = serializeCheckpoint(explicitReceipts)
    const baseBytes = Buffer.byteLength(baseContents)
    if (baseBytes > maxTotalBytes) {
      throw new Error('memory feedback checkpoint exceeds storage capacity')
    }

    const hardBudget = Math.max(0, maxTotalBytes - Math.max(0, reserveBytes))
    const targetBytes = Math.min(
      hardBudget,
      Math.floor(maxTotalBytes * CHECKPOINT_RETRIEVED_RECEIPT_BUDGET_RATIO)
    )
    const availableForRetrieved = Math.max(0, targetBytes - baseBytes)
    const keptRetrievedReversed: Array<{ id: string; payloadHash: string }> = []
    let usedRetrievedBytes = 0
    for (let index = recentRetrieved.length - 1; index >= 0; index -= 1) {
      const receipt = recentRetrieved[index]!
      const needsComma = explicitReceipts.length > 0 || keptRetrievedReversed.length > 0
      const entryBytes = Buffer.byteLength(JSON.stringify(receipt)) + (needsComma ? 1 : 0)
      if (usedRetrievedBytes + entryBytes > availableForRetrieved) break
      keptRetrievedReversed.push(receipt)
      usedRetrievedBytes += entryBytes
    }
    const keptRetrieved = keptRetrievedReversed.reverse()
    let eventReceipts = [...explicitReceipts, ...keptRetrieved]
    let contents = keptRetrieved.length === 0 ? baseContents : serializeCheckpoint(eventReceipts)
    let checkpointBytes = Buffer.byteLength(contents)
    while (checkpointBytes > maxTotalBytes && keptRetrieved.length > 0) {
      keptRetrieved.shift()
      eventReceipts = [...explicitReceipts, ...keptRetrieved]
      contents = serializeCheckpoint(eventReceipts)
      checkpointBytes = Buffer.byteLength(contents)
    }
    if (checkpointBytes > maxTotalBytes) {
      throw new Error('memory feedback checkpoint exceeds storage capacity')
    }
    if (this.options.writeCheckpoint) {
      await this.options.writeCheckpoint(this.checkpointPath(), contents)
    } else {
      await atomicWriteFile(this.checkpointPath(), contents, {
        durable: true,
        allowDirectWriteFallback: false
      })
    }
    await this.options.afterCheckpointWrite?.()
    if (eventReceipts.length !== state.identityHashes.size) {
      state.identityHashes = new Map(
        eventReceipts.map((receipt) => [receipt.id, receipt.payloadHash] as const)
      )
    }
    state.coveredSegment = coveredSegment
    state.checkpointAt = createdAt
    state.activeSegment = coveredSegment + 1
    const checkpointStat = await statSafe(this.checkpointPath())
    state.checkpointBytes = checkpointStat?.size ?? checkpointBytes
    state.checkpointMtimeMs = checkpointStat?.mtimeMs ?? -1
    await this.removeCoveredSegments(state)
    state.storageBytes = state.checkpointBytes + await this.uncoveredSegmentBytes(state)
  }

  private async removeCoveredSegments(state: FeedbackState): Promise<void> {
    for (const [segment, bytes] of [...state.segmentBytes.entries()]) {
      if (segment > state.coveredSegment) continue
      await rm(this.segmentPath(segment), { force: true })
      state.storageBytes = Math.max(0, state.storageBytes - bytes)
      state.segmentBytes.delete(segment)
    }
  }

  private async uncoveredSegmentBytes(state: FeedbackState): Promise<number> {
    let bytes = 0
    for (const segment of state.segmentBytes.keys()) {
      if (segment > state.coveredSegment) bytes += await fileBytes(this.segmentPath(segment))
    }
    return bytes
  }

  private async activeSegmentBytes(state: FeedbackState): Promise<number> {
    return fileBytes(this.segmentPath(state.activeSegment))
  }

  private async persistProjection(state: FeedbackState): Promise<void> {
    const projection = MemoryFeedbackProjection.parse({
      schemaVersion: MEMORY_FEEDBACK_SCHEMA_VERSION,
      eventCount: state.identityHashes.size,
      aggregates: sortedAggregates(state.aggregates)
    })
    const contents = `${JSON.stringify(projection, null, 2)}\n`
    if (this.options.writeProjection) return this.options.writeProjection(this.projectionPath(), contents)
    await atomicWriteFile(this.projectionPath(), contents, {
      durable: true,
      allowDirectWriteFallback: false
    })
  }

  private rootPath(): string { return join(this.options.dataDir, 'memory-feedback') }
  private checkpointPath(): string { return join(this.rootPath(), 'checkpoint.json') }
  private projectionPath(): string { return join(this.rootPath(), 'aggregates.json') }
  private segmentPath(segment: number): string {
    return join(this.rootPath(), `events-${String(segment).padStart(6, '0')}.jsonl`)
  }
  private config(): MemoryFeedbackConfig {
    return typeof this.options.config === 'function' ? this.options.config() : this.options.config
  }
  private now(): string { return this.options.nowIso?.() ?? new Date().toISOString() }
  private withMutation<T>(operation: () => Promise<T>): Promise<T> {
    return withMemoryMutation(this.rootPath(), operation)
  }
}

function applyCheckpoint(state: FeedbackState, checkpoint: MemoryFeedbackCheckpointValue): void {
  state.coveredSegment = checkpoint.coveredSegment
  state.checkpointAt = checkpoint.createdAt
  state.activeSegment = checkpoint.coveredSegment + 1
  for (const receipt of checkpoint.eventReceipts) state.identityHashes.set(receipt.id, receipt.payloadHash)
  for (const event of checkpoint.explicitEvents) state.explicitEvents.set(event.id, event)
  for (const aggregate of checkpoint.aggregates) state.aggregates.set(aggregate.memoryId, aggregate)
}

function parseSegment(text: string, state: FeedbackState, tolerateMalformedTail: boolean): void {
  const lines = text.split(/\r?\n/u)
  if (lines.at(-1) === '') lines.pop()
  for (let index = 0; index < lines.length; index += 1) {
    let event: MemoryFeedbackEventValue
    try {
      event = MemoryFeedbackEvent.parse(JSON.parse(lines[index]!) as unknown)
    } catch (error) {
      if (tolerateMalformedTail && index === lines.length - 1) {
        state.malformedCount += 1
        state.degradedReason = 'feedback ledger has a malformed final event'
        break
      }
      throw new Error('memory feedback ledger contains malformed interior data', { cause: error })
    }
    const hash = eventHash(event)
    const existingHash = state.identityHashes.get(event.id)
    if (existingHash) {
      if (existingHash !== hash) throw new Error(`memory feedback ledger contains conflicting event id: ${event.id}`)
      state.duplicateCount += 1
      continue
    }
    applyEvent(state, event, hash)
  }
}

function applyEvent(state: FeedbackState, event: MemoryFeedbackEventValue, payloadHash: string): void {
  state.identityHashes.set(event.id, payloadHash)
  if (event.kind !== 'retrieved') state.explicitEvents.set(event.id, event)
  const current = state.aggregates.get(event.memoryId) ?? MemoryFeedbackAggregate.parse({
    schemaVersion: MEMORY_FEEDBACK_SCHEMA_VERSION,
    memoryId: event.memoryId,
    retrievalCount: 0,
    confirmationCount: 0,
    correctionCount: 0
  })
  const signals = event.kind === 'assessed' && current.signalRevision === event.revision ? current.signals : undefined
  state.aggregates.set(event.memoryId, MemoryFeedbackAggregate.parse({
    ...current,
    ...(event.kind === 'assessed' && event.revision >= (current.signalRevision ?? 0) ? {
      signalRevision: event.revision,
      signals: { ...signals, [event.signal]: (signals?.[event.signal] ?? 0) + 1 }
    } : {}),
    ...(event.kind === 'retrieved' ? {
      retrievalCount: current.retrievalCount + 1,
      lastRetrievedAt: laterTimestamp(current.lastRetrievedAt, event.occurredAt)
    } : {}),
    ...(event.kind === 'confirmed' ? {
      confirmationCount: current.confirmationCount + 1,
      lastConfirmedAt: laterTimestamp(current.lastConfirmedAt, event.occurredAt)
    } : {}),
    ...(event.kind === 'corrected' ? {
      correctionCount: current.correctionCount + 1,
      lastCorrectedAt: laterTimestamp(current.lastCorrectedAt, event.occurredAt)
    } : {})
  }))
}

function emptyState(): FeedbackState {
  return {
    identityHashes: new Map(), explicitEvents: new Map(), aggregates: new Map(), segmentBytes: new Map(),
    activeSegment: 1, coveredSegment: 0, checkpointBytes: 0, checkpointMtimeMs: -1,
    storageBytes: 0, duplicateCount: 0, malformedCount: 0
  }
}

function sortedAggregates(aggregates: ReadonlyMap<string, MemoryFeedbackAggregateValue>): MemoryFeedbackAggregateValue[] {
  return [...aggregates.values()]
    .sort((left, right) => left.memoryId.localeCompare(right.memoryId))
    .map((aggregate) => MemoryFeedbackAggregate.parse(aggregate))
}

function segmentNumbers(entries: readonly string[]): number[] {
  return entries.flatMap((entry) => {
    const value = segmentNumber(entry)
    return value === undefined ? [] : [value]
  })
}

function segmentNumber(entry: string): number | undefined {
  const match = /^events-([0-9]{6})\.jsonl$/u.exec(entry)
  return match ? Number(match[1]) : undefined
}

async function fileBytes(path: string): Promise<number> {
  return (await statSafe(path))?.size ?? 0
}

async function statSafe(path: string): Promise<{ size: number; mtimeMs: number } | undefined> {
  try {
    const result = await stat(path)
    return { size: result.size, mtimeMs: result.mtimeMs }
  } catch {
    return undefined
  }
}

function eventHash(event: MemoryFeedbackEventValue): string {
  return createHash('sha256').update(JSON.stringify(event)).digest('hex')
}

function laterTimestamp(current: string | undefined, next: string): string {
  return !current || next > current ? next : current
}

function feedbackFailure(action: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return sanitizeMemoryFeedbackReason(`${action}: ${message}`)
}

export function sanitizeMemoryFeedbackReason(value: string): string {
  const withoutPayloads = value.replace(
    /\b(content|query)\s*[=:]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
    '$1=[redacted]'
  )
  return sanitizeMemoryDegradedReason(withoutPayloads)
}
