// Native highlights paint through inline formatting and PDF.js spans without
// rewriting editor DOM or stealing the selection that belongs to the composer.
export function flashQuote(host: Element, excerpt: string, scroll = false): boolean {
  if (!excerpt || typeof Highlight === 'undefined' || !globalThis.CSS?.highlights) return false
  const needle = excerpt.replace(/\s+/g, '')
  if (!needle) return false
  const nodes: { node: Text; start: number }[] = []
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const part = (node.nodeValue ?? '').replace(/\s+/g, '')
    if (!part) continue
    nodes.push({ node: node as Text, start: text.length })
    text += part
  }
  const start = text.indexOf(needle)
  if (start < 0 || text.indexOf(needle, start + 1) >= 0) return false
  const point = (index: number): [Text, number] => {
    let part = nodes.length - 1
    while (part > 0 && nodes[part].start > index) part--
    const { node, start: base } = nodes[part]
    let offset = 0
    for (let i = base; offset < node.length; offset++) {
      if (!/\s/.test(node.data[offset]) && i++ === index) break
    }
    return [node, offset]
  }
  const range = document.createRange()
  range.setStart(...point(start))
  const [last, offset] = point(start + needle.length - 1)
  range.setEnd(last, offset + 1)
  const key = 'work-quote'
  const mark = new Highlight(range)
  CSS.highlights.set(key, mark)
  if (scroll) {
    const scroller = host.closest('.write-rich-host')
    if (scroller) scroller.scrollTop += range.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3
  }
  window.setTimeout(() => {
    if (CSS.highlights.get(key) === mark) CSS.highlights.delete(key)
  }, 2400)
  return true
}
