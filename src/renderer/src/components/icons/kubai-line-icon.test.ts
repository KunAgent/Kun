import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { KUBAI_LINE_DATA, type KubaiLineIconName } from './kubai-line-data'
import { KubaiLineIcon } from './kubai-line-icon'
import { KubaiCode, KubaiFolder, KubaiSend, KubaiSettings } from './kubai-main-icons'

describe('kubai-line icons (solid-tint)', () => {
  it('renders every bundled main-workbench icon with solid-tint markup', () => {
    const names = Object.keys(KUBAI_LINE_DATA) as KubaiLineIconName[]
    expect(names.length).toBeGreaterThanOrEqual(60)
    for (const name of names) {
      const html = renderToStaticMarkup(createElement(KubaiLineIcon, { name, size: 16 }))
      expect(html).toContain(`data-kubai-icon="${name}"`)
      expect(html).toContain('data-variant="solid-tint"')
      expect(html).toContain('viewBox="0 0 24 24"')
      expect(html).not.toContain('__K__')
    }
  })

  it('produces unique SVG mask/clip ids per rendered instance', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(KubaiFolder, { size: 16 }),
        createElement(KubaiFolder, { size: 16 })
      )
    )
    const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('supports Lucide-compatible props on named main-page icons', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(KubaiCode, { className: 'h-4 w-4', strokeWidth: 1.8 }),
        createElement(KubaiSettings, { size: 15 }),
        createElement(KubaiSend, { className: 'h-4 w-4', 'aria-label': 'Send' })
      )
    )
    expect(html).toContain('data-kubai-icon="code"')
    expect(html).toContain('data-kubai-icon="settings"')
    expect(html).toContain('aria-label="Send"')
    expect(html).toContain('width="15"')
  })

  it('renders all variants and picker stroke weights with dedicated weight snapshots', () => {
    const variants = ['solid-tint', 'outline', 'line-duo', 'fill'] as const
    const strokes = [1.5, 1.8, 2, 2.5] as const
    for (const [name, def] of Object.entries(KUBAI_LINE_DATA)) {
      expect(Object.keys(def.w)).toEqual(expect.arrayContaining(['1.5', '2', '2.5']))
      for (const variant of variants) {
        for (const strokeWidth of strokes) {
          const html = renderToStaticMarkup(
            createElement(KubaiLineIcon, { name: name as KubaiLineIconName, size: 16, variant, strokeWidth })
          )
          expect(html).toContain(`data-variant="${variant}"`)
          expect(html).toContain('<path ')
          expect(html).not.toContain('__K__')
        }
      }
    }
  })
})
