import { describe, expect, it } from 'vitest'
import { buildStreamingCodeHtml } from './streaming-code-html'
import { renderFallbackCodeHtml } from '../../lib/code-highlighting'

describe('buildStreamingCodeHtml', () => {
  it('preserves existing Shiki highlight markup while grafting newly streamed characters', () => {
    const baseHtml =
      '<pre class="shiki shiki-themes"><code><span class="line"><span style="color:#fa423e">const</span> a = 1</span></code></pre>'
    const result = buildStreamingCodeHtml({
      code: 'const a = 1\nconst b = 2',
      language: 'ts',
      base: { code: 'const a = 1', language: 'ts', html: baseHtml },
      previousVisibleLength: 16,
      animateTail: true
    })

    expect(result).toContain('<span style="color:#fa423e">const</span> a = 1')
    expect(result).toContain('<span class="line">cons<span class="ds-code-stream-tail">t b = 2</span></span>')
  })

  it('returns settled Shiki HTML verbatim with zero animation spans once caught up', () => {
    const baseHtml =
      '<pre class="shiki shiki-themes"><code><span class="line"><span style="color:#fa423e">const</span> x = 1</span></code></pre>'
    const result = buildStreamingCodeHtml({
      code: 'const x = 1',
      language: 'ts',
      base: { code: 'const x = 1', language: 'ts', html: baseHtml },
      previousVisibleLength: 11,
      animateTail: true
    })

    expect(result).toBe(baseHtml)
    expect(result).not.toContain('ds-code-stream-tail')
  })

  it('escapes HTML in grafted code deltas and strips fallback empty-line placeholder spaces', () => {
    const baseCode = 'line1\n'
    const result = buildStreamingCodeHtml({
      code: 'line1\n<script>alert(1)</script>',
      language: 'html',
      base: { code: baseCode, language: 'html', html: renderFallbackCodeHtml(baseCode) },
      previousVisibleLength: baseCode.length,
      animateTail: true
    })

    expect(result).not.toContain('<script>')
    expect(result).toContain('<span class="line"><span class="ds-code-stream-tail">&lt;script&gt;alert(1)&lt;/script&gt;</span></span>')
  })
})
