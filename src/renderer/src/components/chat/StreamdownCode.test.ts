import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import '../../i18n'
import { StreamdownCode } from './StreamdownCode'

describe('StreamdownCode fences', () => {
  it.each(['', 'plain', 'plaintext', 'text', 'TXT'])(
    'keeps text actions without a language header for "%s"', (language) => {
      const html = renderToStaticMarkup(createElement(StreamdownCode, {
        className: language ? `language-${language}` : undefined, 'data-block': true
      }, 'refactor(chat): simplify composer\n\n- Keep only Stop\n'))

      expect(html).toContain('data-language="plain text"')
      expect(html).not.toContain('ds-code-block-header')
      expect(html).toContain('refactor(chat): simplify composer')
      expect(html).toContain('- Keep only Stop')
      expect(html).toContain('Download text')
      expect(html).toContain('Copy text')
    }
  )

  it('shows the language and line count with a ten-line preview on first render', () => {
    const lines = Array.from({ length: 14 }, (_, i) => `.row-${i + 1} { left: 0; }`)
    const html = renderToStaticMarkup(createElement(StreamdownCode, {
      className: 'language-css', 'data-block': true
    }, lines.join('\r\n') + '\r\n'))

    expect(html).toContain('data-language="css"')
    expect(html).toContain('14 lines')
    expect(html).toContain('Download code')
    expect(html).toContain('Copy code')
    expect(html).toContain('.row-10 ')
    expect(html).not.toContain('.row-11 ')
    expect(html).toContain('Show 4 more lines')
  })

  it('hides empty plain text fenced blocks', () => {
    const html = renderToStaticMarkup(
      createElement(
        StreamdownCode,
        { className: 'language-text', 'data-block': true },
        '\n'
      )
    )

    expect(html).toBe('')
  })

  it('renders design_canvas fenced blocks as compact chips', () => {
    const html = renderToStaticMarkup(
      createElement(
        StreamdownCode,
        { className: 'language-design_canvas', 'data-block': true },
        '{ "action": "add_screen", "name": "Home" }'
      )
    )

    expect(html).toContain('Canvas ops')
    expect(html).not.toContain('add_screen')
  })

  it('renders recognized design canvas json fenced blocks as compact chips', () => {
    const html = renderToStaticMarkup(
      createElement(
        StreamdownCode,
        { className: 'language-json', 'data-block': true },
        '{ "action": "add_screen", "name": "Home" }'
      )
    )

    expect(html).toContain('Canvas ops')
    expect(html).not.toContain('add_screen')
  })

  it('keeps unrelated json fenced blocks as normal code', () => {
    const html = renderToStaticMarkup(
      createElement(
        StreamdownCode,
        { className: 'language-json', 'data-block': true },
        '{ "name": "Home" }'
      )
    )

    expect(html).toContain('ds-code-block-header')
    expect(html).toContain('json')
    expect(html).toContain('Home')
  })
})
