import { describe, expect, it } from 'vitest'
import {
  assistantMarkdownBlockKey,
  clipSplitToFade,
  rebaseFade,
  splitAssistantMarkdown
} from './assistant-markdown-blocks'

/** Blocks plus tail, in source order: the split may never drop or duplicate text. */
function pieces(text: string): string[] {
  const split = splitAssistantMarkdown(text)
  return [...split.blocks.map((block) => block.text), split.tail.text]
}

function expectLossless(text: string): void {
  const split = splitAssistantMarkdown(text)
  expect(pieces(text).join('')).toBe(text)
  let cursor = 0
  for (const block of [...split.blocks, split.tail]) {
    expect(block.start).toBe(cursor)
    cursor += block.text.length
  }
  expect(cursor).toBe(text.length)
}

describe('splitAssistantMarkdown', () => {
  it('cuts paragraphs on blank lines and keeps every character', () => {
    const text = 'First paragraph.\n\nSecond paragraph.\n\nThird.'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text.trim())).toEqual([
      'First paragraph.',
      'Second paragraph.'
    ])
    expect(split.tail.text.trim()).toBe('Third.')
    expectLossless(text)
  })

  it('keeps an unclosed fence in the tail instead of cutting inside it', () => {
    const text = 'Intro.\n\n```ts\nconst a = 1\n\nconst b = 2\n'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text.trim())).toEqual(['Intro.'])
    expect(split.tail.text).toContain('```ts')
    expect(split.tail.text).toContain('const b = 2')
    expectLossless(text)
  })

  it('closes a block on the line that ends a top-level fence', () => {
    const text = '```ts\nconst a = 1\n```\n\nTail line.'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text)).toEqual(['```ts\nconst a = 1\n```\n'])
    expect(split.tail.text.trim()).toBe('Tail line.')
    expectLossless(text)
  })

  it('keeps a GFM table in one block', () => {
    const text = '| Step | Result |\n| - | - |\n| 1 | ok |\n| 2 | ok |\n\nAfter the table.'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text.trim())).toEqual([
      '| Step | Result |\n| - | - |\n| 1 | ok |\n| 2 | ok |'
    ])
    expect(split.tail.text.trim()).toBe('After the table.')
    expectLossless(text)
  })

  it('does not cut a table in two when a blank line separates its rows', () => {
    const text = '| a | b |\n| - | - |\n\n| 1 | 2 |'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks).toEqual([])
    expect(split.tail.text).toBe(text)
    expectLossless(text)
  })

  it('does not restart a list on a blank line between its items', () => {
    const text = '1. first\n\n2. second\n\n3. third'
    expect(splitAssistantMarkdown(text).blocks).toEqual([])
    expectLossless(text)
  })

  it('ends a list block once a paragraph follows it', () => {
    const text = '- one\n\n- two\n\nDone.'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text.trim())).toEqual(['- one\n\n- two'])
    expect(split.tail.text.trim()).toBe('Done.')
    expectLossless(text)
  })

  it('keeps an indented fence inside the list item that contains it', () => {
    const text = '1. install\n\n   ```sh\n   npm ci\n   ```\n\n2. run'
    expect(splitAssistantMarkdown(text).blocks).toEqual([])
    expectLossless(text)
  })

  it('keeps display math in one block across blank lines', () => {
    const text = 'Formula:\n\n$$\n\\frac{a}{b}\n\n+ \\sqrt{x}\n$$\n\nAfter.'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text.trim())).toEqual([
      'Formula:',
      '$$\n\\frac{a}{b}\n\n+ \\sqrt{x}\n$$'
    ])
    expect(split.tail.text.trim()).toBe('After.')
    expectLossless(text)
  })

  it('closes a finished paragraph when the reply ends on a blank line', () => {
    const text = 'Settled paragraph.\n\n'
    const split = splitAssistantMarkdown(text)

    expect(split.blocks.map((block) => block.text)).toEqual(['Settled paragraph.\n'])
    expect(split.tail.text).toBe('\n')
    expectLossless(text)
  })

  it('never rewrites a block while the reply keeps growing', () => {
    const text = [
      '# Findings',
      '',
      'First paragraph with `code`.',
      '',
      '1. step one',
      '2. step two',
      '',
      '| Id | Name |',
      '| - | - |',
      '| 1 | Alpha |',
      '',
      '```ts',
      'const value = 1',
      '```',
      '',
      'Done.'
    ].join('\n')
    const emitted = new Map<number, string>()

    for (let end = 1; end <= text.length; end += 5) {
      const split = splitAssistantMarkdown(text.slice(0, end))
      const starts = new Set(split.blocks.map((block) => block.start))
      // A block that was handed to the renderer is never taken back.
      for (const start of emitted.keys()) expect(starts.has(start)).toBe(true)
      for (const block of split.blocks) {
        const previous = emitted.get(block.start)
        if (previous !== undefined) expect(block.text).toBe(previous)
        emitted.set(block.start, block.text)
      }
    }

    expect(emitted.size).toBeGreaterThan(1)
  })
})

describe('clipSplitToFade', () => {
  const text = 'One.\n\nTwo.\n\nThree tail'

  it('re-opens the blocks that still hold fading graphemes', () => {
    const split = splitAssistantMarkdown(text)
    expect(split.blocks).toHaveLength(2)

    const clipped = clipSplitToFade(split, split.blocks[1].start + 2)

    expect(clipped.blocks).toHaveLength(1)
    expect(clipped.tail.start).toBe(split.blocks[1].start)
    expect(clipped.tail.text).toBe(text.slice(split.blocks[1].start))
    expect([...clipped.blocks.map((block) => block.text), clipped.tail.text].join('')).toBe(text)
  })

  it('leaves the split alone when the fade starts inside the tail', () => {
    const split = splitAssistantMarkdown(text)
    expect(clipSplitToFade(split, text.indexOf('Three'))).toBe(split)
  })
})

describe('rebaseFade', () => {
  it('moves the snapshot onto tail-relative offsets', () => {
    const births = new Map([
      [10, 100],
      [11, 105],
      [12, 110]
    ])

    const rebased = rebaseFade({ fadeFrom: 10, births, now: 200, fadeMs: 180 }, 8)

    expect(rebased.fadeFrom).toBe(2)
    expect([...rebased.births.entries()]).toEqual([
      [2, 100],
      [3, 105],
      [4, 110]
    ])
    expect(rebased.now).toBe(200)
    expect(rebased.fadeMs).toBe(180)
  })

  it('drops graphemes that start before the tail', () => {
    const births = new Map([
      [0, 1],
      [9, 2]
    ])

    const rebased = rebaseFade({ fadeFrom: 0, births, now: 5, fadeMs: 180 }, 9)

    expect([...rebased.births.keys()]).toEqual([0])
    expect(rebased.fadeFrom).toBe(0)
  })

  it('returns the same snapshot for a tail that starts at the reply start', () => {
    const fade = { fadeFrom: 3, births: new Map([[3, 7]]), now: 9, fadeMs: 180 }
    expect(rebaseFade(fade, 0)).toBe(fade)
  })
})

describe('assistantMarkdownBlockKey', () => {
  it('keys identical source alike and separates reordered or changed blocks', () => {
    const key = assistantMarkdownBlockKey({ start: 0, text: 'Same.' }, 0)

    expect(assistantMarkdownBlockKey({ start: 12, text: 'Same.' }, 0)).toBe(key)
    expect(assistantMarkdownBlockKey({ start: 0, text: 'Same.' }, 1)).not.toBe(key)
    expect(assistantMarkdownBlockKey({ start: 0, text: 'Same!' }, 0)).not.toBe(key)
  })
})
