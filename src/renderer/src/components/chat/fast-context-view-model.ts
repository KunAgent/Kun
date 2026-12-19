import type { FastContextStep } from '../../agent/fast-context-steps'
import type { FastContextEvidencePack } from './subagent-call-card-support'

export type FastContextBatchOpStatus = FastContextStep['status']

export type FastContextBatchOp = {
  id: string
  kind: 'grep' | 'glob' | 'read' | 'list' | 'search'
  status: FastContextBatchOpStatus
  target: string
  fullTarget?: string
  scope?: string
  include?: string
  lines?: [number, number]
  taskIndexes: number[]
  matchCount?: number
  evidenceId?: string
  truncated?: boolean
  durationMs?: number
  errorCode?: string
}

export type FastContextBatch = {
  round: number
  state: 'running' | 'done' | 'failed'
  ops: FastContextBatchOp[]
}

export type FastContextMetricsSummary = {
  totalOps: number
  completedOps: number
  bytesScanned?: number
  elapsedMs?: number
}

export type FastContextLiveBatchData = {
  batches: FastContextBatch[]
  metrics: FastContextMetricsSummary
}

export type NormalizedEvidenceItem = {
  key: string
  id?: string
  path: string
  fileName: string
  directory?: string
  parentHint?: string
  ranges: Array<[number, number]>
  rangesLabel: string
  excerpt?: string
  reason?: string
  taskIndexes: number[]
}

export type NormalizedEvidenceTask = {
  index: number
  title: string
  query: string
  conclusion?: string
  evidence: NormalizedEvidenceItem[]
  uncertainties: string[]
}

export type ParsedFastContextOutput = {
  kind: 'structured' | 'summary-only' | 'fallback'
  quality: 'complete' | 'partial'
  tasks: NormalizedEvidenceTask[]
  evidence: NormalizedEvidenceItem[]
  evidenceCount: number
  droppedCount: number
  truncated: boolean
  summary?: string
  query?: string
  error?: string
  missing: string[]
  rawFallback?: string
  duplicateFileNames: ReadonlySet<string>
}

const MAX_RAW_CHARS = 16 * 1024

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function text(value: unknown, max = 1024): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function lineText(value: unknown, max = 512): string | undefined {
  const valueStr = text(value, max)
  return valueStr ? valueStr.replace(/[\r\n\t]+/g, ' ').trim() || undefined : undefined
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function nonnegNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function boundRaw(value: string): string {
  return value.length <= MAX_RAW_CHARS ? value : `${value.slice(0, MAX_RAW_CHARS - 12)}\n[truncated]`
}

function unwrapPayloadObject(raw: Record<string, unknown>): Record<string, unknown> {
  const unwrapRateLimit = (candidate: Record<string, unknown>): Record<string, unknown> => {
    if (candidate.code !== 'rate_limited' || candidate.rate_limited !== true) return candidate
    const original = record(candidate.original)
    return original && (original.childId !== undefined || original.evidencePack !== undefined || original.evidence !== undefined || original.launcher !== undefined)
      ? original
      : candidate
  }
  const direct = unwrapRateLimit(raw)
  if (
    direct.evidencePack !== undefined ||
    direct.evidence !== undefined ||
    direct.version === '1' ||
    direct.version === 1 ||
    direct.childId !== undefined
  ) {
    return direct
  }
  if (Array.isArray(direct.content)) {
    for (const entry of direct.content) {
      const entryText = text(record(entry)?.text, 256 * 1024)
      if (!entryText || !entryText.startsWith('{')) continue
      try {
        const parsed = record(JSON.parse(entryText))
        if (parsed) return unwrapRateLimit(parsed)
      } catch {
        // Non-JSON MCP text content falls through to raw fallback.
      }
    }
  }
  return direct
}

export function splitEvidencePath(rawPath: string): {
  fileName: string
  directory?: string
  parentHint?: string
} {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '')
  const slash = normalized.lastIndexOf('/')
  if (slash < 0) return { fileName: normalized || rawPath }
  const fileName = normalized.slice(slash + 1) || normalized
  const directory = normalized.slice(0, slash) || '/'
  const parts = directory.split('/').filter(Boolean)
  const parentHint = parts.length > 0 ? parts[parts.length - 1] : undefined
  return { fileName, directory, parentHint }
}

function normalizePathKey(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').trim()
}

/** A file may contribute several independent evidence rows, even across tasks. */
export function countFastContextFiles(items: readonly NormalizedEvidenceItem[]): number {
  return new Set(items.map((item) => normalizePathKey(item.path))).size
}

function parseRanges(item: Record<string, unknown>): Array<[number, number]> | undefined {
  if (Array.isArray(item.ranges)) {
    const valid: Array<[number, number]> = []
    for (const entry of item.ranges) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [start, end] = entry
      if (positiveInt(start) && positiveInt(end) && end >= start) {
        valid.push([start, end])
      }
    }
    if (valid.length === 0) return undefined
    return mergeSortedRanges(valid).slice(0, 12)
  }
  const start = item.startLine ?? item.start_line ?? item.line
  const end = item.endLine ?? item.end_line ?? start
  if (positiveInt(start) && positiveInt(end) && end >= start) {
    return [[start, end]]
  }
  return undefined
}

function mergeSortedRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = []
  for (const [start, end] of sorted) {
    const prev = merged[merged.length - 1]
    if (!prev || start > prev[1] + 1) {
      merged.push([start, end])
    } else if (end > prev[1]) {
      prev[1] = end
    }
  }
  return merged
}

export function formatLineRanges(ranges: ReadonlyArray<[number, number]>): string {
  return ranges.map(([start, end]) => (start === end ? `${start}` : `${start}-${end}`)).join(', ')
}

function parseEvidenceEntry(
  raw: unknown,
  taskIndex: number | undefined
): NormalizedEvidenceItem | undefined {
  const item = record(raw)
  if (!item) return undefined
  const path = lineText(item.path ?? item.filePath ?? item.file, 600)
  const ranges = parseRanges(item)
  if (!path || !ranges) return undefined
  const rangesLabel = formatLineRanges(ranges)
  const key = `${normalizePathKey(path)}:${ranges.map(([s, e]) => `${s}-${e}`).join(',')}`
  const { fileName, directory, parentHint } = splitEvidencePath(path)
  const excerpt = text(item.excerpt ?? item.snippet ?? item.content, 2_000)
  const reason = lineText(item.reason ?? item.note, 500)
  const id = lineText(item.id ?? item.evidenceId ?? item.evidence_id, 64)
  return {
    key,
    ...(id ? { id } : {}),
    path,
    fileName,
    ...(directory ? { directory } : {}),
    ...(parentHint ? { parentHint } : {}),
    ranges,
    rangesLabel,
    ...(excerpt ? { excerpt } : {}),
    ...(reason ? { reason } : {}),
    taskIndexes: taskIndex !== undefined ? [taskIndex] : []
  }
}

function dedupeEvidenceInto(
  target: Map<string, NormalizedEvidenceItem>,
  entries: readonly NormalizedEvidenceItem[]
): NormalizedEvidenceItem[] {
  const localSeen = new Set<string>()
  const local: NormalizedEvidenceItem[] = []
  for (const entry of entries) {
    const existing = target.get(entry.key)
    if (existing) {
      if (!existing.reason && entry.reason) existing.reason = entry.reason
      if (!existing.excerpt && entry.excerpt) existing.excerpt = entry.excerpt
      if (!existing.id && entry.id) existing.id = entry.id
      for (const idx of entry.taskIndexes) {
        if (!existing.taskIndexes.includes(idx)) existing.taskIndexes.push(idx)
      }
      if (!localSeen.has(existing.key)) {
        localSeen.add(existing.key)
        local.push(existing)
      }
      continue
    }
    const copy: NormalizedEvidenceItem = { ...entry, taskIndexes: [...entry.taskIndexes] }
    target.set(copy.key, copy)
    localSeen.add(copy.key)
    local.push(copy)
  }
  return local
}

function findDuplicateFileNames(items: readonly NormalizedEvidenceItem[]): Set<string> {
  const dirsByName = new Map<string, Set<string>>()
  for (const item of items) {
    const dirs = dirsByName.get(item.fileName) ?? new Set<string>()
    dirs.add(item.directory ?? '')
    dirsByName.set(item.fileName, dirs)
  }
  const dupes = new Set<string>()
  for (const [name, dirs] of dirsByName.entries()) {
    if (dirs.size > 1) dupes.add(name)
  }
  return dupes
}

function uniqueStrings(values: readonly unknown[], limit = 12, maxLen = 360): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const entry = lineText(value, maxLen)
    if (!entry || seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
    if (out.length >= limit) break
  }
  return out
}

function isInputOnlyObject(obj: Record<string, unknown>): boolean {
  return (
    (obj.rawInput !== undefined || obj.arguments !== undefined || obj.tasks !== undefined) &&
    obj.output === undefined &&
    obj.content === undefined &&
    obj.text === undefined &&
    obj.status === undefined &&
    obj.error === undefined &&
    obj.evidencePack === undefined &&
    obj.evidence === undefined
  )
}

/**
 * Defensively validates and deduplicates Fast Context output (both Kun's
 * `evidencePack` v1 contract and flat `version: "1"` evidence payloads).
 * Discarding malformed entries, detecting truncation, or carrying `missing[]`
 * / `uncertainties[]` automatically downgrades `quality` to `'partial'`.
 */
export function parseFastContextOutput(input: {
  detail?: string
  pack?: FastContextEvidencePack
  summary?: string
  error?: string
  rawFallback?: string
}): ParsedFastContextOutput {
  const summaryFallback = text(input.summary, 16_000)
  const errorFallback = lineText(input.error, 400)
  const trimmedDetail = input.detail?.trim() ?? ''

  let parsedObj: Record<string, unknown> | undefined
  let malformedJson = false
  if (trimmedDetail) {
    try {
      const raw = record(JSON.parse(trimmedDetail))
      if (raw) parsedObj = unwrapPayloadObject(raw)
      else malformedJson = true
    } catch {
      malformedJson = true
    }
  }

  const coverage = record(parsedObj?.coverage)
  const rawPack = record(parsedObj?.evidencePack)
  const topMissing = Array.isArray(parsedObj?.missing) ? parsedObj.missing : []
  const topError = lineText(parsedObj?.error, 400) ?? errorFallback
  const topSummary = text(parsedObj?.summary, 16_000) ?? summaryFallback
  const topQuery = lineText(parsedObj?.query, 800)

  if (rawPack && (rawPack.version === 1 || rawPack.version === '1') && Array.isArray(rawPack.tasks) && rawPack.tasks.length > 0) {
    const globalEvidence = new Map<string, NormalizedEvidenceItem>()
    const tasks: NormalizedEvidenceTask[] = []
    const seenTaskIndexes = new Set<number>()
    let droppedCount = 0
    for (const [position, rawTask] of rawPack.tasks.slice(0, 4).entries()) {
      const task = record(rawTask)
      const index = task && Number.isInteger(task.index) && (task.index as number) >= 0 && (task.index as number) <= 3
        ? (task.index as number)
        : position
      const title = lineText(task?.title, 160)
      const query = lineText(task?.query, 800) ?? title
      if (!task || !title || !query || seenTaskIndexes.has(index)) {
        droppedCount += 1
        continue
      }
      seenTaskIndexes.add(index)
      const parsedEntries: NormalizedEvidenceItem[] = []
      if (Array.isArray(task.evidence)) {
        for (const rawEv of task.evidence.slice(0, 30)) {
          const parsed = parseEvidenceEntry(rawEv, index)
          if (parsed) parsedEntries.push(parsed)
          else droppedCount += 1
        }
      } else if (task.evidence !== undefined) {
        droppedCount += 1
      }
      tasks.push({
        index,
        title,
        query,
        ...(text(task.conclusion, 1_600) ? { conclusion: text(task.conclusion, 1_600) } : {}),
        evidence: dedupeEvidenceInto(globalEvidence, parsedEntries),
        uncertainties: Array.isArray(task.uncertainties) ? uniqueStrings(task.uncertainties, 8, 360) : []
      })
    }
    if (rawPack.tasks.length > 4) droppedCount += rawPack.tasks.length - 4
    if (tasks.length > 0) {
      tasks.sort((a, b) => a.index - b.index)
      const packUncertainties = Array.isArray(rawPack.uncertainties) ? rawPack.uncertainties : []
      const taskUncertainties = tasks.flatMap((task) => task.uncertainties)
      const missing = uniqueStrings([...topMissing, ...packUncertainties, ...taskUncertainties], 12, 360)
      const truncated = Boolean(
        coverage?.truncated === true ||
        rawPack.truncated === true ||
        parsedObj?.truncated === true ||
        parsedObj?.summaryTruncated === true
      )
      const evidence = [...globalEvidence.values()]
      const quality =
        droppedCount > 0 || truncated || missing.length > 0 || parsedObj?.status === 'partial'
          ? 'partial'
          : 'complete'
      return {
        kind: 'structured',
        quality,
        tasks,
        evidence,
        evidenceCount: evidence.length,
        droppedCount,
        truncated,
        ...(topSummary ? { summary: topSummary } : {}),
        ...(topQuery ? { query: topQuery } : {}),
        ...(topError ? { error: topError } : {}),
        missing,
        duplicateFileNames: findDuplicateFileNames(evidence)
      }
    }
  }

  // Flat `version: "1"` (or `1`) structured contract: `{ version: "1", evidence: [...], coverage?, missing?, error? }`.
  if (parsedObj && (parsedObj.version === '1' || parsedObj.version === 1) && Array.isArray(parsedObj.evidence)) {
    const globalEvidence = new Map<string, NormalizedEvidenceItem>()
    const parsedEntries: NormalizedEvidenceItem[] = []
    let droppedCount = 0
    for (const rawEv of parsedObj.evidence.slice(0, 60)) {
      const parsed = parseEvidenceEntry(rawEv, 0)
      if (parsed) parsedEntries.push(parsed)
      else droppedCount += 1
    }
    const evidence = dedupeEvidenceInto(globalEvidence, parsedEntries)
    const missing = uniqueStrings(topMissing, 12, 360)
    const truncated = Boolean(
      coverage?.truncated === true ||
      parsedObj.truncated === true ||
      parsedObj.summaryTruncated === true
    )
    const quality =
      droppedCount > 0 || truncated || missing.length > 0 || parsedObj.status === 'partial'
        ? 'partial'
        : 'complete'
    return {
      kind: 'structured',
      quality,
      tasks: [],
      evidence,
      evidenceCount: evidence.length,
      droppedCount,
      truncated,
      ...(topSummary ? { summary: topSummary } : {}),
      ...(topQuery ? { query: topQuery } : {}),
      ...(topError ? { error: topError } : {}),
      missing,
      duplicateFileNames: findDuplicateFileNames(evidence)
    }
  }

  // Pre-parsed pack passed directly without raw JSON detail.
  if (input.pack && input.pack.tasks.length > 0) {
    const globalEvidence = new Map<string, NormalizedEvidenceItem>()
    const tasks: NormalizedEvidenceTask[] = input.pack.tasks.map((task) => {
      const entries = task.evidence
        .map((ev) => parseEvidenceEntry(ev, task.index))
        .filter((ev): ev is NormalizedEvidenceItem => Boolean(ev))
      return {
        index: task.index,
        title: task.title,
        query: task.query,
        ...(task.conclusion ? { conclusion: task.conclusion } : {}),
        evidence: dedupeEvidenceInto(globalEvidence, entries),
        uncertainties: task.uncertainties
      }
    })
    const evidence = [...globalEvidence.values()]
    const missing = uniqueStrings([
      ...input.pack.uncertainties,
      ...tasks.flatMap((task) => task.uncertainties)
    ])
    return {
      kind: 'structured',
      quality: missing.length > 0 ? 'partial' : 'complete',
      tasks,
      evidence,
      evidenceCount: evidence.length,
      droppedCount: 0,
      truncated: false,
      ...(topSummary ? { summary: topSummary } : {}),
      ...(topError ? { error: topError } : {}),
      missing,
      duplicateFileNames: findDuplicateFileNames(evidence)
    }
  }

  if (topSummary) {
    const truncated = parsedObj?.summaryTruncated === true || parsedObj?.truncated === true
    return {
      kind: 'summary-only',
      quality: truncated ? 'partial' : 'complete',
      tasks: [],
      evidence: [],
      evidenceCount: 0,
      droppedCount: 0,
      truncated,
      summary: topSummary,
      ...(topQuery ? { query: topQuery } : {}),
      ...(topError ? { error: topError } : {}),
      missing: uniqueStrings(topMissing),
      duplicateFileNames: new Set()
    }
  }

  const candidateRaw =
    text(input.rawFallback, MAX_RAW_CHARS + 64) ??
    (malformedJson || (parsedObj && !isInputOnlyObject(parsedObj)) ? trimmedDetail : undefined)
  return {
    kind: 'fallback',
    quality: 'partial',
    tasks: [],
    evidence: [],
    evidenceCount: 0,
    droppedCount: 0,
    truncated: false,
    ...(topQuery ? { query: topQuery } : {}),
    ...(topError ? { error: topError } : {}),
    missing: uniqueStrings(topMissing),
    ...(candidateRaw ? { rawFallback: boundRaw(candidateRaw) } : {}),
    duplicateFileNames: new Set()
  }
}

function batchStateFromOps(ops: readonly FastContextBatchOp[], active: boolean): FastContextBatch['state'] {
  if (active && ops.some((op) => op.status === 'running' || op.status === 'pending')) return 'running'
  if (ops.some((op) => op.status === 'failed')) return 'failed'
  return 'done'
}

export function buildFastContextBatchesFromSteps(
  steps: readonly FastContextStep[],
  active: boolean
): FastContextLiveBatchData {
  if (steps.length === 0) {
    return { batches: [], metrics: { totalOps: 0, completedOps: 0 } }
  }
  const byRound = new Map<number, FastContextBatchOp[]>()
  let bytesTotal = 0
  let hasBytes = false
  let completedOps = 0
  for (const step of steps) {
    const round = step.round && step.round >= 1 ? step.round : 1
    const list = byRound.get(round) ?? []
    const status: FastContextBatchOpStatus =
      !active && (step.status === 'running' || step.status === 'pending') ? 'unknown' : step.status
    if (status === 'done' || status === 'failed' || status === 'cancelled') completedOps += 1
    if (step.bytesScanned !== undefined) {
      bytesTotal += step.bytesScanned
      hasBytes = true
    }
    const target = step.tool === 'read'
      ? (step.path ?? '.')
      : (step.pattern ?? step.path ?? '.')
    const scope = step.tool === 'read' ? undefined : (step.pattern ? step.path : undefined)
    list.push({
      id: step.id,
      kind: step.tool,
      status,
      target,
      ...(step.fullPath ? { fullTarget: step.fullPath } : {}),
      ...(scope ? { scope } : {}),
      ...(step.include ? { include: step.include } : {}),
      ...(step.lines ? { lines: step.lines } : {}),
      taskIndexes: step.taskIndexes,
      ...(step.matchCount !== undefined ? { matchCount: step.matchCount } : {}),
      ...(step.evidenceId ? { evidenceId: step.evidenceId } : {}),
      ...(step.truncated ? { truncated: true } : {}),
      ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
      ...(step.errorCode ? { errorCode: step.errorCode } : {})
    })
    byRound.set(round, list)
  }
  const batches = [...byRound.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([round, ops]) => ({ round, state: batchStateFromOps(ops, active), ops }))
  return {
    batches,
    metrics: {
      totalOps: steps.length,
      completedOps,
      ...(hasBytes && bytesTotal > 0 ? { bytesScanned: bytesTotal } : {})
    }
  }
}

const OP_KINDS = new Set<FastContextBatchOp['kind']>(['grep', 'glob', 'read', 'list', 'search'])

function mapMetadataOpStatus(raw: unknown, active: boolean): FastContextBatchOpStatus {
  if (raw === 'pending' || raw === 'queued') return active ? 'pending' : 'unknown'
  if (raw === 'running' || raw === 'in_progress') return active ? 'running' : 'unknown'
  if (raw === 'done' || raw === 'completed' || raw === 'success') return 'done'
  if (raw === 'failed' || raw === 'error') return 'failed'
  if (raw === 'cancelled' || raw === 'canceled' || raw === 'aborted') return 'cancelled'
  return active ? 'running' : 'unknown'
}

/**
 * Defensively parses optional push-style `metadata.batch` + `metadata.metrics.summary`
 * attached to a `ToolBlock.meta` record, falling back cleanly to `undefined` when absent.
 */
export function parseFastContextLiveMetadata(
  meta: Record<string, unknown> | undefined,
  active: boolean
): FastContextLiveBatchData | undefined {
  if (!meta) return undefined
  const container = record(meta.metadata) ?? meta
  const rawBatch = record(container.batch)
  const rawOps = rawBatch && Array.isArray(rawBatch.ops ?? rawBatch.operations)
    ? (rawBatch.ops ?? rawBatch.operations) as unknown[]
    : undefined
  if (!rawBatch || !rawOps || rawOps.length === 0) return undefined
  const ops: FastContextBatchOp[] = []
  for (const [index, entry] of rawOps.slice(0, 16).entries()) {
    const item = record(entry)
    if (!item) continue
    const rawKind = lineText(item.kind ?? item.tool, 24)?.toLowerCase()
    const kind: FastContextBatchOp['kind'] = rawKind && OP_KINDS.has(rawKind as FastContextBatchOp['kind'])
      ? (rawKind as FastContextBatchOp['kind'])
      : 'search'
    const target = lineText(item.target ?? item.pattern ?? item.path ?? item.query, 400)
    if (!target) continue
    const status = mapMetadataOpStatus(item.status, active)
    const id = lineText(item.id, 80) ?? `batch-op-${index}`
    const scope = lineText(item.scope ?? item.path, 300)
    const include = lineText(item.include ?? item.glob, 160)
    const matchCount = nonnegNum(item.matchCount ?? item.hits ?? item.count)
      ? Math.trunc((item.matchCount ?? item.hits ?? item.count) as number)
      : undefined
    const evidenceId = lineText(item.evidenceId ?? item.evidence_id, 64)
    const durationMs = nonnegNum(item.durationMs ?? item.duration_ms) ? (item.durationMs ?? item.duration_ms) as number : undefined
    const errorCode = lineText(item.error ?? item.errorCode ?? item.code, 100)
    ops.push({
      id,
      kind,
      status,
      target,
      ...(scope && scope !== target ? { scope } : {}),
      ...(include ? { include } : {}),
      taskIndexes: [],
      ...(matchCount !== undefined ? { matchCount } : {}),
      ...(evidenceId ? { evidenceId } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(errorCode ? { errorCode } : {})
    })
  }
  if (ops.length === 0) return undefined
  const round = positiveInt(rawBatch.round ?? rawBatch.index) ? (rawBatch.round ?? rawBatch.index) as number : 1
  const summary = record(record(container.metrics)?.summary)
  const bytesScanned = nonnegNum(summary?.bytesScanned ?? summary?.bytes_scanned)
    ? (summary?.bytesScanned ?? summary?.bytes_scanned) as number
    : undefined
  const elapsedMs = nonnegNum(summary?.elapsedMs ?? summary?.elapsed_ms ?? summary?.durationMs)
    ? (summary?.elapsedMs ?? summary?.elapsed_ms ?? summary?.durationMs) as number
    : undefined
  const totalOps = positiveInt(summary?.totalOps ?? summary?.total_ops) ? (summary?.totalOps ?? summary?.total_ops) as number : ops.length
  const completedOps = ops.filter((op) => op.status === 'done' || op.status === 'failed' || op.status === 'cancelled').length
  return {
    batches: [{ round, state: batchStateFromOps(ops, active), ops }],
    metrics: {
      totalOps,
      completedOps,
      ...(bytesScanned && bytesScanned > 0 ? { bytesScanned } : {}),
      ...(elapsedMs !== undefined ? { elapsedMs } : {})
    }
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatStepDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  return seconds >= 60
    ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    : `${(ms / 1000).toFixed(1)}s`
}

export function formatFastContextDurationParts(
  ms: number,
  live = false
): { kind: 'seconds'; seconds: string } | { kind: 'minutes'; text: string } {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0
  if (safe < 60_000) {
    return { kind: 'seconds', seconds: (safe / 1000).toFixed(live ? 1 : 2) }
  }
  const totalSeconds = Math.floor(safe / 1000)
  return {
    kind: 'minutes',
    text: `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`
  }
}

export function ellipsizeMiddle(value: string, max: number): string {
  if (value.length <= max) return value
  const edge = Math.floor((max - 1) / 2)
  return `${value.slice(0, edge)}…${value.slice(-edge)}`
}
