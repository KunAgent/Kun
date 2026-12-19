import { describe, expect, it, vi } from 'vitest'
import {
  advanceTextReveal,
  createTextReveal,
  retargetTextReveal,
  visibleTextForTypewriter
} from './assistant-text-reveal'

describe('stream boundaries', () => {
  it('waits for whitespace even across a long stall, then reveals the whole word', () => {
    const pending = retargetTextReveal(createTextReveal('', true), 'unfin', true, 0, false)
    expect(advanceTextReveal(pending, 5000).visibleLength).toBe(0)
    const ready = retargetTextReveal(pending, 'unfinished next', true, 5000, false)
    const frame = advanceTextReveal(ready, 5020)
    expect(frame.text.slice(0, frame.visibleLength)).toBe('unfinished')
    expect(advanceTextReveal(frame, 6000).visibleLength).toBe(11)
  })

  it('attaches closing punctuation to individual CJK characters', () => {
    const state = retargetTextReveal(createTextReveal('', true), '好！”再见', true, 0, false)
    expect(advanceTextReveal(state, 16).visibleLength).toBe(3)
  })

  it.each(Array.from('，。；：！？,.;:!?'))('waits for phrase delimiter %s and drains an unfinished suffix', stop => {
    const base = createTextReveal('', true, 0, { unit: 'phrase' })
    const pending = retargetTextReveal(base, '你好 world', true, 0, false)
    expect(advanceTextReveal(pending, 2000).visibleLength).toBe(0)
    const phrase = `${pending.text}${stop}”`
    const ready = retargetTextReveal(pending, `${phrase}剩余`, true, 2000, false)
    const shown = advanceTextReveal(ready, 2200)
    expect(shown.visibleLength).toBe(phrase.length)
    expect(shown.fading).toEqual([{ offset: 0, end: phrase.length, birth: 2200 }])
    const stopped = retargetTextReveal(shown, ready.text, false, 2200, false)
    expect(advanceTextReveal(stopped, 2500).visibleLength).toBe(ready.text.length)
  })

  it('does not split a decimal, a timestamp or a URL query across chunks', () => {
    let state = createTextReveal('', true, 0, { unit: 'phrase' })
    for (const chunk of ['值 1,', '234.', '56 at 12:', '34 https:', '//a.b/p?q=1,2']) {
      state = retargetTextReveal(state, state.text + chunk, true, 0, false)
      expect(advanceTextReveal(state, 1000).visibleLength).toBe(0)
    }
    const done = retargetTextReveal(state, `${state.text}。`, true, 1000, false)
    expect(advanceTextReveal(done, 1016).visibleLength).toBe(done.text.length)
  })

  it.each(['word', 'phrase', 'grapheme'] as const)('holds Markdown headers and types data by grapheme in %s mode', unit => {
    for (const header of ['```typescript', '~~~js', '| A | B |']) {
      const base = createTextReveal('', true, 0, { unit })
      const held = retargetTextReveal(base, header, true, 0, false)
      expect(advanceTextReveal(held, 500).visibleLength).toBe(0)
      const opened = retargetTextReveal(held, `${header}\n`, true, 500, false)
      const first = advanceTextReveal(opened, 516)
      expect(first.visibleLength).toBe(header.length + 1)
      const body = header.startsWith('|') ? '|---|---|\n| text |' : 'const value = 1.2;'
      const next = retargetTextReveal(first, first.text + body, true, 520, false)
      expect(advanceTextReveal(next, 536).visibleLength).toBe(first.visibleLength + 1)
    }
    const inline = retargetTextReveal(createTextReveal('', true, 0, { unit }), '`a.b;`', true, 0, false)
    expect(advanceTextReveal(inline, 16).visibleLength).toBe(1)
  })
})

describe('Unicode text reveal', () => {
  it.each(['a\u0302', '\u{1f469}\u200d\u{1f4bb}', '\u{1f44d}\u{1f3fd}', '\u{1f1e8}\u{1f1f3}', '\u0915\u094d\u0937'])(
    'never reveals part of the cluster %s', (cluster) => {
      const prefix = 'already received '.repeat(10_000)
      const text = `${prefix}${cluster} end`
      for (let index = 1; index <= cluster.length; index += 1) {
        expect(visibleTextForTypewriter(text, prefix.length + index)).toBe(`${prefix}${cluster}`)
      }
    }
  )

  it('looks up the boundary directly rather than iterating through the historical prefix', () => {
    const original = Intl.Segmenter.prototype.segment
    let indexedLookups = 0
    const spy = vi.spyOn(Intl.Segmenter.prototype, 'segment').mockImplementation(function (this: Intl.Segmenter, input) {
      const segments = original.call(this, input)
      return {
        containing(index?: number) {
          indexedLookups += 1
          return segments.containing(index)
        },
        [Symbol.iterator]() { throw new Error('must not walk the entire preceding text') }
      }
    })
    try {
      const prefix = 'history '.repeat(20_000)
      expect(visibleTextForTypewriter(`${prefix}a\u0302 end`, prefix.length + 1)).toBe(`${prefix}a\u0302`)
      expect(indexedLookups).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('handles an appended combining mark without exposing an incomplete cluster', () => {
    let state = createTextReveal('a', true)
    state = retargetTextReveal(state, 'a\u0302 followed by more text', true, 0, false)
    expect(visibleTextForTypewriter(state.text, state.visibleLength)).toBe('a\u0302')
    state = advanceTextReveal(state, 16)
    expect(visibleTextForTypewriter(state.text, state.visibleLength).startsWith('a\u0302')).toBe(true)
  })
})
