import { FAST_CONTEXT_DEFINITION_PATTERN } from '../adapters/tool/fast-context-symbols.js'
import type { FastContextEvidence, FastContextTask } from './fast-context-evidence.js'

export const MAX_EVIDENCE_PER_TASK = 4
const definition = new RegExp(FAST_CONTEXT_DEFINITION_PATTERN)
const header = /^(?:import\b|from\b|\/[/*]|\*|#(?:include|!))/
const MAX_READ_LINES = 200
const MAX_EXCERPT = 360
const TIER = { related_file: 0, related_line: 1, grep: 2, read: 3, definition: 4 } as const

type Range = [number, number]
export type SourceHit = {
  source: 'grep' | 'read' | 'related_line' | 'related_file'
  evidence: FastContextEvidence
  identifier?: string
}

type RankedHit = {
  evidence: FastContextEvidence
  tier: number
  owners: number
  relevance: number
  read: boolean
  order: number
}

/** Union length, not the number of distinct windows. Never expand a range
 * into individual lines, including when replaying a malformed result. */
function lineCount(ranges: Range[]): number {
  let count = 0
  let last = 0
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    count += Math.max(0, end - Math.max(start - 1, last))
    last = Math.max(last, end)
  }
  return count
}

function rank(a: RankedHit, b: RankedHit): number {
  return b.tier - a.tier || Number(b.read) - Number(a.read) || a.owners - b.owners ||
    b.relevance - a.relevance || (a.read ? b.order - a.order : a.order - b.order)
}

/** A task owns its own candidate pool, including for a shared search. Keep
 * the scoring metadata internal: the parent sees only bounded citations. */
export class TaskEvidence {
  readonly uncertainties: string[] = []
  private readonly candidates = new Set<string>()
  private readonly files = new Map<string, { direct: Range[]; reads: Range[] }>()
  private readonly hits: RankedHit[] = []
  private readonly identifiers: Set<string>

  constructor(task: FastContextTask, private readonly terms: readonly string[]) {
    this.identifiers = new Set(`${task.title} ${task.query}`.match(/[A-Za-z_$][\w$]{2,}/g) ?? [])
  }

  private relevance(value: string): number {
    const lower = value.toLowerCase()
    let score = 0
    for (const term of this.terms) if (lower.includes(term) && ++score === 4) break
    return score
  }

  discover(path: string, narrow: boolean): void {
    if (path && (narrow || this.relevance(path))) this.candidates.add(path)
  }

  add(hit: SourceHit, owners: number): void {
    const { source, evidence, identifier } = hit
    const read = source === 'read'
    const direct = read || source === 'grep'
    const range = evidence.ranges[0]!
    if (direct) {
      const file = this.files.get(evidence.path) ?? { direct: [], reads: [] }
      file.direct.push(range)
      if (read) file.reads.push(range)
      this.files.set(evidence.path, file)
    } else {
      this.discover(evidence.path, source === 'related_line')
    }

    // Center a long read on the requested declaration or best matching line,
    // rather than spending the entire excerpt on the file preamble.
    const content = evidence.excerpt ?? ''
    let best = -Infinity
    let offset = 0
    let exact = false
    let relevance = 0
    let cursor = 0
    for (const line of read ? content.split('\n', MAX_READ_LINES) : [content]) {
      const trimmed = line.trim()
      const name = direct && definition.exec(trimmed)?.[1]
      const target = !!name && (name === identifier || this.identifiers.has(name))
      const matches = this.relevance(trimmed)
      const score = target ? 10 : matches - (header.test(trimmed) ? 1 : 0)
      if (trimmed && score > best) {
        best = score
        offset = cursor
        exact = target
        relevance = matches
      }
      cursor += line.length + 1
    }
    const tier = exact ? TIER.definition : TIER[source]
    const excerpt = content.slice(offset).replace(/\s+/g, ' ').trim().slice(0, MAX_EXCERPT)
    this.hits.push({
      evidence: excerpt ? { ...evidence, excerpt } : evidence,
      tier, owners, read, order: this.hits.length,
      relevance: relevance + this.relevance(evidence.path)
    })
  }

  select() {
    const selected: RankedHit[] = []
    const deferred: RankedHit[] = []
    const paths = new Set<string>()
    // First take one definition or confirmed read per file. Then fill any
    // spare slots with further locations, before considering ordinary greps.
    // Within greps, prioritize focused calls over shared discoveries.
    const take = (hit: RankedHit) => {
      if (selected.length >= MAX_EVIDENCE_PER_TASK) return
      const { path, ranges } = hit.evidence
      const [start, end] = ranges[0]!
      if (hit.tier < TIER.grep && (this.files.has(path) || selected.some(other => other.tier < TIER.grep))) return
      if (selected.some(other => {
        if (other.evidence.path !== path) return false
        const [from, to] = other.evidence.ranges[0]!
        return (from <= start && to >= end) || (start <= from && end >= to)
      })) return
      selected.push(hit)
      paths.add(path)
    }
    let group = 0
    for (const hit of this.hits.sort(rank)) {
      const next = hit.tier >= TIER.read ? 0 : hit.tier === TIER.grep ? hit.owners : Infinity
      if (group !== next) {
        deferred.forEach(take)
        deferred.length = 0
      }
      if (selected.length >= MAX_EVIDENCE_PER_TASK) break
      if (paths.has(hit.evidence.path)) deferred.push(hit)
      else take(hit)
      group = next
    }
    deferred.forEach(take)
    selected.sort(rank)
    let lines = 0
    let readLines = 0
    for (const file of this.files.values()) {
      lines += lineCount(file.direct)
      readLines += lineCount(file.reads)
    }
    const direct = selected.filter(hit => hit.tier >= TIER.grep)
    return {
      evidence: selected.map(hit => hit.evidence),
      uncertainties: this.uncertainties,
      coverage: {
        lines, readLines, candidates: this.candidates.size,
        definitions: direct.filter(hit => hit.tier === TIER.definition).length,
        reads: direct.filter(hit => hit.read).length,
        hits: direct.length,
        relevance: direct.reduce((sum, hit) => sum + hit.relevance - hit.owners, 0)
      }
    }
  }
}
