// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { projectReaderDocument } from './web-reader-dom'

describe('manual browser read projection', () => {
  it('projects visible article structure without private controls, query strings, scripts or attributes', () => {
    document.body.innerHTML = `<article><h2>Rendered</h2><code>const a = 1 &lt; 2</code>
      <form>private<input value="secret"></form><textarea>secret</textarea><div contenteditable>secret</div>
      <span hidden>secret</span><p style="display:none">secret</p><div aria-hidden="true">secret</div>
      <script>secret</script><iframe srcdoc="secret"></iframe><p data-id="secret">Read me</p>
      <img alt="diagram" src="https://example.org/image?secret"><a onclick="secret" href="https://example.org/a?secret#secret">go</a>
      <a href="javascript:secret">skip</a></article>`
    const html = projectReaderDocument()
    expect(html).not.toMatch(/secret|private|onclick|input|textarea|form|data-id|iframe|javascript:/)
    expect(html).toContain('<article><h2>Rendered</h2><code>const a = 1 &lt; 2</code>')
    expect(html).toContain('href="https://example.org/a"')
    expect(html).toContain('src="https://example.org/image" alt="diagram"')
  })
  it('refuses excessive nesting rather than returning a partial page', () => {
    document.body.innerHTML = '<div>'.repeat(165) + 'deep' + '</div>'.repeat(165)
    expect(projectReaderDocument).toThrow(/too complex/)
  })
})
