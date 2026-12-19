import { renderFallbackCodeHtml } from '../../lib/code-highlighting'

export type HighlightedCodeSnapshot = {
  code: string
  language: string
  html: string
}

const CLOSING_TAIL = '</span></code></pre>'
const FALLBACK_EMPTY_LINE_TAIL = '<span class="line"> </span></code></pre>'
const MAX_ANIMATED_TAIL_CHARS = 120

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderDeltaSegment(
  segment: string,
  segmentOffset: number,
  freshFrom: number,
  animateFresh: boolean
): string {
  if (!segment) return ''
  if (!animateFresh || segmentOffset + segment.length <= freshFrom) {
    return escapeHtml(segment)
  }
  const splitAt = Math.max(0, freshFrom - segmentOffset)
  const settled = segment.slice(0, splitAt)
  const fresh = segment.slice(splitAt)
  if (!fresh) return escapeHtml(settled)
  return `${settled ? escapeHtml(settled) : ''}<span class="ds-code-stream-tail">${escapeHtml(fresh)}</span>`
}

/**
 * Produces flicker-free code HTML while a code block or tool output is growing.
 *
 * When `code` extends an already highlighted Shiki snapshot, the previously
 * highlighted lines stay intact and only the newly appended suffix is grafted
 * onto the tail — avoiding the flash back to monochrome plain text on every
 * streaming tick. Only characters arriving past `previousVisibleLength` get
 * the subtle `.ds-code-stream-tail` class; settled Shiki snapshots contain
 * zero animation spans.
 */
export function buildStreamingCodeHtml({
  code,
  language,
  base,
  previousVisibleLength = 0,
  animateTail = false
}: {
  code: string
  language: string
  base: HighlightedCodeSnapshot | null
  previousVisibleLength?: number
  animateTail?: boolean
}): string {
  if (base && base.language === language && base.code === code) {
    return base.html
  }

  const canGraft =
    base !== null &&
    base.language === language &&
    base.code.length > 0 &&
    code.startsWith(base.code) &&
    base.html.endsWith(CLOSING_TAIL)

  if (!canGraft) {
    return renderFallbackCodeHtml(code)
  }

  const deltaStart = base.code.length
  const delta = code.slice(deltaStart)
  const freshFrom = Math.max(deltaStart, Math.min(code.length, previousVisibleLength))
  const freshLength = code.length - freshFrom
  const shouldAnimate = animateTail && freshLength > 0 && freshLength <= MAX_ANIMATED_TAIL_CHARS

  // `renderFallbackCodeHtml` puts a placeholder space inside empty trailing
  // lines; drop that synthetic space when real text arrives on the same line.
  const hasFallbackSpace =
    base.code.endsWith('\n') && base.html.endsWith(FALLBACK_EMPTY_LINE_TAIL)
  const headHtml = hasFallbackSpace
    ? `${base.html.slice(0, -FALLBACK_EMPTY_LINE_TAIL.length)}<span class="line">`
    : base.html.slice(0, -CLOSING_TAIL.length)

  const lines = delta.split('\n')
  let offset = deltaStart
  const firstLine = lines[0] ?? ''
  const firstHtml = renderDeltaSegment(firstLine, offset, freshFrom, shouldAnimate)
  offset += firstLine.length

  let extraHtml = ''
  for (let index = 1; index < lines.length; index += 1) {
    offset += 1 // account for '\n'
    const line = lines[index] ?? ''
    const rendered = line ? renderDeltaSegment(line, offset, freshFrom, shouldAnimate) : ' '
    extraHtml += `\n<span class="line">${rendered}</span>`
    offset += line.length
  }

  const closedFirst =
    hasFallbackSpace && !firstHtml && lines.length > 1
      ? `${headHtml} </span>`
      : `${headHtml}${firstHtml}</span>`

  return `${closedFirst}${extraHtml}</code></pre>`
}
