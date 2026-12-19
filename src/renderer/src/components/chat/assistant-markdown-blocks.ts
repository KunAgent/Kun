/**
 * Splits a streaming assistant reply into closed blocks plus the growing tail.
 *
 * The reply re-renders on every typewriter tick, and re-parsing it from byte 0
 * costs O(L^2) over a turn. Everything that can no longer change -- a
 * blank-line boundary, the line that closes a top-level fence -- is cut into
 * its own block, which renders once and is then reused; only the tail keeps
 * going through Streamdown with the fade path.
 *
 * Cuts are prefix-stable: appending text never rewrites a block that was
 * already emitted, because a boundary depends only on the lines before it and
 * on the first token of the line after it.
 */

import type { StreamFadeSnapshot } from './rehype-stream-fade'

export type AssistantMarkdownBlock = {
  /** Offset of the block's first code unit in the reply source. */
  start: number
  /** Source slice owned by this block. */
  text: string
}

export type AssistantMarkdownSplit = {
  /** Source the blocks were cut from. */
  text: string
  /** Closed blocks; their text does not change while the reply keeps growing. */
  blocks: AssistantMarkdownBlock[]
  /** Unterminated remainder, rendered by the typing path. */
  tail: AssistantMarkdownBlock
}

/** A line that opens one of the block constructs a blank line must not split. */
type Construct = 'list' | 'quote' | 'table' | 'indented' | 'other'

const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const QUOTE_LINE = /^ {0,3}>/
const TABLE_LINE = /^ {0,3}\|/
const INDENTED_LINE = /^(?: {4}|\t)/
const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
// Display math is a block of its own and may contain blank lines, so an open
// `$$` is tracked the same way as a fence.
const MATH_LINE = /^([ \t]*)\$\$(.*)$/

function constructOf(line: string): Construct {
  if (LIST_ITEM.test(line)) return 'list'
  if (QUOTE_LINE.test(line)) return 'quote'
  if (TABLE_LINE.test(line)) return 'table'
  if (INDENTED_LINE.test(line)) return 'indented'
  return 'other'
}

/**
 * A fence or display-math block indented under a list or quote item belongs to
 * that item and has to stay in its block. Anywhere else, indentation is just
 * how the block happens to be written and it opens a block of its own.
 */
function opensInsideConstruct(indent: string, previous: Construct): boolean {
  return indent.length > 0 && (previous === 'list' || previous === 'quote')
}

export function splitAssistantMarkdown(text: string): AssistantMarkdownSplit {
  const blocks: AssistantMarkdownBlock[] = []
  let blockStart = 0
  let lastConstruct: Construct = 'other'
  // Start of the run of blank lines the cursor is inside, or -1.
  let blankStart = -1
  let fence: { marker: string; indented: boolean } | null = null
  let math: { indented: boolean } | null = null
  let offset = 0

  const commit = (end: number): void => {
    if (end <= blockStart) return
    blocks.push({ start: blockStart, text: text.slice(blockStart, end) })
    blockStart = end
  }

  while (offset < text.length) {
    const newline = text.indexOf('\n', offset)
    const lineEnd = newline === -1 ? text.length : newline + 1
    const line = text.slice(offset, newline === -1 ? text.length : newline)

    if (fence !== null) {
      const close = FENCE_CLOSE.exec(line)
      if (close && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) {
        const indented = fence.indented
        fence = null
        // Only a top-level fence ends its block, and only once its closing line
        // is complete: a cut at the very end of the text would have to move
        // again when the newline arrives. An indented fence belongs to the
        // list item around it, so cutting there would restart the list.
        if (!indented && newline !== -1) {
          commit(lineEnd)
          lastConstruct = 'other'
        }
      }
      offset = lineEnd
      continue
    }

    if (math !== null) {
      if (line.trimEnd().endsWith('$$')) {
        // Same rule as a fence: only top-level math with a complete closing
        // line ends its block.
        const indented = math.indented
        math = null
        if (!indented && newline !== -1) {
          commit(lineEnd)
          lastConstruct = 'other'
        }
      }
      offset = lineEnd
      continue
    }

    if (line.trim() === '') {
      if (blankStart < 0) blankStart = offset
      offset = lineEnd
      continue
    }

    const open = FENCE_OPEN.exec(line)
    if (open) {
      const indented = opensInsideConstruct(open[1], lastConstruct)
      // A top-level fence opens its own block, so whatever ended before the
      // blank line is closed.
      if (blankStart >= 0 && !indented) commit(blankStart)
      fence = { marker: open[2], indented }
      blankStart = -1
      offset = lineEnd
      continue
    }

    const mathOpen = MATH_LINE.exec(line)
    if (mathOpen && !mathOpen[2].includes('$$')) {
      const indented = opensInsideConstruct(mathOpen[1], lastConstruct)
      if (blankStart >= 0 && !indented) commit(blankStart)
      math = { indented }
      blankStart = -1
      offset = lineEnd
      continue
    }

    if (blankStart >= 0) {
      const next = constructOf(line)
      // A blank line only ends the block when the next line starts a different
      // construct. Cutting inside a loose list, a quote run, a table or an
      // indented block would render the rest as a second list (restarting its
      // numbering) or a second table.
      const continues = next !== 'other' && next === lastConstruct
      if (!continues) commit(blankStart)
      blankStart = -1
    }

    lastConstruct = constructOf(line)
    offset = lineEnd
  }

  // A trailing blank run closes the reply only when nothing can still continue
  // the block it ends.
  if (blankStart >= 0 && lastConstruct === 'other') commit(blankStart)

  return {
    text,
    blocks,
    tail: { start: blockStart, text: text.slice(blockStart) }
  }
}

/**
 * Re-opens the trailing closed blocks that still hold fading graphemes.
 *
 * The fade plugin resolves graphemes through their offset in the parsed
 * source, so the fading region has to stay inside the text handed to
 * Streamdown. Clipping on a block boundary keeps the remaining blocks
 * untouched; only the tail has to be re-parsed until the fade drains.
 */
export function clipSplitToFade(
  split: AssistantMarkdownSplit,
  fadeFrom: number
): AssistantMarkdownSplit {
  let index = split.blocks.length
  while (index > 0) {
    const block = split.blocks[index - 1]
    if (block.start + block.text.length <= fadeFrom) break
    index -= 1
  }
  if (index === split.blocks.length) return split
  const blocks = split.blocks.slice(0, index)
  const tailStart = split.blocks[index].start
  return { text: split.text, blocks, tail: { start: tailStart, text: split.text.slice(tailStart) } }
}

/** Re-expresses a fade snapshot against text that starts at `start`. */
export function rebaseFade(fade: StreamFadeSnapshot, start: number): StreamFadeSnapshot {
  if (start === 0) return fade
  const births = new Map<number, number>()
  for (const [offset, birth] of fade.births) {
    if (offset >= start) births.set(offset - start, birth)
  }
  let unitEnds: Map<number, number> | undefined
  if (fade.unitEnds) {
    unitEnds = new Map<number, number>()
    for (const [offset, end] of fade.unitEnds) {
      if (end > start) {
        const rebasedStart = Math.max(0, offset - start)
        const rebasedEnd = end - start
        unitEnds.set(rebasedStart, rebasedEnd)
        if (offset < start) {
          const birth = fade.births.get(offset)
          if (birth !== undefined && !births.has(rebasedStart)) births.set(rebasedStart, birth)
        }
      }
    }
  }
  return {
    fadeFrom: Math.max(0, fade.fadeFrom - start),
    births,
    ...(unitEnds ? { unitEnds } : {}),
    now: fade.now,
    fadeMs: fade.fadeMs
  }
}

/** FNV-1a over the block source: short, stable and content-addressed. */
function hashBlockText(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/**
 * React key for a closed block. Same source at the same position keeps its
 * key, so the block is never re-parsed; changed source gets a new key, which
 * remounts that block's Streamdown instead of letting its in-place block diff
 * splice stale fragments together.
 */
export function assistantMarkdownBlockKey(block: AssistantMarkdownBlock, index: number): string {
  return `${index}:${block.text.length}:${hashBlockText(block.text)}`
}
