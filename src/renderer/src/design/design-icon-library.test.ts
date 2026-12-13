import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { DesignGlyph, exportDesignGlyph, loadIconLibrary, type LibraryIcon } from './design-icon-library'
import { searchDesignIcons } from './design-icon-catalog'

function render(icon: LibraryIcon): string {
  return renderToStaticMarkup(createElement(DesignGlyph, {
    icon, style: { size: 18, color: '#336699', stroke: 1.8, variant: 'solid-tint' }
  }))
}

describe('Design icon library', () => {
  it.each([
    ['kubai-line', 'search', '搜索', 68, 24],
    ['lucide', 'trash-2', '删除', 1636, 24],
    ['heroicons', 'home-16-solid', '首页', 1288, 16],
    ['radix-icons', 'magnifying-glass', '搜索', 332, 15],
    ['tabler', 'home-filled', '首页 填充', 6934, 24],
    ['ph', 'magnifying-glass-duotone', '搜索 双色', 9072, 256],
    ['bi', 'gear-fill', '设置 实心', 2078, 16]
  ] as const)('loads and searches %s offline', async (collection, name, query, count, viewBox) => {
    const icons = await loadIconLibrary(collection)
    expect(icons).toHaveLength(count)
    expect(new Set(icons.map(item => item.id)).size).toBe(count)
    const id = `${collection}:${name}`
    const first = searchDesignIcons(icons, id)[0]
    expect(first.id).toBe(id)
    expect(searchDesignIcons(icons, query)).toContain(first)
    const svg = render(first)
    expect(svg).toContain(`data-kun-icon="${id}"`)
    expect(svg).toContain(`viewBox="0 0 ${viewBox} ${viewBox}"`)
    expect(svg).toContain('width="18"')
    expect(svg).toContain('#336699')
  })

  it('keeps all bundled Iconify paths local and passive', async () => {
    for (const collection of ['heroicons', 'radix-icons', 'tabler', 'ph', 'bi'] as const) {
      const icons = await loadIconLibrary(collection)
      for (const { drawing, id } of icons) {
        expect(drawing!.body, id).toMatch(/<(?:path|rect|circle)\b/)
        expect(drawing!.body, id).not.toMatch(/<(?!\/?(?:path|g|circle|rect|mask|defs)\b)|\bhref=|\bon\w+=|url\((?!#)/i)
      }
    }
  })

  it('exports instance-local IDs and leaves the preview unchanged', async () => {
    for (const [collection, name] of [['radix-icons', 'panel-left'], ['kubai-line', 'folder']] as const) {
      const icon = (await loadIconLibrary(collection)).find(item => item.name === name)!
      const dom = new JSDOM(render(icon))
      try {
        const preview = dom.window.document.querySelector('svg')!
        const first = exportDesignGlyph(preview)
        const second = exportDesignGlyph(preview)
        expect(first).not.toBe(second)
        expect(first).toContain('data-kun-icon-instance="ki-')
        expect(preview.hasAttribute('data-kun-icon-instance')).toBe(false)
        if (collection === 'radix-icons') expect(first).toContain('url(#ki-')
        for (const [, id] of first.matchAll(/url\(#([\w-]+)\)/g)) {
          expect(first).toContain(`id="${id}"`)
          expect(second).not.toContain(id)
        }
      } finally { dom.window.close() }
    }
  })
})
