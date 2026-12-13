import type { DesignArtifact } from '../design-types'
import { inspectPatternStructure, type Evidence } from '../html-quality/pattern-structure'
import { matchesPatternVersion } from './binding'
import type { PatternSnapshot } from './types'

export type PatternFinding = { card: string; check: string; status: Evidence; artifactId?: string }

export function readyPatternBoards(artifacts: readonly DesignArtifact[], snapshot: PatternSnapshot) {
  return artifacts.filter(a => matchesPatternVersion(a, snapshot) && a.previewStatus === 'ready' && !a.node?.boardHidden &&
    !a.versions.some(v => v.relativePath === a.relativePath && a.node?.boardHiddenVersionIds?.includes(v.id)))
}

// Input is the active document only. Never borrow evidence between two directions or snapshot versions.
export function patternCoverage(snapshot: PatternSnapshot, artifacts: readonly DesignArtifact[], directionId: string | undefined,
  sources: ReadonlyMap<string, string>): PatternFinding[] {
  const boards = readyPatternBoards(artifacts, snapshot).filter(a => a.direction?.id === directionId).map(a => ({
    id: a.id, evidence: inspectPatternStructure(sources.get(a.relativePath) ?? '')
  }))
  return snapshot.cards.flatMap(card => {
    const checks = [...card.checks, ...card.states]
    if (card.checks.includes('retry-isolation')) checks.unshift('retry-controls')
    return checks.map(check => {
      const failure = boards.find(b => b.evidence.get(check) === 'missing')
      const match = boards.find(b => b.evidence.get(check) === 'covered')
      const candidate = failure ?? match ?? boards.find(b => b.evidence.has(check)) ?? boards[0]
      const status: Evidence = !candidate ? 'na' : failure ? 'missing' : match ? 'covered' : 'manual'
      return { card: card.id, check, status, artifactId: candidate?.id }
    })
  })
}
