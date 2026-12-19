/**
 * Review-comment re-anchoring. Re-exported by `src/shared/review-anchor.ts`;
 * behavior is pinned by `kun/src/ade/__fixtures__/review-anchor.json`.
 */

import type { ReviewCommentAnchor } from '../contracts/review.js'

export type ReviewAnchor = ReviewCommentAnchor

export type ReanchorInput = {
  /** Current 1-based line the comment points at. */
  line: number
  side?: 'new' | 'old'
  anchor: ReviewAnchor
}

export type ReanchorResult = { line: number } | { outdated: true }

const WINDOW = 20

/** Range context is in file order, immediately outside the inclusive selection. */
export function matchesReviewRange(input: ReanchorInput, lines: string[]): boolean {
  const { line, anchor: { lineText, rangeLines, before, after } } = input
  const start = line - 1
  return !!rangeLines && rangeLines.length >= 2 && rangeLines.length <= 100 &&
    rangeLines[0] === lineText && start >= before.length &&
    start + rangeLines.length + after.length <= lines.length &&
    rangeLines.every((text, i) => lines[start + i] === text) &&
    before.every((text, i) => lines[start - before.length + i] === text) &&
    after.every((text, i) => lines[start + rangeLines.length + i] === text)
}

/** Never use proximity to break a tie between identical selections. */
function reanchorRange(input: ReanchorInput, lines: string[], range: string[]): ReanchorResult {
  if (range.length < 2 || range.length > 100 || range[0] !== input.anchor.lineText) {
    return { outdated: true }
  }
  const target = input.line - 1
  // A surviving start with an edited interior must not jump to a different copy.
  if (lines[target] === range[0] && !range.every((text, k) => lines[target + k] === text)) {
    return { outdated: true }
  }
  let matches = 0
  let candidate = -1
  let exact = -1
  for (let i = 0; i <= lines.length - range.length; i += 1) {
    if (lines[i] !== range[0] || !range.every((text, k) => lines[i + k] === text)) continue
    matches += 1
    candidate = i
    if (matchesReviewRange({ ...input, line: i + 1 }, lines)) {
      if (exact !== -1) return { outdated: true }
      exact = i
    }
  }
  if (exact !== -1) return { line: exact + 1 }
  return matches === 1 && Math.abs(candidate - target) <= WINDOW
    ? { line: candidate + 1 } : { outdated: true }
}

/** How many of the recorded context lines still match at `index` (0-based). */
function contextScore(anchor: ReviewAnchor, lines: string[], index: number): number {
  let score = 0
  for (let k = 0; k < anchor.before.length; k += 1) {
    if (lines[index - (k + 1)] === anchor.before[k]) score += 1
  }
  for (let k = 0; k < anchor.after.length; k += 1) {
    if (lines[index + (k + 1)] === anchor.after[k]) score += 1
  }
  return score
}

/** Every recorded context line still matches at `index` exactly. */
function contextExact(anchor: ReviewAnchor, lines: string[], index: number): boolean {
  for (let k = 0; k < anchor.before.length; k += 1) {
    if (lines[index - (k + 1)] !== anchor.before[k]) return false
  }
  for (let k = 0; k < anchor.after.length; k += 1) {
    if (lines[index + (k + 1)] !== anchor.after[k]) return false
  }
  return true
}

/**
 * Ranges require a unique whole block. Legacy single-line comments retain:
 * 1. ±20 lines around the recorded line: identical `lineText`, scored by
 *    surviving context (ties break toward the recorded line).
 * 2. Otherwise the whole file: `lineText` plus all recorded context must
 *    match at exactly one position.
 * 3. Otherwise the comment is `outdated` — it stays sendable but no longer
 *    points at a concrete line.
 */
export function reanchorComment(input: ReanchorInput, lines: string[]): ReanchorResult {
  if (input.anchor.rangeLines !== undefined) {
    if (!Array.isArray(input.anchor.rangeLines) || !Number.isSafeInteger(input.line) || input.line < 1) {
      return { outdated: true }
    }
    return reanchorRange(input, lines, input.anchor.rangeLines)
  }
  const target = input.line - 1
  let bestIndex = -1
  let bestScore = -1
  let bestDistance = Number.POSITIVE_INFINITY
  let ambiguous = false
  const lo = Math.max(0, target - WINDOW)
  const hi = Math.min(lines.length - 1, target + WINDOW)
  for (let i = lo; i <= hi; i += 1) {
    if (lines[i] !== input.anchor.lineText) continue
    const score = contextScore(input.anchor, lines, i)
    const distance = Math.abs(i - target)
    if (
      score > bestScore ||
      (score === bestScore && distance < bestDistance)
    ) {
      bestIndex = i
      bestScore = score
      bestDistance = distance
      ambiguous = false
    } else if (score === bestScore && distance === bestDistance) {
      // Several equally good candidates cannot be told apart — fall through
      // to the whole-file exact check instead of guessing.
      ambiguous = true
    }
  }
  if (bestIndex >= 0 && !ambiguous) return { line: bestIndex + 1 }
  const exact: number[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] === input.anchor.lineText && contextExact(input.anchor, lines, i)) {
      exact.push(i)
    }
  }
  if (exact.length === 1) return { line: exact[0] + 1 }
  return { outdated: true }
}
