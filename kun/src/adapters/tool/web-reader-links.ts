import { parse, type DefaultTreeAdapterMap } from 'parse5'

/** Link discovery for watched indexes. Never follow HTML base tags or auto-fetch links. */
export function discoverArticleLinks(html: string, url: string): string[] {
  const base = new URL(url)
  base.hash = ''
  const links = new Set<string>()
  const nodes: DefaultTreeAdapterMap['node'][] = [parse(html, { scriptingEnabled: false })]
  const skip = new Set(['nav', 'aside', 'footer', 'script', 'style', 'noscript', 'form', 'template', 'svg'])
  let visited = 0
  while (nodes.length && links.size < 40 && ++visited <= 60_000) {
    const node = nodes.pop()!
    if ('tagName' in node) {
      if (skip.has(node.tagName) || node.attrs.some(attr => attr.name === 'hidden')) continue
      if (node.tagName === 'a') {
        const value = node.attrs.find(attr => attr.name === 'href')?.value.trim()
        if (value && value.length <= 1024 && !value.startsWith('#')) {
          try {
            const target = new URL(value, base)
            target.hash = ''
            // Avoid reflecting tracking/auth parameters or cross-origin actions into a scheduled prompt.
            if (target.origin === base.origin && !target.username && !target.password && !target.search &&
              target.pathname !== base.pathname && target.href.length <= 1024) links.add(target.href)
          } catch { /* Ignore malformed markup. */ }
        }
      }
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) nodes.push(node.childNodes[i])
    }
  }
  return [...links]
}
