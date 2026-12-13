import { parse, parseFragment, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'
import { HTML_ELEMENT_PICK_MAX_HTML, HTML_ELEMENT_PICK_MAX_TEXT } from '../components/design/canvas/html-frame/html-element-pick'
import type { DesignHtmlElementContext } from './design-composer-context'

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node
type Result = { ok: true; content: string } | { ok: false; reason: 'missing' | 'ambiguous' | 'unsupported' }

const HTML = 'http://www.w3.org/1999/xhtml'
const SVG = 'http://www.w3.org/2000/svg'
const blockedTags = new Set('script style template noscript iframe object embed textarea select option input'.split(' '))
const iconTags = new Set('svg g path circle ellipse line polyline polygon rect defs mask clipPath title desc'.split(' '))
const controls = new Set(['button', 'a', 'summary', 'label'])
const controlRoles = new Set(['button', 'link', 'tab', 'menuitem'])
const snapshotText = (value: string): string => value.replace(/\s+/g, ' ').trim().slice(0, HTML_ELEMENT_PICK_MAX_TEXT)
const attr = (node: Element, name: string): string | undefined => node.attrs.find((item) => item.name === name && !item.prefix)?.value
const isElement = (node: Node | null): node is Element => node !== null && 'tagName' in node
const children = (node: DefaultTreeAdapterTypes.ParentNode): Element[] => node.childNodes.filter(isElement)
const isSvg = (node: Element): boolean => node.namespaceURI === SVG && node.tagName === 'svg'

function descendants(root: DefaultTreeAdapterTypes.ParentNode): Element[] {
  const found: Element[] = []
  const stack = children(root).reverse()
  while (stack.length) {
    const node = stack.pop()!
    found.push(node)
    stack.push(...children(node).reverse())
  }
  return found
}

// CSS.escape emits simple escapes or 1–6 hex digits with an optional separator.
function unescapeCss(value: string): string | undefined {
  if (!/^(?:[\w\u0080-\uFFFF-]|\\(?:[\da-f]{1,6}[\t\n\f\r ]?|[^\n\r\f]))+$/i.test(value)) return undefined
  return value.replace(/\\(?:([\da-f]{1,6})[\t\n\f\r ]?|([^\n\r\f]))/gi, (_, hex, char) => {
    if (!hex) return char
    const point = Number.parseInt(hex, 16)
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : '\ufffd'
  })
}

function matchSelector(document: DefaultTreeAdapterTypes.Document, selector: string): Element[] | undefined {
  const sourceId = /^\[data-kun-source-id="([\s\S]*)"\]$/.exec(selector)
  if (selector.startsWith('#') || sourceId) {
    const value = unescapeCss(sourceId ? sourceId[1] : selector.slice(1))
    if (value === undefined) return undefined
    const name = sourceId ? 'data-kun-source-id' : 'id'
    const fold = (text: string): string => text.replace(/[A-Z]/g, (char) => char.toLowerCase())
    return descendants(document).filter((node) => {
      const actual = attr(node, name)
      return actual === value || (!sourceId && document.mode === 'quirks' && actual !== undefined && fold(actual) === fold(value))
    })
  }
  const [root, ...segments] = selector.split(' > ')
  if (root !== 'body' || !segments.length) return undefined
  const html = children(document).find((node) => node.tagName === 'html')
  let matches = html ? children(html).filter((node) => node.tagName === 'body') : []
  for (const segment of segments) {
    const match = /^([a-z][a-z0-9_-]*):nth-of-type\(([1-9][0-9]*)\)$/.exec(segment)
    if (!match) return undefined
    matches = matches.flatMap((parent) => {
      const counts = new Map<string, number>()
      return children(parent).filter((node) => {
        if (node.tagName.toLowerCase() !== match[1]) return false
        const count = (counts.get(node.namespaceURI) ?? 0) + 1
        counts.set(node.namespaceURI, count)
        return count === Number(match[2])
      })
    })
  }
  return matches
}

function isBlocked(node: Element): boolean {
  const editable = attr(node, 'contenteditable')
  return blockedTags.has(node.tagName) || attr(node, 'hidden') !== undefined || attr(node, 'inert') !== undefined ||
    attr(node, 'data-kun-sensitive') !== undefined || (editable !== undefined && editable.toLowerCase() !== 'false') ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?)(?=\s*(?:!important\s*)?(?:;|$))/i.test((attr(node, 'style') ?? '').replace(/\/\*[\s\S]*?\*\//g, '')) ||
    node.attrs.some(({ name, value }) => /^(?:v-|x-|ng-|[:@*\[]|on[a-z])/.test(name) || /\{\{|\$\{/.test(value))
}

function ancestry(node: Element): Element[] {
  const result: Element[] = []
  for (let current: Node | null = node; isElement(current); current = current.parentNode) result.push(current)
  return result
}

function textOf(node: DefaultTreeAdapterTypes.ParentNode): string {
  return node.childNodes.map((child) => 'value' in child ? child.value : isElement(child) ? textOf(child) : '').join('')
}

function matchesSnapshot(node: Element, selection: DesignHtmlElementContext): boolean {
  if (node.tagName.toLowerCase() !== selection.tagName || !selection.html || selection.html.length > HTML_ELEMENT_PICK_MAX_HTML) return false
  const html = serializeOuter(node)
  // Newer Chromium also escapes angle brackets in attribute values.
  const escaped = html.replace(/<[A-Za-z][^>"']*(?:"[^"]*"[^>"']*)*>/g, (tag) =>
    tag.replace(/"[^"]*"/g, (value) => value.replace(/</g, '&lt;').replace(/>/g, '&gt;'))
  )
  return [html, escaped].some((value) => value.slice(0, HTML_ELEMENT_PICK_MAX_HTML) === selection.html) &&
    (!selection.text || snapshotText(textOf(node)) === selection.text)
}

function isControl(node: Element): boolean {
  return node.namespaceURI === HTML && (controls.has(node.tagName) ||
    ((node.tagName === 'div' || node.tagName === 'span') && controlRoles.has(attr(node, 'role') ?? '')))
}

function isSmallIcon(node: Element): boolean {
  const marked = Boolean(attr(node, 'data-kun-icon') && attr(node, 'data-kun-icon-instance')?.startsWith('ki-'))
  const viewBox = attr(node, 'viewBox')?.trim().split(/[\s,]+/).map(Number)
  const style = attr(node, 'style') ?? ''
  return ['width', 'height'].every((name, index) => {
    const raw = attr(node, name)?.trim()
    const inline = new RegExp(`(?:^|;)\\s*${name}\\s*:`, 'i')
    if (inline.test(style)) return false
    if (raw === undefined && marked) return true
    const axis = raw === undefined ? viewBox?.[index + 2] : /^\d*\.?\d+(?:px)?$/i.test(raw) ? Number.parseFloat(raw) : undefined
    return axis !== undefined && axis > 0 && axis <= 64
  })
}

function bounds(node: Element): { start: number; inside: number; end: number } | undefined {
  const loc = node.sourceCodeLocation
  if (!loc?.startTag || !loc.endTag) return undefined
  return { start: loc.startOffset, inside: loc.startTag.endOffset, end: loc.endOffset }
}

function replaceIcon(source: string, target: Element, svg: string): Result {
  const location = bounds(target)
  const parts = descendants(target)
  if (!location || !isSmallIcon(target) || parts.some((node) =>
    node.namespaceURI !== SVG || node.tagName === 'svg' || !iconTags.has(node.tagName) || isBlocked(node)
  )) return { ok: false, reason: 'unsupported' }

  // Keep the original accessible name/description (including internal title/desc IDs).
  const original = target.attrs.filter(({ name, prefix }) => !prefix && (name.startsWith('aria-') || name === 'role' || name === 'id'))
  const labels = children(target).filter(({ tagName }) => tagName === 'title' || tagName === 'desc')
  const labelSource: string[] = []
  for (const label of labels) {
    const loc = bounds(label)
    if (!loc || children(label).length) return { ok: false, reason: 'unsupported' }
    labelSource.push(source.slice(loc.start, loc.end))
  }
  if (original.length || labelSource.length) {
    const [incoming] = children(parseFragment(svg, { sourceCodeLocationInfo: true }))
    const startTag = incoming?.sourceCodeLocation?.startTag
    if (!incoming || !isSvg(incoming) || !startTag) return { ok: false, reason: 'unsupported' }
    const attrs = new Set(original.map(({ name }) => name))
    if (labelSource.length || original.some(({ name }) => ['aria-label', 'aria-labelledby', 'role'].includes(name))) attrs.add('aria-hidden')
    let patched = svg.slice(0, startTag.endOffset - 1)
    const drop = Object.entries(incoming.sourceCodeLocation?.attrs ?? {}).filter(([name]) => attrs.has(name))
      .map(([, loc]) => loc).sort((a, b) => b.startOffset - a.startOffset)
    for (const loc of drop) patched = patched.slice(0, loc.startOffset) + patched.slice(loc.endOffset)
    const oldAttrs = original.map(({ name }) => {
      const loc = target.sourceCodeLocation?.attrs?.[name]
      return loc ? source.slice(loc.startOffset, loc.endOffset) : ''
    })
    svg = patched + oldAttrs.map((value) => ` ${value}`).join('') + '>' + labelSource.join('') + svg.slice(startTag.endOffset)
  }
  return { ok: true, content: source.slice(0, location.start) + svg + source.slice(location.end) }
}

/** Edit only source ranges. The guest snapshot verifies identity; it is never written back. */
export function editDesignIcon(source: string, selection: DesignHtmlElementContext, svg: string): Result {
  const matches = matchSelector(parse(source, { sourceCodeLocationInfo: true }), selection.selector)
  if (!matches) return { ok: false, reason: 'unsupported' }
  if (!matches.length) return { ok: false, reason: 'missing' }
  if (matches.length > 1) return { ok: false, reason: 'ambiguous' }
  const [node] = matches
  const ancestors = ancestry(node)
  if (!ancestors.some(({ tagName, namespaceURI }) => tagName === 'body' && namespaceURI === HTML) ||
    ancestors.some(isBlocked) || (!bounds(node) && node.namespaceURI !== SVG)) return { ok: false, reason: 'unsupported' }
  const roots = ancestors.filter(isSvg)
  if (roots.length > 1) return { ok: false, reason: 'unsupported' }

  const parts = roots.length ? [] : descendants(node)
  if (parts.some(isBlocked)) return { ok: false, reason: 'unsupported' }
  if (!matchesSnapshot(node, selection)) return { ok: false, reason: 'missing' }
  if (roots.length) return replaceIcon(source, roots[0], svg)
  if (!isControl(node)) return { ok: false, reason: 'unsupported' }

  const icons = parts.filter(isSvg)
  if (icons.length > 1) return { ok: false, reason: 'ambiguous' }
  const text = textOf(node)
  if (/\{\{|\$\{/.test(text) || parts.some(isControl)) return { ok: false, reason: 'unsupported' }
  if (icons.length) return replaceIcon(source, icons[0], svg)
  const loc = bounds(node)
  if (!loc || !snapshotText(text)) return { ok: false, reason: 'unsupported' }
  return { ok: true, content: source.slice(0, loc.inside) + svg + source.slice(loc.inside) }
}
