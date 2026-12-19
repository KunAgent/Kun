import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { inspectChartPatternStructure } from './pattern-chart-structure'

export type Evidence = 'covered' | 'missing' | 'manual' | 'na'
type Element = Tree.Element
const attr = (el: Element, name: string) => el.attrs.find(a => a.name === name)?.value
const button = (el: Element) => ['button', 'summary', 'select'].includes(el.tagName) ||
  ['button', 'option', 'radio', 'switch'].includes(attr(el, 'role') ?? '') ||
  (el.tagName === 'input' && ['button', 'radio', 'submit'].includes(attr(el, 'type') ?? ''))
const obscured = (el: Element) => attr(el, 'hidden') !== undefined || attr(el, 'inert') !== undefined ||
  attr(el, 'aria-hidden') === 'true' || /(?:display:\s*none|visibility:\s*hidden|opacity:\s*0(?:;|$))/i.test(attr(el, 'style') ?? '') ||
  /(?:^|\s)(?:hidden|sr-only|invisible|visually-hidden)(?:\s|$)/.test(attr(el, 'class') ?? '')

// Parse inertly, without loading URLs or evaluating scripts. Only structural claims can pass.
export function inspectPatternStructure(html: string): Map<string, Evidence> {
  const findings = new Map<string, Evidence>()
  if (html.length > 1_000_000) return findings
  const elements: Element[] = []
  const styles: string[] = []
  const byId = new Map<string, Element | null>()
  const names = new Map<Element, string>()
  function collectStyles(node: Tree.ChildNode, depth: number): void {
    if (!('tagName' in node) || depth > 48 || ['script', 'template', 'noscript'].includes(node.tagName) || obscured(node)) return
    if (node.tagName === 'style') {
      const css = node.childNodes.map(child => 'value' in child ? child.value : '').join('')
      if (css) styles.push(css)
      return
    }
    for (const child of node.childNodes) collectStyles(child, depth + 1)
  }
  function visit(node: Tree.ChildNode, hidden: boolean, depth: number): string {
    if ('value' in node) return hidden ? '' : node.value.slice(0, 256)
    if (!('tagName' in node) || depth > 96 || ['script', 'style', 'head', 'template', 'noscript'].includes(node.tagName)) return ''
    const id = attr(node, 'id')
    if (id) byId.set(id, byId.has(id) ? null : node)
    const skip = hidden || obscured(node)
    if (!skip) elements.push(node)
    const collapsed = node.tagName === 'details' && attr(node, 'open') === undefined
    const text = node.childNodes.map(child => visit(child, skip || (collapsed && !('tagName' in child && child.tagName === 'summary')), depth + 1)).join(' ').trim().slice(0, 512)
    if (!skip) names.set(node, attr(node, 'aria-label') || text || attr(node, 'value') || '')
    return text
  }
  const document = parse(html)
  for (const node of document.childNodes) {
    collectStyles(node, 0)
    visit(node, false, 0)
  }
  const controls = elements.filter(button)
  const named = (el: Element) => names.get(el) ?? ''
  const retries = controls.filter(el => /重试|重新查询|再试|retry|try again/i.test(named(el)))
  const choices = controls.filter(el => /选择|切换|select|switch/i.test(named(el)) ||
    ['radio', 'option'].includes(attr(el, 'role') ?? '') || el.tagName === 'select' || attr(el, 'type') === 'radio')
  if (retries.length) {
    const invalid = retries.some(el => {
      for (let p = el.parentNode; p && 'tagName' in p; p = p.parentNode) if (button(p)) return true
      return choices.includes(el) || attr(el, 'type') === 'submit'
    })
    findings.set('retry-controls', invalid ? 'missing' : choices.length ? 'covered' : 'manual')
  }
  const disclosures = controls.filter(el => el.tagName === 'summary' || attr(el, 'aria-expanded') !== undefined)
  if (disclosures.length) {
    const valid = disclosures.every(el => {
      if (!named(el)) return false
      if (el.tagName === 'summary') return el.parentNode && 'tagName' in el.parentNode && el.parentNode.tagName === 'details'
      const panel = byId.get(attr(el, 'aria-controls') ?? '')
      return panel && panel !== el && ['true', 'false'].includes(attr(el, 'aria-expanded') ?? '')
    })
    findings.set('disclosure-relationship', valid ? 'covered' : 'missing')
    const collapsed = disclosures.filter(el => attr(el, 'aria-expanded') === 'false')
    if (collapsed.some(el => {
      const panel = byId.get(attr(el, 'aria-controls') ?? '')
      return panel && names.has(panel) && controls.some(control => {
        for (let p = control.parentNode; p && 'tagName' in p; p = p.parentNode) if (p === panel) return true
        return false
      })
    })) findings.set('focus-exclusion', 'manual')
    for (const el of disclosures) {
      if (el.tagName !== 'summary' || !valid) continue
      const parent = el.parentNode as Element
      findings.set(attr(parent, 'open') === undefined ? 'collapsed' : 'expanded', 'covered')
      if (parent.childNodes.some(n => 'tagName' in n && n !== el && !obscured(n) && !['script', 'style', 'template'].includes(n.tagName))) {
        // Native details exposes the other branch without JS. This is not a focus or click test.
        findings.set('collapsed', 'covered')
        findings.set('expanded', 'covered')
      }
    }
  }
  if (controls.some(el => named(el) && ['true', 'false'].includes(attr(el, 'aria-selected') ?? attr(el, 'aria-pressed') ?? ''))) {
    findings.set('selected-semantics', 'covered')
  }
  if (elements.some(el => attr(el, 'role') === 'status' && named(el))) findings.set('status-text', 'covered')
  inspectChartPatternStructure(elements, byId, names, controls, styles, findings)
  return findings
}
