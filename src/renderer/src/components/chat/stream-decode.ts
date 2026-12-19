import { requestStreamFrame } from './stream-frame'

const WIDTH = 7
const TICK = 55
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Walk backwards so a large paste never needs a span per source character.
export function decodeTail(text: string) {
  const segments = segmenter.segment(text)
  const tail: Array<{ index: number; segment: string }> = []
  let end = text.length
  while (end && tail.length < WIDTH) {
    const part = segments.containing(end - 1)
    if (!part) break
    tail.unshift({ index: part.index, segment: part.segment })
    end = part.index
  }
  return tail
}

export function decodeGlyph(text: string, position: number, tick: number): string {
  const pool = /^[ijl ftrI1!.,;:'"|()\[\]-]$/.test(text) ? 'il1!:;|.'
    : /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)
      ? '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分'
      : 'acenorsuvxz0235689=+*'
  const hash = Math.imul(position + 1, 0x9e3779b1) ^ Math.imul(tick, 0x85ebca6b)
  return pool[((hash ^ (hash >>> 16)) >>> 0) % pool.length]
}

export type DecodeCell = {
  el: HTMLElement
  position: number
  birth: number
  onSettled?: () => void
}

function clear(el: HTMLElement): void {
  delete el.dataset.decode
  delete el.dataset.decodePending
  el.style.removeProperty('--ds-decode-t')
}

/** One clock per stream, not per grapheme. Birth times survive Markdown/Shiki remounts. */
export function createDecodeTrack() {
  const cells = new Set<DecodeCell>()
  let cancel: (() => void) | undefined
  let lastTick = -1
  const paint = (now: number): void => {
    cancel = undefined
    const tick = Math.floor(now / TICK)
    if (lastTick !== tick) {
      lastTick = tick
      const visible = [...cells].filter(cell => cell.birth <= now)
        .sort((a, b) => b.birth - a.birth || b.position - a.position)
      const drift = Math.floor((now - (visible[0]?.birth ?? now)) / TICK)
      visible.forEach((cell, index) => {
        const { el, birth, position } = cell
        const distance = Math.max(index + drift, Math.floor((now - birth) / TICK))
        if (distance >= WIDTH) {
          clear(el)
          cells.delete(cell)
          cell.onSettled?.()
          return
        }
        delete el.dataset.decodePending
        el.style.setProperty('--ds-decode-t', String(distance / WIDTH))
        el.dataset.decode = decodeGlyph(el.textContent ?? '', position, tick)
      })
    }
    if (cells.size) cancel = requestStreamFrame(paint)
  }
  return (cell: DecodeCell): (() => void) => {
    if (performance.now() - cell.birth >= WIDTH * TICK) return () => undefined
    cells.add(cell)
    cell.el.dataset.decodePending = ''
    lastTick = -1
    cancel ??= requestStreamFrame(paint)
    return () => {
      cells.delete(cell)
      clear(cell.el)
      if (!cells.size) {
        cancel?.()
        cancel = undefined
      }
    }
  }
}
