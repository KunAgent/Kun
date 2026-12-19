import { describe, expect, it } from 'vitest'
import { stabilizeStreamingMarkdownTail } from './stabilize-streaming-markdown'

describe('stabilizeStreamingMarkdownTail', () => {
  it('auto-closes unfinished inline bold, strikethrough, and inline code at the tail end only', () => {
    expect(stabilizeStreamingMarkdownTail('This is **import')).toBe('This is **import**')
    expect(stabilizeStreamingMarkdownTail('Already **bold*')).toBe('Already **bold**')
    expect(stabilizeStreamingMarkdownTail('Strike ~~old text')).toBe('Strike ~~old text~~')
    expect(stabilizeStreamingMarkdownTail('Call `useState')).toBe('Call `useState`')
    expect(stabilizeStreamingMarkdownTail('Bold **`code')).toBe('Bold **`code`**')
  })

  it('never alters settled Markdown or offsets of preceding characters', () => {
    const settled = 'A **bold** word and `code` plus ~~gone~~.'
    expect(stabilizeStreamingMarkdownTail(settled)).toBe(settled)

    const live = 'Intro **streaming'
    const stabilized = stabilizeStreamingMarkdownTail(live)
    expect(stabilized.startsWith(live)).toBe(true)
  })

  it('leaves fenced code blocks, display math, GFM tables, lone backticks, and HTML comments untouched', () => {
    const fence = '```ts\nconst x = `open\n// **not bold'
    expect(stabilizeStreamingMarkdownTail(fence)).toBe(fence)

    const math = '$$\n\\alpha + **beta'
    expect(stabilizeStreamingMarkdownTail(math)).toBe(math)

    const table = '| Col A | Col B |\n| - | - |\n| **partial | val'
    expect(stabilizeStreamingMarkdownTail(table)).toBe(table)

    const openingFenceTicks = 'Hello\n\n``'
    expect(stabilizeStreamingMarkdownTail(openingFenceTicks)).toBe(openingFenceTicks)

    const comment = '**Thinking**\n\n<!-- partial'
    expect(stabilizeStreamingMarkdownTail(comment)).toBe(comment)
  })
})
