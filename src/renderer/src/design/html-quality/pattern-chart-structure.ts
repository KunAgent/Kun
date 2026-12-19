import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { GENERIC_CHART_LABEL_RE } from './patterns'

export type ChartStructureEvidence = 'covered' | 'missing' | 'manual' | 'na'
type Element = Tree.Element

const SVG_MARK_TAGS = new Set(['rect', 'path', 'circle', 'ellipse', 'polygon', 'polyline', 'line'])
const INTERACTIVE_ROLES = new Set(['button', 'tab', 'slider', 'option', 'radio'])
const NATIVE_FOCUSABLE_TAGS = new Set(['button', 'input', 'select', 'summary'])
const GENERIC_ZH_CHART_LABEL_RE = /^(?:图表|数据|统计图|趋势图?|柱状图|折线图|面积图|饼图|系列\s*\d+|指标\s*\d+)$/
const NUMERIC_ATTR_RE = /^-?\d+(?:\.\d+)?$/

const attr = (el: Element, name: string): string | undefined => el.attrs.find(a => a.name === name)?.value

function parsePx(value: string | undefined): number | null {
  if (!value) return null
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value)
  return match ? Number(match[1]) : null
}

function parseViewBoxSize(value: string | undefined): { width: number; height: number } | null {
  if (!value) return null
  const parts = value.trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null
  return { width: parts[2], height: parts[3] }
}

function visibleDescendants(root: Element, visibleSet: ReadonlySet<Element>, limit = 256): Element[] {
  const result: Element[] = []
  const stack: Element[] = [root]
  while (stack.length && result.length < limit) {
    const current = stack.pop()!
    for (let i = current.childNodes.length - 1; i >= 0; i -= 1) {
      const child = current.childNodes[i]
      if ('tagName' in child && visibleSet.has(child)) {
        result.push(child)
        stack.push(child)
      }
    }
  }
  return result
}

function ancestorByTag(el: Element, tags: ReadonlySet<string>): Element | undefined {
  for (let p = el.parentNode; p && 'tagName' in p; p = p.parentNode) {
    if (tags.has(p.tagName)) return p
  }
  return undefined
}

function labelledbyText(el: Element, byId: ReadonlyMap<string, Element | null>, names: ReadonlyMap<Element, string>): string {
  const raw = attr(el, 'aria-labelledby')
  if (!raw) return ''
  return raw.trim().split(/\s+/).map(id => {
    const target = byId.get(id)
    return target ? (names.get(target) ?? '') : ''
  }).filter(Boolean).join(' ').trim()
}

function labelForMap(elements: readonly Element[], names: ReadonlyMap<Element, string>): Map<string, string> {
  const labels = new Map<string, string>()
  for (const el of elements) {
    if (el.tagName !== 'label') continue
    const targetId = attr(el, 'for')?.trim()
    const text = (names.get(el) ?? '').trim()
    if (targetId && text) labels.set(targetId, text)
  }
  return labels
}

function accessibleLabel(
  el: Element,
  byId: ReadonlyMap<string, Element | null>,
  names: ReadonlyMap<Element, string>,
  forLabels: ReadonlyMap<string, string>
): string {
  const id = attr(el, 'id')?.trim()
  return (
    attr(el, 'aria-label')?.trim() ||
    labelledbyText(el, byId, names) ||
    (id ? forLabels.get(id) : undefined) ||
    (names.get(el) ?? '').trim()
  )
}

function isGenericChartLabel(label: string): boolean {
  const normalized = label.replace(/\s+/g, ' ').trim()
  return !normalized || GENERIC_CHART_LABEL_RE.test(normalized) || GENERIC_ZH_CHART_LABEL_RE.test(normalized)
}

function isIconSvg(svg: Element, markCount: number): boolean {
  if (attr(svg, 'data-kun-icon') !== undefined) return true
  const w = parsePx(attr(svg, 'width'))
  const h = parsePx(attr(svg, 'height'))
  if (w !== null && h !== null && w <= 40 && h <= 40) return true
  const vb = parseViewBoxSize(attr(svg, 'viewBox'))
  return Boolean(vb && vb.width <= 32 && vb.height <= 32 && markCount < 4)
}

function isNativeFocusable(el: Element): boolean {
  return NATIVE_FOCUSABLE_TAGS.has(el.tagName) || (el.tagName === 'a' && Boolean(attr(el, 'href')?.trim()))
}

function isProgressElement(el: Element): boolean {
  return el.tagName === 'progress' || el.tagName === 'meter' || ['progressbar', 'meter'].includes(attr(el, 'role') ?? '')
}

function hasDistinctSeriesColors(marks: readonly Element[]): boolean {
  const colors = new Set<string>()
  for (const mark of marks) {
    const fill = attr(mark, 'fill')?.trim().toLowerCase()
    if (fill && fill !== 'none' && fill !== 'transparent') colors.add(fill)
  }
  return colors.size >= 2
}

function scopeText(root: Element, names: ReadonlyMap<Element, string>, visibleSet: ReadonlySet<Element>): string {
  return [root, ...visibleDescendants(root, visibleSet, 128)]
    .map(n => names.get(n) ?? '')
    .filter(Boolean)
    .join(' ')
}

function hasReducedMotionRule(css: string): boolean {
  const mediaRe = /@media\b[^{]*prefers-reduced-motion\s*:\s*reduce[^{]*\{/gi
  let match: RegExpExecArray | null
  while ((match = mediaRe.exec(css))) {
    let depth = 1
    let i = match.index + match[0].length
    const start = i
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') depth -= 1
      i += 1
    }
    const body = css.slice(start, Math.max(start, i - 1))
    if (/[a-z-]+\s*:[^;{}]+/i.test(body)) return true
  }
  return false
}

function countTextValueLegendItems(
  elements: readonly Element[],
  names: ReadonlyMap<Element, string>,
  chartSvgs: readonly Element[],
  visibleSet: ReadonlySet<Element>
): number {
  let count = 0
  for (const el of elements) {
    const role = attr(el, 'role') ?? ''
    if (!['li', 'tr'].includes(el.tagName) && !['listitem', 'row'].includes(role)) continue
    const text = scopeText(el, names, visibleSet).trim()
    if (/\p{L}/u.test(text) && /\d/.test(text)) count += 1
  }
  for (const el of elements) {
    if (el.tagName !== 'dl') continue
    let pendingLabel = false
    for (const child of el.childNodes) {
      if (!('tagName' in child) || !visibleSet.has(child)) continue
      const text = (names.get(child) ?? '').trim()
      if (child.tagName === 'dt') pendingLabel = /\p{L}/u.test(text)
      else if (child.tagName === 'dd' && pendingLabel && /\d/.test(text)) {
        count += 1
        pendingLabel = false
      }
    }
  }
  if (count >= 2) return count
  for (const svg of chartSvgs) {
    const texts = visibleDescendants(svg, visibleSet).filter(el => el.tagName === 'text').map(el => (names.get(el) ?? '').trim())
    const combined = texts.filter(t => /\p{L}/u.test(t) && /\d/.test(t)).length
    if (combined >= 2) return combined
    const labels = texts.filter(t => /\p{L}/u.test(t)).length
    const values = texts.filter(t => /\d/.test(t)).length
    count = Math.max(count, Math.min(labels, values))
  }
  return count
}

export function inspectChartPatternStructure(
  elements: readonly Element[],
  byId: ReadonlyMap<string, Element | null>,
  names: ReadonlyMap<Element, string>,
  controls: readonly Element[],
  styles: readonly string[],
  findings: Map<string, ChartStructureEvidence>
): void {
  if (!elements.length) return
  const visibleSet = new Set(elements)
  const forLabels = labelForMap(elements, names)
  const progressElements = elements.filter(isProgressElement)
  const chartSvgs: Array<{ svg: Element; marks: Element[]; figure?: Element }> = []
  const svgFigures = new Set<Element>()

  for (const el of elements) {
    if (el.tagName !== 'svg') continue
    const descendants = visibleDescendants(el, visibleSet)
    const marks = descendants.filter(node => SVG_MARK_TAGS.has(node.tagName))
    if (isIconSvg(el, marks.length)) continue
    const figure = ancestorByTag(el, new Set(['figure']))
    const hasTitle = descendants.some(node => node.tagName === 'title' || node.tagName === 'desc')
    const chartLike = marks.length >= 3 || (marks.length >= 2 && (attr(el, 'role') === 'img' || Boolean(figure) || hasTitle))
    if (!chartLike) continue
    chartSvgs.push({ svg: el, marks, figure })
    if (figure) svgFigures.add(figure)
  }

  const nonSvgChartFigures = elements.filter(el => {
    if (el.tagName !== 'figure' || svgFigures.has(el)) return false
    const descendants = visibleDescendants(el, visibleSet)
    const valueMarks = descendants.filter(node =>
      isProgressElement(node) || attr(node, 'data-value') !== undefined || attr(node, 'aria-valuenow') !== undefined
    )
    return valueMarks.length >= 2
  })

  if (chartSvgs.length || nonSvgChartFigures.length) {
    const svgsValid = chartSvgs.every(({ svg, figure }) => {
      const descendants = visibleDescendants(svg, visibleSet)
      const svgTitles = descendants.filter(n => n.tagName === 'title' || n.tagName === 'desc').map(n => (names.get(n) ?? '').trim())
      const figureCaptions = figure
        ? visibleDescendants(figure, visibleSet).filter(n => n.tagName === 'figcaption').map(n => (names.get(n) ?? '').trim())
        : []
      const labelCandidates = [
        attr(svg, 'aria-label')?.trim() ?? '',
        labelledbyText(svg, byId, names),
        ...svgTitles,
        figure ? (attr(figure, 'aria-label')?.trim() ?? '') : '',
        figure ? labelledbyText(figure, byId, names) : '',
        ...figureCaptions
      ].filter(Boolean)
      const scope = figure ?? ancestorByTag(svg, new Set(['article', 'section'])) ?? svg
      return labelCandidates.some(label => !isGenericChartLabel(label)) && /\d/.test(scopeText(scope, names, visibleSet))
    })
    const figuresValid = nonSvgChartFigures.every(figure => {
      const captions = visibleDescendants(figure, visibleSet).filter(n => n.tagName === 'figcaption').map(n => (names.get(n) ?? '').trim())
      const labelCandidates = [attr(figure, 'aria-label')?.trim() ?? '', labelledbyText(figure, byId, names), ...captions].filter(Boolean)
      return labelCandidates.some(label => !isGenericChartLabel(label)) && /\d/.test(scopeText(figure, names, visibleSet))
    })
    findings.set('chart-accessible-context', svgsValid && figuresValid ? 'covered' : 'missing')
  }

  if (chartSvgs.length || nonSvgChartFigures.length || progressElements.length >= 2) {
    const legendCount = countTextValueLegendItems(elements, names, chartSvgs.map(item => item.svg), visibleSet)
    if (legendCount >= 2) {
      findings.set('chart-text-legend', 'covered')
    } else if (chartSvgs.some(({ marks }) => marks.length >= 3 && hasDistinctSeriesColors(marks)) || progressElements.length >= 2) {
      findings.set('chart-text-legend', 'missing')
    }
  }

  const chartRoots = [...chartSvgs.map(item => item.figure ?? item.svg), ...nonSvgChartFigures]
  if (chartRoots.length) {
    let brokenInteractive = false
    let hasFocusableDataNode = false
    for (const root of chartRoots) {
      for (const node of visibleDescendants(root, visibleSet)) {
        const hasClick = attr(node, 'onclick') !== undefined
        const role = attr(node, 'role') ?? ''
        const hasInteractiveRole = INTERACTIVE_ROLES.has(role)
        const tabindex = attr(node, 'tabindex')?.trim()
        const label = accessibleLabel(node, byId, names, forLabels)
        if ((hasClick || hasInteractiveRole) && !isNativeFocusable(node)) {
          if (tabindex !== '0' || !label) brokenInteractive = true
          else hasFocusableDataNode = true
        } else if (tabindex === '0' && label) {
          hasFocusableDataNode = true
        }
      }
    }
    if (brokenInteractive) {
      findings.set('chart-keyboard-focus', 'missing')
    } else {
      const hasRangeInput = elements.some(el =>
        el.tagName === 'input' && attr(el, 'type') === 'range' && Boolean(accessibleLabel(el, byId, names, forLabels))
      )
      const hasSemanticControl = controls.some(el =>
        Boolean(accessibleLabel(el, byId, names, forLabels)) && (
          ['true', 'false'].includes(attr(el, 'aria-selected') ?? attr(el, 'aria-pressed') ?? '') ||
          Boolean(attr(el, 'aria-controls')?.trim()) ||
          el.tagName === 'select'
        )
      )
      if (hasFocusableDataNode || hasRangeInput || hasSemanticControl) {
        findings.set('chart-keyboard-focus', 'covered')
      }
    }
  }

  if (progressElements.length) {
    const valid = progressElements.every(el => {
      if (!accessibleLabel(el, byId, names, forLabels)) return false
      if (el.tagName === 'progress' || el.tagName === 'meter') {
        return NUMERIC_ATTR_RE.test((attr(el, 'value') ?? '').trim())
      }
      return NUMERIC_ATTR_RE.test((attr(el, 'aria-valuenow') ?? '').trim()) || Boolean(attr(el, 'aria-valuetext')?.trim())
    })
    findings.set('target-progress-semantics', valid ? 'covered' : 'missing')
  }

  const hasVisibleContent = elements.some(el => el.tagName !== 'html' && el.tagName !== 'body')
  if (hasVisibleContent && styles.length) {
    const css = styles.join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
    if (hasReducedMotionRule(css)) {
      findings.set('reduced-motion-fallback', 'covered')
    } else if (/@keyframes\b|\b(?:animation|transition)(?:-[a-z-]+)?\s*:/i.test(css)) {
      findings.set('reduced-motion-fallback', 'missing')
    }
  }
}
