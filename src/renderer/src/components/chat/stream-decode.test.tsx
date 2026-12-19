// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { StreamDecodeScope } from './StreamDecodeScope'
import { StreamCodeDecode } from './StreamCodeDecode'
import { StreamFadeChar } from './StreamFadeChar'
import { decodeGlyph, decodeTail } from './stream-decode'

const frames = new Set<FrameRequestCallback>()
vi.mock('./stream-frame', () => ({
  requestStreamFrame(callback: FrameRequestCallback) {
    frames.add(callback)
    return () => frames.delete(callback)
  }
}))

function frame(time: number) {
  const pending = [...frames]
  frames.clear()
  pending.forEach(callback => callback(time))
}

afterEach(() => {
  frames.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.streamingTextEffect
})

describe('stream decode', () => {
  it('keeps only seven complete graphemes, including joined emoji and combining marks', () => {
    expect(decodeTail('')).toEqual([])
    expect(decodeTail('old👩‍💻é中文abc').map(part => part.segment)).toEqual(['👩‍💻', 'é', '中', '文', 'a', 'b', 'c'])
  })

  it('selects reproducible substitutes from the matching width pool', () => {
    for (let tick = 0; tick < 20; tick++) {
      expect(decodeGlyph('中', 4, tick)).toMatch(/\p{Script=Han}/u)
      for (const glyph of '![]-') expect('il1!:;|.').toContain(decodeGlyph(glyph, 4, tick))
      expect('acenorsuvxz0235689=+*').toContain(decodeGlyph('Q', 4, tick))
      expect(decodeGlyph('Q', 4, tick)).toBe(decodeGlyph('Q', 4, tick))
    }
  })

  it('shares one clock across reasoning words and restores the original text progressively', () => {
    vi.spyOn(performance, 'now').mockReturnValue(0)
    const host = document.createElement('div')
    const root = createRoot(host)
    flushSync(() => root.render(
      <StreamDecodeScope>
        <StreamFadeChar node={{ properties: { dataBirth: 0, dataOffset: 0 } }}>abcd</StreamFadeChar>
        <StreamFadeChar node={{ properties: { dataBirth: 0, dataOffset: 4 } }}>efgh</StreamFadeChar>
      </StreamDecodeScope>
    ))
    expect(frames.size).toBe(1)
    frame(0)
    expect(host.textContent).toBe('abcdefgh')
    expect(host.querySelectorAll('[data-decode]')).toHaveLength(7)
    expect(host.querySelector('[data-decode]')?.textContent).toBe('b')
    frame(55)
    expect(host.querySelectorAll('[data-decode]')).toHaveLength(6)
    frame(385)
    expect(host.querySelector('[data-decode]')).toBeNull()
    expect(host.textContent).toBe('abcdefgh')
    expect(frames.size).toBe(0)
    root.unmount()
  })

  it.each(['off', 'fade', 'soft-edge', 'reduced'])('leaves the %s setting alone', effect => {
    if (effect === 'reduced') {
      vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    } else {
      document.documentElement.dataset.streamingTextEffect = effect
    }
    const host = document.createElement('div')
    const root = createRoot(host)
    flushSync(() => root.render(
      <StreamDecodeScope>
        <StreamFadeChar node={{ properties: { dataBirth: performance.now(), dataOffset: 0 } }}>new</StreamFadeChar>
      </StreamDecodeScope>
    ))
    expect(host.querySelector('.ds-stream-char')?.textContent).toBe('new')
    expect(frames.size).toBe(0)
    root.unmount()
  })

  it('decorates only appended code, retaining token colors and deadlines across Shiki updates', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const body = { current: document.createElement('div') }
    const root = createRoot(document.createElement('div'))
    function render(code: string, html: string) {
      body.current.innerHTML = html
      flushSync(() => root.render(<StreamCodeDecode body={body} html={html} code={code} />))
    }
    render('x', '<pre>x</pre>')
    expect(frames.size).toBe(0)
    render('x<&', '<pre>x&lt;&amp;</pre>')
    frame(0)
    expect(body.current.querySelectorAll('[data-decode]')).toHaveLength(2)
    now.mockReturnValue(220)
    render('x<&', '<pre><span style="color:red">x&lt;</span><span>&amp;</span></pre>')
    frame(220)
    expect(body.current.textContent).toBe('x<&')
    expect(body.current.querySelector('[style] [data-decode]')?.textContent).toBe('<')
    frame(385)
    expect(body.current.querySelector('[data-decode]')).toBeNull()
    expect(body.current.querySelector('pre > span')?.getAttribute('style')).toBe('color:red')
    render('replacement', '<pre>replacement</pre>')
    expect(frames.size).toBe(0)
    root.unmount()
  })
})
