import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  markdownRehypePlugins,
  previewMarkdownUrlTransform
} from './workspace-file-preview-support'

function renderPreviewMarkdown(markdown: string): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm],
        rehypePlugins: markdownRehypePlugins,
        urlTransform: previewMarkdownUrlTransform
      },
      markdown
    )
  )
}

describe('workspace markdown preview sanitization (H43)', () => {
  it('strips dangerous raw HTML elements, inline styles, and event handlers', () => {
    const html = renderPreviewMarkdown([
      '<style>body { background: red; }</style>',
      '<script>window.__pwned = true</script>',
      '<iframe src="https://evil.example/frame">fallback</iframe>',
      '<webview src="https://evil.example/view"></webview>',
      '<form action="https://evil.example/steal"><input type="text" name="token" value="secret" /></form>',
      '<meta http-equiv="refresh" content="0;url=https://evil.example" />',
      '<object data="https://evil.example/obj"></object>',
      '<embed src="https://evil.example/emb" />',
      '<base href="https://evil.example/" />',
      '<link rel="stylesheet" href="https://evil.example/evil.css" />',
      '<div onclick="alert(1)" style="position:fixed" id="clobber">Safe text</div>',
      '<img src="https://example.com/a.png" onerror="alert(1)" alt="pic" />',
      '<a href="javascript:alert(1)" onmouseover="alert(2)">bad link</a>'
    ].join('\n\n'))

    expect(html).not.toContain('<style')
    expect(html).not.toContain('background: red')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('__pwned')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('<webview')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<meta')
    expect(html).not.toContain('<object')
    expect(html).not.toContain('<embed')
    expect(html).not.toContain('<base')
    expect(html).not.toContain('evil.css')
    expect(html).not.toContain('rel="stylesheet"')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('onmouseover')
    expect(html).not.toContain('position:fixed')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('Safe text')
    expect(html).toContain('id="user-content-clobber"')
    expect(html).toContain('https://example.com/a.png')

    // Standalone check without <img> (React 19 SSR emits a preload <link> for <img>).
    const linkOnly = renderPreviewMarkdown('<link rel="stylesheet" href="https://evil.example/evil.css" />ok')
    expect(linkOnly).not.toContain('<link')
    expect(linkOnly).toContain('ok')
  })

  it('preserves safe GitHub-style markdown HTML and deepseek-file links', () => {
    const html = renderPreviewMarkdown([
      '<details><summary>More</summary><p><mark>hi</mark> <kbd>Cmd</kbd> H<sub>2</sub>O x<sup>2</sup> <u>u</u></p></details>',
      '',
      'Inspect src/app.ts:42 or [explicit](deepseek-file:///src/main.ts).'
    ].join('\n'))

    expect(html).toContain('<details>')
    expect(html).toContain('<summary>More</summary>')
    expect(html).toContain('<mark>hi</mark>')
    expect(html).toContain('<kbd>Cmd</kbd>')
    expect(html).toContain('<sub>2</sub>')
    expect(html).toContain('<sup>2</sup>')
    expect(html).toContain('<u>u</u>')
    expect(html).toContain('href="deepseek-file://')
    expect(html).toContain('src/app.ts:42')
  })

  it('preserves GFM readonly task-list checkboxes while hardening raw <input> inside lists', () => {
    const html = renderPreviewMarkdown([
      '- [x] Done item',
      '- [ ] Pending item',
      '- <input type="text" name="secret" value="nope" />'
    ].join('\n'))

    expect(html).toContain('type="checkbox"')
    expect(html).toContain('checked=""')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('type="text"')
    expect(html).not.toContain('name="secret"')
  })

  it('strips <picture> and <source> tags so srcset cannot bypass image loading', () => {
    const html = renderPreviewMarkdown(
      '<picture><source srcset="https://evil.example/track.png" media="(min-width: 1px)" /><img src="https://example.com/ok.png" alt="ok" /></picture>'
    )

    expect(html).not.toContain('<picture')
    expect(html).not.toContain('<source')
    expect(html).not.toContain('evil.example')
    expect(html).toContain('https://example.com/ok.png')
  })

  it('rewrites local file:// links to deepseek-file:// before sanitization and blocks remote file:// hosts', () => {
    const html = renderPreviewMarkdown([
      '[local](file:///repo/src/app.ts#L12)',
      '[remote](file://evil.example/share/secret.txt)'
    ].join(' '))

    expect(html).toContain('href="deepseek-file://open?path=%2Frepo%2Fsrc%2Fapp.ts&amp;line=12"')
    expect(html).not.toContain('evil.example')
    expect(previewMarkdownUrlTransform('DEEPSEEK-FILE://open?path=a.ts')).toBe('DEEPSEEK-FILE://open?path=a.ts')
  })
})
