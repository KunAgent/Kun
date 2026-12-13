import { JSDOM } from 'jsdom'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DesignGlyph, exportDesignGlyph, loadIconLibrary } from './design-icon-library'
import { describe, expect, it } from 'vitest'
import {
  buildHtmlElementPickScript,
  normalizeHtmlElementPickResult
} from '../components/design/canvas/html-frame/html-element-pick'
import type { DesignHtmlElementContext } from './design-composer-context'
import { editDesignIcon } from './design-icon-edit'

const svg = '<svg data-kun-icon="kubai-line:settings" data-kun-icon-instance="ki-demo" aria-hidden="true" viewBox="0 0 24 24"><mask id="ki-demo-mask"><path d="M0 0h24v24H0z"/></mask><g mask="url(#ki-demo-mask)"><path d="M1 1h22"/></g></svg>'
const oldIcon = '<svg viewBox="0 0 24 24"><path d="M1 2" /></svg>'

// Execute the real guest serializer against the selected node, including its
// structural fallback, CSS escaping, and outerHTML truncation.
function pick(source: string, hit: string, occurrence = 0): DesignHtmlElementContext {
  const { window } = new JSDOM(source)
  try {
    const element = window.document.querySelectorAll(hit)[occurrence]
    if (!element) throw new Error(`Missing fixture node ${hit} at ${occurrence}`)
    Object.defineProperty(window.document, 'elementFromPoint', { value: () => element })
    const script = buildHtmlElementPickScript({ x: 10, y: 10 })
    const run = new Function('window', 'document', `return ${script}`)
    const candidate = normalizeHtmlElementPickResult(run(window, window.document))?.chain[0]
    if (!candidate) throw new Error(`Guest refused fixture node ${hit}`)
    const { selector: picked, tagName, text, html } = candidate
    return { artifactId: 'fixture', artifactTitle: 'Fixture', artifactRelativePath: 'fixture.html', selector: picked, tagName, text, html }
  } finally {
    window.close()
  }
}

describe('editDesignIcon', () => {
  it.each([['tabler', 'file-isr'], ['bi', 'apple'], ['ph', 'magnifying-glass-duotone']] as const)(
    'allows repeated HTML replacements with an exported %s SVG', async (collection, name) => {
      const icon = (await loadIconLibrary(collection)).find(entry => entry.name === name)!
      const dom = new JSDOM(renderToStaticMarkup(createElement(DesignGlyph, {
        icon, style: { size: 24, color: '#336699', stroke: 1.8, variant: 'outline' }
      })))
      try {
        const exported = exportDesignGlyph(dom.window.document.querySelector('svg')!)
        const source = `<button>${oldIcon} Run</button>`
        const result = editDesignIcon(source, pick(source, 'button'), exported)
        expect(result).toEqual({ ok: true, content: source.replace(oldIcon, exported) })
        if (!result.ok) return
        const replaced = editDesignIcon(result.content, pick(result.content, 'svg'), svg)
        if (!replaced.ok) throw new Error(replaced.reason)
        // Preserving aria-hidden can change the order of SVG attributes.
        const actual = new JSDOM(replaced.content)
        const expected = new JSDOM(source.replace(oldIcon, svg))
        try {
          expect(actual.window.document.body.isEqualNode(expected.window.document.body)).toBe(true)
        } finally {
          actual.window.close()
          expected.window.close()
        }
      } finally { dom.window.close() }
    }
  )

  it('inserts at the beginning of only the picked repeated button, preserving original source', () => {
    const source = "<!DOCTYPE html>\r\n<!-- <button>Run</button> -->\r\n<main><button>Run</button><p>separator</p><BUTTON  aria-label='R&amp;D'>Run</BUTTON></main>"
    const selection = pick(source, 'button', 1)
    expect(selection.selector).toBe('body > main:nth-of-type(1) > button:nth-of-type(2)')
    expect(editDesignIcon(source, selection, svg)).toEqual({ ok: true, content: source.replace('>Run</BUTTON>', `>${svg}Run</BUTTON>`) })
  })

  it('replaces the single unmarked SVG in a control and preserves its surrounding markup', () => {
    const source = `<button id="settings" aria-describedby="hint"><span>${oldIcon}</span> Settings</button><p id="hint">More</p>`
    expect(editDesignIcon(source, pick(source, 'button'), svg)).toEqual({ ok: true, content: source.replace(oldIcon, svg) })
  })

  it('rejects control-level ambiguity but can replace the SVG containing an explicitly picked path', () => {
    const source = `<button>Change ${oldIcon}${oldIcon}</button>`
    const selection = pick(source, 'path', 1)
    expect(selection.selector).toBe('body > button:nth-of-type(1) > svg:nth-of-type(2) > path:nth-of-type(1)')
    expect(editDesignIcon(source, pick(source, 'button'), svg)).toEqual({ ok: false, reason: 'ambiguous' })
    expect(editDesignIcon(source, selection, svg)).toEqual({ ok: true, content: `<button>Change ${oldIcon}${svg}</button>` })
  })

  it('replaces a previously inserted icon instead of adding a second one', () => {
    const source = `<button>${svg}Settings</button>`
    const replacement = svg.replaceAll('ki-demo', 'ki-next')
    const result = editDesignIcon(source, pick(source, 'button'), replacement)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const { window } = new JSDOM(result.content)
    try {
      expect(window.document.querySelectorAll('button > svg')).toHaveLength(1)
      expect(window.document.querySelector('button > svg')?.getAttribute('data-kun-icon-instance')).toBe('ki-next')
      expect(window.document.querySelector('svg mask')?.id).toBe('ki-next-mask')
      expect(window.document.querySelector('svg g')?.getAttribute('mask')).toBe('url(#ki-next-mask)')
    } finally {
      window.close()
    }
  })

  it('preserves accessible attributes, ID and referenced SVG title during replacement', () => {
    const source = `<svg id='old' aria-labelledby = 'title' role='img' viewBox="0 0 24 24"><title id='title'>A &amp; B</title><path d='M0 0'/></svg>`
    const result = editDesignIcon(source, pick(source, 'svg'), svg)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain(" id='old' aria-labelledby = 'title' role='img'")
    expect(result.content).toContain("<title id='title'>A &amp; B</title>")
    expect(result.content).not.toContain('aria-hidden')
    expect(result.content).toContain('mask="url(#ki-demo-mask)"')
  })

  it('uses an escaped ID and preserves entities, non-ASCII and angle brackets', () => {
    const source = `<button id='a:b.c[1]' title='x > y &amp; z'>🛠 设置 &lt;&amp;&gt;</button>`
    const selection = pick(source, 'button')
    expect(selection.selector).toBe('#a\\:b\\.c\\[1\\]')
    expect(editDesignIcon(source, selection, svg)).toEqual({ ok: true, content: source.replace('>🛠', `>${svg}🛠`) })
  })

  it('handles CSS.escape numeric escapes and source-id selectors', () => {
    const source = `<button id='9set'>Settings</button><button data-kun-source-id='prefs:advanced'>Advanced</button>`
    expect(editDesignIcon(source, { ...pick(source, 'button'), selector: '#\\39 set' }, svg)).toEqual({ ok: true, content: source.replace('>Settings', `>${svg}Settings`) })
    const selection = pick(source, 'button', 1)
    expect(selection.selector).toBe('[data-kun-source-id="prefs\\:advanced"]')
    expect(editDesignIcon(source, selection, svg)).toEqual({ ok: true, content: source.replace('>Advanced', `>${svg}Advanced`) })
  })

  it('uses a truncated snapshot only for verification and finds an icon beyond that prefix', () => {
    const beginning = `<button aria-label="Settings" title="${'x'.repeat(1500)}">Settings `
    const source = `${beginning}${oldIcon}<span>尾部</span></button>\n<!--end-->`
    const selection = pick(source, 'button')
    expect(selection.html).toHaveLength(1200)
    expect(selection.html).not.toContain('<svg')
    expect(editDesignIcon(source, selection, svg)).toEqual({ ok: true, content: source.replace(oldIcon, svg) })
  })

  it('rejects stale content, duplicate ids, removed elements and selectors outside the picker grammar', () => {
    const source = '<button id="target">Previous</button>'
    const selection = pick(source, 'button')
    expect(editDesignIcon(source.replace('Previous', 'Current'), selection, svg)).toEqual({ ok: false, reason: 'missing' })
    expect(editDesignIcon(source + source, selection, svg)).toEqual({ ok: false, reason: 'ambiguous' })
    expect(editDesignIcon('', selection, svg)).toEqual({ ok: false, reason: 'missing' })
    expect(editDesignIcon(source, { ...selection, selector: 'button' }, svg)).toEqual({ ok: false, reason: 'unsupported' })
  })

  it('rejects a formerly valid pick after its ancestor becomes sensitive', () => {
    const source = '<div><button>Go</button></div>'
    expect(editDesignIcon(source.replace('<div>', '<div data-kun-sensitive>'), pick(source, 'button'), svg))
      .toEqual({ ok: false, reason: 'unsupported' })
  })

  it.each([
    ['a hidden ancestor', '<div hidden><button>Go</button></div>', 'button'],
    ['an inline-hidden control', '<button style="display: none !important">Go</button>', 'button'],
    ['editable content', '<div contenteditable><button>Go</button></div>', 'button'],
    ['a script', '<script id="target">const text = "Go";</script>', 'script'],
    ['a script inside an SVG', '<svg viewBox="0 0 24 24"><script>0</script><path /></svg>', 'path'],
    ['an event handler', '<button onclick="run()">Go</button>', 'button'],
    ['dynamic bindings', '<button v-if="show">Go</button>', 'button'],
    ['unresolved template text', '<button>{{ label }}</button>', 'button'],
    ['a non-icon SVG', '<button><svg width="400" height="300" viewBox="0 0 24 24"><path /></svg>Go</button>', 'button'],
    ['a large inline CSS SVG', '<svg style="width: 600px" viewBox="0 0 24 24"><path /></svg>', 'svg'],
    ['foreign SVG content', '<svg width="24" height="24"><foreignObject><div>Go</div></foreignObject></svg>', 'svg'],
    ['a malformed element with no source end tag', '<button>Go', 'button'],
    ['a void form control', '<input type="submit" value="Go">', 'input'],
    ['a blank control', '<button>  </button>', 'button'],
    ['an arbitrary layout container', '<main>Go</main>', 'main']
  ])('does not edit %s', (_label, source, target) => {
    expect(editDesignIcon(source, pick(source, target), svg)).toEqual({ ok: false, reason: 'unsupported' })
  })
})
