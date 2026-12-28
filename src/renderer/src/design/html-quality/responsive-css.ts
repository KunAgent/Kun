import type { Document, Root, Rule } from 'postcss'
import { NEGATIVE_LETTER_SPACING_RE } from './patterns'
import type { ResponsiveReviewCode } from './responsive-review'

type Warn = (code: ResponsiveReviewCode, line?: number) => void
type Sheet = { root: Document | Root; line: number }
type Edge = { min: boolean; width: number; unit: string; value: string }
const sizeTest = /\b(?:width|height|inline-size|block-size|aspect-ratio|orientation)\b/i
const shell = /^(?:html|body|main|:root|[.#](?:app|root|page|shell|frame|wrapper|container|layout|dashboard|workspace)(?:[-_](?:shell|root|wrapper|layout))?)$/i
const viewportUnit = /\d(?:[dsl]?v(?:[whib]|min|max)|cq(?:[whib]|min|max))\b/i

// Compare only simple, inclusive width queries in the same scope. Overlap alone
// is not a clash: both branches must change the same property on the same selector.
function checkEdge(rule: Rule, declarations: Map<string, string>, edges: Map<string, Edge>, line: number, warn: Warn): void {
  const parent = rule.parent
  if (parent?.type !== 'atrule' || !/^(media|container)$/i.test(parent.name) || parent.parent?.type !== 'root') return
  const match = /^(?:([\w-]+)\s+)?\(\s*(?:(min|max)-width\s*:|width\s*(>=|<=))\s*([\d.]+)(px|r?em)\s*\)$/i.exec(parent.params)
  if (!match || rule.selector.length > 256) return
  const min = match[2]?.toLowerCase() === 'min' || match[3] === '>='
  const width = Number(match[4])
  const unit = match[5].toLowerCase()
  for (const [property, value] of declarations) {
    const key = `${parent.name}:${match[1] ?? ''}:${rule.selector}:${property}:${unit}`
    const opposite = edges.get(`${key}:${!min}`)
    if (opposite && opposite.value !== value && (min ? width <= opposite.width : width >= opposite.width)) {
      warn('overlapping-breakpoints', line)
    }
    edges.set(`${key}:${min}`, { min, width, unit, value })
  }
}

function checkFrame(decl: Map<string, string>, line: number, warn: Warn): void {
  const wide = (value = ''): boolean => /^\d+(?:\.\d+)?px$/i.test(value) && parseFloat(value) >= 1024
  const width = decl.get('width') ?? decl.get('inline-size')
  const max = decl.get('max-width') ?? decl.get('max-inline-size') ?? ''
  const clipped = /^100d?vh$/i.test(decl.get('height') ?? decl.get('block-size') ?? '') &&
    /^(hidden|clip)$/i.test(decl.get('overflow-y') ?? decl.get('overflow') ?? '')
  if (wide(decl.get('min-width') ?? decl.get('min-inline-size')) || clipped ||
      (wide(width) && !/(?:%|vw|vi|cqi|var\()/i.test(max))) warn('fixed-desktop-frame', line)
}

// Only a reveal of a real action counts, not hover colors, tooltips or animations.
function checkReveal(selector: string, decl: Map<string, string>, controls: Set<string>, states: Map<string, Set<string>>,
  line: number, hovered: Map<string, number>, conditional: boolean): void {
  const target = selector.split(/[\s>+~]+/).pop()?.replace(/:(?:hover|focus(?:-within|-visible)?)\b/g, '')
  if (!target || !/^[\w.#-]+$/.test(target) || !target.match(/[.#]?[\w-]+/g)?.some(token => controls.has(token))) return
  for (const prop of ['display', 'visibility', 'opacity']) {
    const value = decl.get(prop)
    if (!value || /var\(/.test(value)) continue
    const key = `${target}:${prop}`
    const hidden = /^(?:none|hidden|0(?:\.0+)?%?)$/i.test(value)
    if (hidden && (conditional || selector.includes(':'))) continue
    if (!states.has(key)) states.set(key, new Set())
    if (hidden) states.get(key)!.add('hidden')
    else if (/:hover\b/.test(selector)) hovered.set(key, line)
    else states.get(key)!.add('alternative')
  }
}

/** Conservative evidence from inline CSS only. A missing or invalid sheet is not evidence of absence. */
export function inspectResponsiveCss(sheets: Sheet[], controls: Set<string>, incomplete: boolean, warn: Warn): void {
  let adaptive = false
  let sizeContainer = false
  const names = new Set<string>()
  const queries = new Map<string, number>()
  const edges = new Map<string, Edge>()
  const states = new Map<string, Set<string>>()
  const hovered = new Map<string, number>()
  for (const { root, line } of sheets) {
    // Iterate instead of recursively walking untrusted, possibly deeply nested CSS.
    const stack = [...root.nodes].reverse()
    while (stack.length) {
      const node = stack.pop()!
      const position = line + (node.source?.start?.line ?? 1) - 1
      if (node.type === 'atrule') {
        if (/^import$/i.test(node.name)) incomplete = true
        if (/keyframes$|^page$/i.test(node.name) || /^print\b/i.test(node.params)) continue
        if (/^(media|container)$/i.test(node.name) && sizeTest.test(node.params)) {
          adaptive = true
          if (/^container$/i.test(node.name)) {
            const name = /^(?:([\w-]+)\s+)?\(/.exec(node.params)?.[1] ?? ''
            if (!/^style\(/i.test(node.params)) queries.set(name === 'not' ? '' : name, position)
          }
        }
      }
      if ('nodes' in node && node.nodes) {
        for (let i = node.nodes.length - 1; i >= 0; i--) {
          const child = node.nodes[i]
          if (child.type !== 'decl' && child.type !== 'comment') stack.push(child)
        }
      }
      if (node.type !== 'rule') continue
      const decl = new Map<string, string>()
      for (const item of node.nodes) {
        if (item.type !== 'decl') continue
        const prop = item.prop.toLowerCase()
        const value = item.value.trim()
        decl.set(prop, value)
        if (/\bclamp\(|\bauto-(?:fit|fill)\b|\bmin\([^)]*%/i.test(value) ||
            (/^flex-(?:wrap|flow)$/.test(prop) && /\bwrap\b/.test(value))) adaptive = true
        if (prop === 'container' || prop === 'container-type' || prop === 'container-name') {
          if (/var\(/.test(value)) incomplete = true
          if (prop !== 'container-type') for (const name of value.split('/')[0].trim().split(/\s+/)) names.add(name)
          const type = prop === 'container' ? value.split('/')[1] : prop === 'container-type' ? value : ''
          if (type && /(?:^|\s)(inline-size|size)(?:$|\s)/i.test(type)) sizeContainer = true
        }
      }
      const font = decl.get('font-size') ?? ''
      if ((viewportUnit.test(font) && !/(?:\d(?:r?em|px|%)|var\()/i.test(font)) ||
          NEGATIVE_LETTER_SPACING_RE.test(`letter-spacing:${decl.get('letter-spacing')}`)) {
        warn('weak-typography-constraints', position)
      }
      checkEdge(node, decl, edges, position, warn)
      const conditional = node.parent?.type !== 'root'
      for (const selector of node.selectors) {
        if (!conditional && shell.test(selector)) checkFrame(decl, position, warn)
        if (controls.size && /(?:display|visibility|opacity)/.test([...decl.keys()].join(' '))) {
          checkReveal(selector, decl, controls, states, position, hovered, conditional)
        }
      }
    }
  }
  if (incomplete) return
  for (const [name, line] of queries) {
    if (!sizeContainer || (name && !names.has(name))) warn('missing-query-container', line)
  }
  for (const [key, line] of hovered) {
    const seen = states.get(key)
    if (seen?.has('hidden') && !seen.has('alternative')) warn('hover-only-action', line)
  }
  if (!adaptive) warn('weak-responsive-rules')
}
