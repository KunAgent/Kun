// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const recorder = vi.hoisted(() => ({
  /** Every parse Streamdown would run, in order. */
  parses: [] as string[],
  /** Length of the `remarkPlugins` array each parse received. */
  remarkPluginCounts: [] as number[],
  /** Instance counter: only moves when React remounts the element. */
  nextMount: 1
}))

// Counting the mocked renderer is how the test observes "re-parsed": a memo
// hit renders no Streamdown at all, and a remount gets a new mount id.
vi.mock('streamdown', async () => {
  const { createContext, createElement: element, memo, useState } = await import('react')
  const Streamdown = memo(function MockStreamdown({
    children,
    remarkPlugins
  }: {
    children?: string
    remarkPlugins?: readonly unknown[]
  }) {
    const [mountId] = useState(() => recorder.nextMount++)
    recorder.parses.push(typeof children === 'string' ? children : '')
    recorder.remarkPluginCounts.push(Array.isArray(remarkPlugins) ? remarkPlugins.length : 0)
    return element('div', { 'data-mount': mountId }, children)
  })
  return { Streamdown, StreamdownContext: createContext(null) }
})

import { splitAssistantMarkdown } from './assistant-markdown-blocks'
import { StreamdownAssistant } from './StreamdownAssistant'

const PREFIX = '# Findings\n\nFirst paragraph with `code`.\n\nSecond paragraph.'

describe('StreamdownAssistant block reuse', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    recorder.parses.length = 0
    recorder.remarkPluginCounts.length = 0
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  /** Renders one frame and returns exactly the parses that frame caused. */
  const frame = async (text: string): Promise<string[]> => {
    const from = recorder.parses.length
    await act(async () => root.render(createElement(StreamdownAssistant, { text, streaming: false })))
    return recorder.parses.slice(from)
  }

  const mounts = (): Array<string | null> =>
    [...container.querySelectorAll('[data-mount]')].map((node) => node.getAttribute('data-mount'))

  it('parses each closed block once and only re-parses the tail on growth', async () => {
    const first = await frame(PREFIX)
    const split = splitAssistantMarkdown(PREFIX)
    const closed = split.blocks.map((block) => block.text)
    expect(closed.length).toBeGreaterThan(0)
    expect([...new Set(first)]).toEqual([...closed, split.tail.text])

    for (const tail of [' More.', ' More still.', ' Done.']) {
      // Growth re-parses the tail and nothing else, once per frame.
      expect(await frame(PREFIX + tail)).toEqual([`${split.tail.text}${tail}`])
    }
  })

  it('keeps closed block instances and remounts only the settled tail', async () => {
    await frame(PREFIX)
    const before = mounts()
    expect(before).toHaveLength(splitAssistantMarkdown(PREFIX).blocks.length + 1)

    await frame(`${PREFIX} More.`)
    const after = mounts()

    expect(after).toHaveLength(before.length)
    // Closed blocks keep their instances; the settled tail keys on text length.
    expect(after.slice(0, -1)).toEqual(before.slice(0, -1))
    expect(after.at(-1)).not.toBe(before.at(-1))
  })

  it('renders every block in source order as the tail settles into a new block', async () => {
    await frame(PREFIX)
    const before = mounts()

    const parsed = await frame(`${PREFIX}\n\nThird paragraph.`)

    const text = container.textContent ?? ''
    expect(text).toContain('Findings')
    expect(text).toContain('First paragraph with `code`.')
    expect(text).toContain('Second paragraph.')
    expect(text).toContain('Third paragraph.')
    expect(text.indexOf('Findings')).toBeLessThan(text.indexOf('Third paragraph.'))
    // The tail that just closed is parsed again once, as the block before it,
    // and the only other parse is its new tail: source order, no re-parse of
    // the blocks above.
    expect(parsed.map((entry) => entry.trim())).toEqual(['Second paragraph.', 'Third paragraph.'])

    // The old tail became a closed block; the blocks above it are untouched.
    const after = mounts()
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2))
    expect(after).toHaveLength(before.length + 1)
  })

  it('keeps an open fence in the tail without dropping the text before it', async () => {
    const parsed = await frame('Intro.\n\n```ts\nconst a = 1')

    expect(parsed[0]).toBe('Intro.\n')
    expect(parsed.at(-1)).toContain('const a = 1')
    expect(container.textContent).toContain('Intro.')
    expect(container.textContent).toContain('const a = 1')
  })

  it('applies the reasoning comment filter to closed blocks as well as the tail', async () => {
    await act(async () => root.render(createElement(StreamdownAssistant, {
      text: 'Alpha.\n\nBeta.\n\nGamma.',
      streaming: false,
      hideHtmlComments: true
    })))

    // Two closed blocks plus a tail, each parsed with remark-gfm, the CJK
    // emphasis rule and the comment filter; without the flag only the first two.
    expect(recorder.parses.length).toBeGreaterThan(1)
    expect(recorder.remarkPluginCounts).toEqual(recorder.parses.map(() => 3))

    recorder.parses.length = 0
    recorder.remarkPluginCounts.length = 0
    await act(async () => root.render(createElement(StreamdownAssistant, {
      text: 'Alpha.\n\nBeta.\n\nGamma.',
      streaming: false
    })))
    expect(recorder.parses.length).toBeGreaterThan(1)
    expect(recorder.remarkPluginCounts).toEqual(recorder.parses.map(() => 2))
  })
})
