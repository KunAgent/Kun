import { diffArrays } from 'diff'

export type MemoryDiffKind = 'equal' | 'added' | 'removed'

export type MemoryRenderedRun = {
  text: string
  diff: MemoryDiffKind
  code: boolean
}

export type MemoryDiffResult = {
  previousRuns: MemoryRenderedRun[]
  proposedRuns: MemoryRenderedRun[]
  inlineRuns: MemoryRenderedRun[]
  changeCount: number
}

type CodeRange = readonly [start: number, end: number]

const TOKEN_RE = /(\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+|.)/gu
const MAX_WORD_DIFF_TOKENS = 800

/**
 * Strips paired single-backtick inline code delimiters into plain text while
 * preserving character ranges so path/code spans render cleanly even when only
 * one side of a memory diff wraps a token in backticks.
 */
export function parseInlineCodeSpans(text: string): {
  plain: string
  codeRanges: CodeRange[]
} {
  let plain = ''
  const codeRanges: CodeRange[] = []
  let i = 0

  while (i < text.length) {
    if (text[i] === '`') {
      const close = text.indexOf('`', i + 1)
      if (close > i + 1) {
        const inner = text.slice(i + 1, close)
        if (!inner.includes('\n')) {
          const start = plain.length
          plain += inner
          codeRanges.push([start, plain.length])
          i = close + 1
          continue
        }
      }
    }
    plain += text[i]
    i += 1
  }

  return { plain, codeRanges }
}

export function renderInlineCodeRuns(text: string): MemoryRenderedRun[] {
  const { plain, codeRanges } = parseInlineCodeSpans(text)
  if (!plain) return []
  return splitByCodeRanges(plain, 0, 'equal', codeRanges)
}

export function plainMemoryText(text: string): string {
  return parseInlineCodeSpans(text).plain
}

function splitByCodeRanges(
  text: string,
  baseOffset: number,
  diff: MemoryDiffKind,
  codeRanges: readonly CodeRange[]
): MemoryRenderedRun[] {
  if (!text) return []
  const endOffset = baseOffset + text.length
  const runs: MemoryRenderedRun[] = []
  let cursor = baseOffset

  for (const [rangeStart, rangeEnd] of codeRanges) {
    if (rangeEnd <= cursor) continue
    if (rangeStart >= endOffset) break
    if (rangeStart > cursor) {
      runs.push({
        text: text.slice(cursor - baseOffset, rangeStart - baseOffset),
        diff,
        code: false
      })
    }
    const overlapEnd = Math.min(rangeEnd, endOffset)
    runs.push({
      text: text.slice(Math.max(rangeStart, cursor) - baseOffset, overlapEnd - baseOffset),
      diff,
      code: true
    })
    cursor = overlapEnd
  }

  if (cursor < endOffset) {
    runs.push({
      text: text.slice(cursor - baseOffset),
      diff,
      code: false
    })
  }
  return runs
}

function pushCoalesced(target: MemoryRenderedRun[], nextRuns: readonly MemoryRenderedRun[]): void {
  for (const run of nextRuns) {
    if (!run.text) continue
    const prev = target[target.length - 1]
    if (prev && prev.diff === run.diff && prev.code === run.code) {
      prev.text += run.text
    } else {
      target.push({ ...run })
    }
  }
}

function tokenizeForDiff(text: string): string[] {
  return text.match(TOKEN_RE) ?? []
}

function computeParts(prevPlain: string, nextPlain: string): Array<{ value: string; diff: MemoryDiffKind }> {
  if (prevPlain === nextPlain) {
    return prevPlain ? [{ value: prevPlain, diff: 'equal' }] : []
  }

  let prevTokens = tokenizeForDiff(prevPlain)
  let nextTokens = tokenizeForDiff(nextPlain)

  if (prevTokens.length + nextTokens.length > MAX_WORD_DIFF_TOKENS) {
    prevTokens = prevPlain.split(/(\s+)/).filter(Boolean)
    nextTokens = nextPlain.split(/(\s+)/).filter(Boolean)
  }

  if (prevTokens.length + nextTokens.length > MAX_WORD_DIFF_TOKENS) {
    const fallback: Array<{ value: string; diff: MemoryDiffKind }> = []
    if (prevPlain) fallback.push({ value: prevPlain, diff: 'removed' })
    if (nextPlain) fallback.push({ value: nextPlain, diff: 'added' })
    return fallback
  }

  const raw = diffArrays(prevTokens, nextTokens)
  const merged: Array<{ value: string; diff: MemoryDiffKind }> = []

  for (const part of raw) {
    const value = part.value.join('')
    if (!value) continue
    const diff: MemoryDiffKind = part.added ? 'added' : part.removed ? 'removed' : 'equal'
    const last = merged[merged.length - 1]
    if (last && last.diff === diff) {
      last.value += value
    } else {
      merged.push({ value, diff })
    }
  }

  return coalesceWhitespaceBridges(merged)
}

/**
 * Merges consecutive word replacements separated only by spaces/tabs into one
 * continuous removed-then-added hunk so inline and side-by-side diffs read as
 * whole phrases instead of fragmented word pairs.
 */
function coalesceWhitespaceBridges(
  parts: ReadonlyArray<{ value: string; diff: MemoryDiffKind }>
): Array<{ value: string; diff: MemoryDiffKind }> {
  const result: Array<{ value: string; diff: MemoryDiffKind }> = []
  let removedBuf = ''
  let addedBuf = ''

  const flush = (): void => {
    if (removedBuf) {
      result.push({ value: removedBuf, diff: 'removed' })
      removedBuf = ''
    }
    if (addedBuf) {
      result.push({ value: addedBuf, diff: 'added' })
      addedBuf = ''
    }
  }

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    if (part.diff === 'removed') {
      removedBuf += part.value
      continue
    }
    if (part.diff === 'added') {
      addedBuf += part.value
      continue
    }
    const nextPart = parts[i + 1]
    const bridgesReplacement =
      Boolean(nextPart && nextPart.diff !== 'equal')
      && ((removedBuf.length > 0 && addedBuf.length > 0)
        || (removedBuf.length > 0 && nextPart?.diff === 'added')
        || (addedBuf.length > 0 && nextPart?.diff === 'removed'))
    if (bridgesReplacement && /^[ \t]+$/.test(part.value)) {
      removedBuf += part.value
      addedBuf += part.value
      continue
    }
    flush()
    result.push(part)
  }

  flush()
  return result
}

function countChangeHunks(parts: ReadonlyArray<{ value: string; diff: MemoryDiffKind }>): number {
  let count = 0
  let inChange = false

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    if (part.diff !== 'equal') {
      if (!inChange && part.value.trim().length > 0) {
        count += 1
        inChange = true
      } else if (part.value.trim().length > 0) {
        inChange = true
      }
      continue
    }
    const isTinyBridge = part.value.trim().length === 0 && i + 1 < parts.length && parts[i + 1].diff !== 'equal'
    if (!isTinyBridge) {
      inChange = false
    }
  }

  return count
}

/**
 * Computes word/CJK-character-level diffs between existing and proposed memory
 * text while keeping paired backtick code spans styled and intact.
 */
export function diffMemoryText(previous: string, proposed: string): MemoryDiffResult {
  const prevParsed = parseInlineCodeSpans(previous)
  const nextParsed = parseInlineCodeSpans(proposed)
  const parts = computeParts(prevParsed.plain, nextParsed.plain)

  const previousRuns: MemoryRenderedRun[] = []
  const proposedRuns: MemoryRenderedRun[] = []
  const inlineRuns: MemoryRenderedRun[] = []

  let prevCursor = 0
  let nextCursor = 0

  for (const part of parts) {
    if (part.diff === 'equal') {
      const prevSliced = splitByCodeRanges(part.value, prevCursor, 'equal', prevParsed.codeRanges)
      const nextSliced = splitByCodeRanges(part.value, nextCursor, 'equal', nextParsed.codeRanges)
      pushCoalesced(previousRuns, prevSliced)
      pushCoalesced(proposedRuns, nextSliced)
      pushCoalesced(inlineRuns, nextSliced)
      prevCursor += part.value.length
      nextCursor += part.value.length
    } else if (part.diff === 'removed') {
      const sliced = splitByCodeRanges(part.value, prevCursor, 'removed', prevParsed.codeRanges)
      pushCoalesced(previousRuns, sliced)
      pushCoalesced(inlineRuns, sliced)
      prevCursor += part.value.length
    } else {
      const sliced = splitByCodeRanges(part.value, nextCursor, 'added', nextParsed.codeRanges)
      pushCoalesced(proposedRuns, sliced)
      pushCoalesced(inlineRuns, sliced)
      nextCursor += part.value.length
    }
  }

  const rawHunks = countChangeHunks(parts)
  const changeCount = rawHunks > 0 ? rawHunks : previous.trim() !== proposed.trim() ? 1 : 0

  return { previousRuns, proposedRuns, inlineRuns, changeCount }
}
