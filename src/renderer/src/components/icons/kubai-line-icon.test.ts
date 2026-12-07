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
})
