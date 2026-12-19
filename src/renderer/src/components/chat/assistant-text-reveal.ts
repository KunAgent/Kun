/** A live cursor owns only appended text. History and catch-up snapshots never animate. */
export const STREAM_FADE_MS = 400
export const STREAM_FADE_CLASSIC_MS = 180
export const STREAM_FADE_REDUCED_MS = 150
export const MAX_REVEAL_BACKLOG = 2048
export const MAX_FINISH_MS = 300
const SPEED = 110
const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

export type RevealUnit = 'word' | 'grapheme' | 'phrase'
export type RevealOptions = { fadeMs?: number; unit?: RevealUnit }
export type RevealBirth = { offset: number; end?: number; birth: number }
type Span = { offset: number; end: number; grouped: boolean }
export type TextRevealState = {
  text: string
  streaming: boolean
  visibleLength: number
  fading: readonly RevealBirth[]
  fadeMs: number
  unit: RevealUnit
  rate: number
  credit: number
  lastFrameAt: number | null
  wakeAt: number
  endedAt: number | null
  plan: readonly Span[]
  cursor: number
}

export function createTextReveal(
  text: string, streaming: boolean, _now = 0, options?: RevealOptions
): TextRevealState {
  return {
    text, streaming, visibleLength: text.length, fading: [],
    fadeMs: options?.fadeMs ?? STREAM_FADE_MS, unit: options?.unit ?? 'word',
    rate: SPEED, credit: 0, lastFrameAt: null, wakeAt: 0, endedAt: null, plan: [], cursor: 0
  }
}

export function isTextRevealActive(state: TextRevealState): boolean {
  return state.visibleLength < state.text.length || state.fading.length > 0
}

export function completeTextReveal(state: TextRevealState): TextRevealState {
  if (!isTextRevealActive(state) && state.lastFrameAt === null && state.endedAt === null) return state
  return createTextReveal(state.text, state.streaming, 0, state)
}

export function retargetTextReveal(
  state: TextRevealState, text: string, streaming: boolean, now: number,
  hidden: boolean, options?: RevealOptions
): TextRevealState {
  const fadeMs = options?.fadeMs ?? state.fadeMs
  const unit = options?.unit ?? state.unit
  // Handoff may already have toggled streaming on a plan with a held live suffix.
  const needsFinalPlan = !streaming && (state.plan.at(-1)?.end ?? state.visibleLength) < text.length
  if (!needsFinalPlan && state.text === text && state.streaming === streaming &&
    state.fadeMs === fadeMs && state.unit === unit) return hidden ? completeTextReveal(state) : state
  if (hidden || !text.startsWith(state.text) || (streaming && !state.streaming) ||
    (!streaming && !isTextRevealActive(state)) || text.length - state.visibleLength >= MAX_REVEAL_BACKLOG) {
    return createTextReveal(text, streaming, now, { fadeMs, unit })
  }
  const plan = planReveal(text, state.visibleLength, streaming, unit)
  return {
    ...state, text, streaming, fadeMs, unit, plan, cursor: 0,
    lastFrameAt: plan.length ? state.lastFrameAt ?? now : null,
    wakeAt: plan.length ? 0 : Infinity,
    endedAt: streaming ? null : state.endedAt ?? now
  }
}

const cjk = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u
const closing = /^[\p{Pe}\p{Pf}，。！？；：、,.!?;:…'"”’]/u
const stop = /^[,.;:!?，。；：！？]/u

function prose(text: string, from: number, to: number, final: boolean, unit: RevealUnit, spans: Span[]): void {
  if (from >= to) return
  const part = text.slice(from, to)
  let start = from
  const emit = (end: number, grouped = true) => {
    if (end > start) spans.push({ offset: start, end, grouped })
    start = end
  }
  const segments = graphemes ? graphemes.segment(part) : Array.from(part, segment => ({ segment }))
  let i = from
  let url = false
  let wordStart = from
  let closed = false
  for (const { segment } of segments) {
    const end = i + segment.length
    const space = !segment.trim()
    const asian = cjk.test(segment)
    if (unit === 'grapheme') emit(end, false)
    else if (unit === 'word') {
      if (space || asian) {
        emit(i)
        emit(end)
      } else if (closing.test(segment) && i === start) {
        const prior = spans.at(-1)
        if (prior?.grouped && i > from) prior.end = start = end
        else if (i > 0 && (cjk.test(text[i - 1]) || closing.test(text[i - 1]))) emit(end)
      }
    } else {
      if (closed && !closing.test(segment)) {
        emit(i)
        closed = false
      }
      if (space || asian || /[，。；：！？]/u.test(segment)) {
        url = false
        wordStart = end
      } else if (i === wordStart) {
        url = /^(?:https?:(?:\/\/|\/?$)|[a-z][\w+.-]*:\/\/|www\.)/i.test(text.slice(i, i + 32))
      }
      if (stop.test(segment) && (!url || (/[.,;!]/.test(segment) && /\s/.test(text[end] ?? '')))) {
        const next = text[end] ?? ''
        const numeric = /[.,:]/.test(segment) && /\d/.test(text[i - 1] ?? '') &&
          (/\d/.test(next) || (!next && !final))
        const dotted = segment === '.' && /[\w-]/.test(text[i - 1] ?? '') && /[\w-]/.test(next)
        if (!numeric && !dotted) closed = true
      }
    }
    i = end
  }
  if (final || closed) emit(to)
}

/** Build once per input change, not per animation frame. Keep offsets in Markdown source space. */
function planReveal(text: string, from: number, streaming: boolean, unit: RevealUnit): Span[] {
  const spans: Span[] = []
  let lineStart = from ? text.lastIndexOf('\n', from - 1) + 1 : 0
  let fence = ''
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/gm
  for (const match of text.slice(0, lineStart).matchAll(marker)) {
    if (!fence) fence = match[1]
    else if (match[1].startsWith(fence) && !match[2].trim()) fence = ''
  }
  let table = false
  if (lineStart) {
    const previous = text.slice(text.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1)
    table = previous.includes('|')
  }
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart)
    const end = newline < 0 ? text.length : newline + 1
    const line = text.slice(lineStart, end)
    const start = Math.max(from, lineStart)
    const complete = newline >= 0 || !streaming
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    const row = /^\s*\|/.test(line) || (line.includes('|') && !line.includes('`') &&
      (table || !complete || /^\s*\|?\s*:?-+\s*:?\s*\|/.test(text.slice(end))))
    if (fence) {
      prose(text, start, end, complete, 'grapheme', spans)
      if (opening?.startsWith(fence) && line.trim() === opening) fence = ''
    } else if (opening || (row && !table)) {
      if (complete) spans.push({ offset: start, end, grouped: true })
      fence = opening ?? ''
    } else if (row || /^ {4}|^\t/.test(line)) {
      prose(text, start, end, complete, 'grapheme', spans)
    } else if (!complete && /^ {0,3}(`{1,2}|~{1,2})$/.test(line)) {
      break // A fence marker itself may be split across chunks.
    } else {
      let pos = start
      for (const code of line.matchAll(/(`+)[^`]*?(?:\1|$)/g)) {
        const left = lineStart + code.index
        const right = left + code[0].length
        if (right <= pos) continue
        prose(text, pos, left, true, unit, spans)
        prose(text, Math.max(pos, left), right, true, 'grapheme', spans)
        pos = right
      }
      prose(text, pos, end, complete, unit, spans)
    }
    table = row && !fence
    lineStart = end
  }
  return spans
}

export function advanceTextReveal(state: TextRevealState, now: number): TextRevealState {
  const { plan, cursor, endedAt, visibleLength, fading } = state
  const backlog = state.text.length - visibleLength
  if (cursor >= plan.length) {
    const last = fading.at(-1)
    if (last && last.birth + state.fadeMs > now) return state
    if (!backlog) return completeTextReveal(state)
    return last ? { ...state, fading: [], lastFrameAt: null } : state
  }
  const previous = state.lastFrameAt ?? endedAt ?? now
  if (now <= previous && (endedAt === null || now < endedAt + MAX_FINISH_MS)) return state
  const dt = Math.max(0, now - previous) / 1000
  const target = Math.max(0.4 * SPEED, backlog / 0.4)
  const rate = state.rate + (target - state.rate) * Math.min(1, dt * 5)
  const deadline = endedAt === null ? Infinity : endedAt + MAX_FINISH_MS
  // Recompute a minimum drain from the remaining time, even after dropped frames.
  const drainRate = endedAt === null ? 0 : (backlog - state.credit) * 1000 / Math.max(1, deadline - previous)
  let credit = now >= deadline || dt >= 1 ? backlog : state.credit + Math.max(rate, drainRate) * dt
  let next = cursor
  let to = visibleLength
  // Borrow against the next frames rather than splitting the last unit.
  while (next < plan.length && credit >= 1) {
    const span = plan[next++]
    credit -= span.end - to
    to = span.end
  }
  const waiting = next === plan.length
  const clock = {
    rate, credit: waiting ? 0 : credit, lastFrameAt: waiting ? null : now,
    wakeAt: waiting ? Infinity : 0
  }
  if (next === cursor) return { ...state, ...clock }
  const live = fading.findIndex(entry => entry.birth + state.fadeMs > now)
  const births = live < 0 ? [] : fading.slice(live)
  for (let i = cursor; i < next; i++) {
    const { offset, end, grouped } = plan[i]
    births.push(grouped ? { offset, end, birth: now } : { offset, birth: now })
  }
  return { ...state, ...clock, cursor: next, visibleLength: to, fading: births }
}

export function visibleTextForTypewriter(text: string, visibleLength: number): string {
  const length = Math.max(0, Math.min(visibleLength, text.length))
  if (!length || length === text.length) return text.slice(0, length)
  const segment = graphemes?.segment(text).containing(length - 1)
  return segment ? text.slice(0, segment.index + segment.segment.length) : text
}
