import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import parseCss from 'postcss/lib/parse'
import { responsiveReview, type ResponsiveReview, type ResponsiveReviewCode } from './responsive-review'
import { inspectResponsiveCss } from './responsive-css'

type Inspection = { hasViewport: boolean; findings: ResponsiveReview[] }
const attr = (node: Tree.Element, name: string): string => node.attrs.find(a => a.name === name)?.value.trim() ?? ''

function limitsZoom(content: string): boolean {
  return content.split(/[,;\s]+(?=[\w-]+\s*=)/).some(pair => {
    const [name, value] = pair.toLowerCase().split(/\s*=\s*/)
    if (name === 'user-scalable') return /^(?:no|0(?:\.0+)?)$/.test(value)
    return name === 'maximum-scale' && Number(value) > 0 && Number(value) < 2
  })
}

/** Only parse saved source. No DOM insertion, script execution, style fetching or source maps. */
export function inspectResponsiveHtml(html: string): Inspection | undefined {
  const result = inspectHtmlSource(html)
  return result && { hasViewport: result.hasViewport, findings: result.findings }
}

/** The full checker shares this parse and the same CSS budget with the responsive review. */
export function inspectHtmlSource(html: string) {
  if (!html || html.length > 1_000_000) return undefined
  const reviews = new Map<ResponsiveReviewCode, ResponsiveReview>()
  const warn = (code: ResponsiveReviewCode, line?: number): void => {
    if (!reviews.has(code)) reviews.set(code, responsiveReview(code, line))
  }
  let hasViewport = false
  let incompleteCss = false
  const controls = new Set<string>()
  const sheets: Array<{ css: string; line: number; inline?: Tree.Element }> = []
  const styles: Array<{ root: ReturnType<typeof parseCss>; inline?: Tree.Element }> = []
  const document = parse(html, { sourceCodeLocationInfo: true })
  const stack = [...document.childNodes].reverse()
  while (stack.length) {
    const el = stack.pop()
    if (!el || !('tagName' in el)) continue
    const tag = el.tagName
    if (tag === 'html' && el.attrs.some(a => a.name === 'data-kun-design-3d')) return undefined
    if (['script', 'template', 'noscript'].includes(tag)) continue
    const line = el.sourceCodeLocation?.startLine ?? 1
    if (tag === 'meta' && attr(el, 'name').toLowerCase() === 'viewport') {
      hasViewport = true
      if (limitsZoom(attr(el, 'content'))) warn('viewport-zoom-restricted', line)
    }
    if (tag === 'link' && /\bstylesheet\b/i.test(attr(el, 'rel'))) incompleteCss = true
    if (tag === 'style') {
      if (/^print$/i.test(attr(el, 'media')) || !/^(?:text\/css)?$/i.test(attr(el, 'type'))) continue
      const css = el.childNodes.map(child => 'value' in child ? child.value : '').join('')
      sheets.push({ css, line: el.sourceCodeLocation?.startTag?.endLine ?? line })
      continue
    }
    const inline = attr(el, 'style')
    if (inline && /(?:container|width|size|height|spacing|flex-wrap|grid-template|background|filter|shadow|border-radius)/i.test(inline)) {
      sheets.push({ css: `${tag}{${inline}}`, line, inline: el })
    }
    if (['button', 'select', 'summary', 'textarea'].includes(tag) || (tag === 'a' && attr(el, 'href')) ||
        (tag === 'input' && attr(el, 'type') !== 'hidden') || /^(?:button|link|menuitem)$/.test(attr(el, 'role'))) {
      // A hover rule often reveals a wrapper containing the actual button.
      let node: Tree.ParentNode | null = el
      for (let i = 0; i < 4 && node && 'tagName' in node; i++, node = node.parentNode) {
        if (!i) controls.add(node.tagName)
        if (attr(node, 'id')) controls.add(`#${attr(node, 'id')}`)
        for (const name of attr(node, 'class').split(/\s+/)) if (name) controls.add(`.${name}`)
      }
    }
    for (let i = el.childNodes.length - 1; i >= 0; i--) stack.push(el.childNodes[i])
  }
  // Keep the speculative audit bounded, including documents with many inline styles.
  if (sheets.length <= 512 && sheets.reduce((sum, sheet) => sum + sheet.css.length, 0) <= 256_000) {
    const parsed = sheets.flatMap(({ css, line, inline }) => {
      try {
        const root = parseCss(css, { map: false })
        styles.push({ root, inline })
        return [{ root, line }]
      } catch {
        incompleteCss = true
        return []
      }
    })
    inspectResponsiveCss(parsed, controls, incompleteCss, warn)
  }
  return { hasViewport, findings: [...reviews.values()], document, styles }
}
