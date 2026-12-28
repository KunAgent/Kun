// Fixed, isolated-world projection, never a renderer-supplied script. Do not clone
// the live DOM (a clone may load resources). No input values, URL queries, event
// handlers, frames, script state or arbitrary attributes may cross this boundary.
export function projectReaderDocument(): string {
  const keep = new Set('article main header nav footer aside section p div h1 h2 h3 h4 h5 h6 ul ol li strong em b i code pre br blockquote table thead tbody tr th td a time figure img figcaption sup sub hr dl dt dd'.split(' '))
  const omit = new Set('script style iframe frame object svg canvas video audio embed noscript template form label input button textarea select option output dialog'.split(' '))
  const escape = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
  const pieces: string[] = []
  let count = 0
  let size = 0
  function append(s: string): void {
    size += s.length
    if (size > 2_000_000) throw new Error('Reader page too large')
    pieces.push(s)
  }
  function visit(node: Node, depth: number): void {
    if (++count > 60_000 || depth > 160) throw new Error('Reader page too complex')
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node.nodeValue?.length ?? 0) > 2_000_000) throw new Error('Reader text too large')
      append(escape(node.nodeValue ?? ''))
      return
    }
    if (!(node instanceof HTMLElement)) return
    const tag = node.localName
    if (omit.has(tag) || node.hidden || node.isContentEditable || node.hasAttribute('contenteditable') ||
        node.getAttribute('aria-hidden') === 'true' || node.matches('[role=textbox],[role=searchbox],[role=combobox],[inert]')) return
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return
    if (keep.has(tag)) {
      let attributes = ''
      if (tag === 'time') attributes = ` datetime="${escape((node.getAttribute('datetime') ?? '').slice(0, 64))}"`
      if (tag === 'a' && node.getAttribute('rel') === 'author') attributes += ' rel="author"'
      if (tag === 'a' || tag === 'img') {
        const key = tag === 'a' ? 'href' : 'src'
        const value = node.getAttribute(key)
        if (value && value.length <= 2048) {
          try {
            const url = new URL(value, document.baseURI)
            if (/^https?:$/.test(url.protocol) && !url.username && !url.password) attributes += ` ${key}="${escape(url.origin + url.pathname)}"`
          } catch { /* Invalid links are just text. */ }
        }
        if (tag === 'img') attributes += ` alt="${escape((node.getAttribute('alt') ?? '').slice(0, 256))}"`
      }
      append(`<${tag}${attributes}>`)
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child, depth + 1)
    if (keep.has(tag) && tag !== 'img' && tag !== 'br' && tag !== 'hr') append(`</${tag}>`)
  }
  append(`<html><head><title>${escape(document.title.slice(0, 512))}</title></head><body>`)
  visit(document.body, 0)
  append('</body></html>')
  return pieces.join('')
}
