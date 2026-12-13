/**
 * R3.3 citation-neighbor graph layout (shared with discover D5.2): the current
 * paper sits at the center; neighbors are placed on an ellipse ring, ordered
 * so resolvable (doi/arxivId) and in-library items come first.
 */
import { arxivIdFromDoi, stripArxivVersion } from '@shared/paper/paper-ids'
import type { PaperLibraryEntry, PaperReferenceItem } from '@shared/paper/paper-library-types'

export type CitationGraphNeighbor = {
  key: string
  ref: PaperReferenceItem
  inLibrary: PaperLibraryEntry | null
}

export type CitationGraphLayoutNode = {
  neighbor: CitationGraphNeighbor
  /** Normalized position 0..1 relative to the graph box. */
  x: number
  y: number
  angle: number
}

/** Max neighbors rendered — beyond this the ring gets unreadably dense. */
export const CITATION_GRAPH_MAX_NODES = 16

/** Pick the neighbors to render: resolvable + in-library first, then by order. */
export function pickCitationGraphNeighbors(
  items: readonly PaperReferenceItem[],
  entries: readonly PaperLibraryEntry[],
  max = CITATION_GRAPH_MAX_NODES
): CitationGraphNeighbor[] {
  const arxivKey = (arxivId: string | undefined, doi: string | undefined): string =>
    arxivId ? stripArxivVersion(arxivId).toLowerCase() : (arxivIdFromDoi(doi)?.toLowerCase() ?? '')
  const inLibraryFor = (ref: PaperReferenceItem): PaperLibraryEntry | null => {
    const wantArxiv = arxivKey(ref.arxivId, ref.doi)
    const wantDoi = ref.doi?.toLowerCase()
    return entries.find((entry) => {
      const entryArxiv = arxivKey(entry.meta.arxivId, entry.meta.doi)
      return (Boolean(wantArxiv) && entryArxiv === wantArxiv)
        || (Boolean(wantDoi) && entry.meta.doi?.toLowerCase() === wantDoi)
    }) ?? null
  }
  const scored = items.map((ref, index) => ({
    neighbor: {
      key: ref.doi ?? ref.arxivId ?? `n${ref.n}`,
      ref,
      inLibrary: inLibraryFor(ref)
    },
    index,
    resolvable: Boolean(ref.doi || ref.arxivId)
  }))
  scored.sort((a, b) =>
    Number(b.neighbor.inLibrary !== null) - Number(a.neighbor.inLibrary !== null)
    || Number(b.resolvable) - Number(a.resolvable)
    || a.index - b.index
  )
  return scored.slice(0, max).map((item) => item.neighbor)
}

/**
 * Radial positions: neighbors on an ellipse (rx ≈ 0.42, ry ≈ 0.36), starting
 * at the top and evenly spaced. The first neighbor is placed at the top and
 * the rest alternate left/right so dense labels fan out symmetrically.
 */
export function layoutCitationGraph(
  neighbors: readonly CitationGraphNeighbor[]
): CitationGraphLayoutNode[] {
  const count = neighbors.length
  if (count === 0) return []
  return neighbors.map((neighbor, index) => {
    const angle = -Math.PI / 2 + (index / count) * Math.PI * 2
    return {
      neighbor,
      x: 0.5 + 0.42 * Math.cos(angle),
      y: 0.5 + 0.36 * Math.sin(angle),
      angle
    }
  })
}
