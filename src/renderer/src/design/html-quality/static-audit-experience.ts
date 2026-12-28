import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import type { DesignHtmlQualityFinding, DesignHtmlQualityAuditInput, DesignReviewTarget } from './types'
import type { inspectHtmlSource } from './static-audit-responsive'
import { intentionalStyle, isStyleReview, type ExperienceCode } from './experience-rules'
import {
  deadAnchorTags, unnamedIconOnlyControlTags, unlabeledFieldTags, weakStateRecoveryActionTags
} from './interaction-and-accessibility'
import {
  inertFormTags, missingImageAltTags, weakDestructiveActionSafetyTags, weakDialogAffordanceTags
} from './controls-forms-and-dialogs'
import { VAGUE_TEMPLATE_COPY_PATTERNS, textContent, stripHtmlComments } from './patterns'
import { nestedCardLikeTags } from './records-and-charts'

type Element = Tree.Element
type Source = NonNullable<ReturnType<typeof inspectHtmlSource>>
type Priority = NonNullable<DesignHtmlQualityFinding['review']>['priority']
const attr = (node: Element, name: string): string => node.attrs.find(a => a.name === name)?.value.trim() ?? ''
const has = (node: Element, name: string): boolean => node.attrs.some(a => a.name === name)
const children = (node: Tree.ParentNode): Element[] => node.childNodes.filter((n): n is Element => 'tagName' in n)

function targetFor(element: Element): DesignReviewTarget | undefined {
  const path: number[] = []
  let current = element
  while (current.tagName !== 'body') {
    const parent = current.parentNode
    if (!parent || !('tagName' in parent) || path.length >= 48) return
    path.unshift(children(parent).indexOf(current))
    current = parent
  }
  const id = attr(element, 'id')
  const className = attr(element, 'class')
  if (className.length > 1024 || id.length > 256) return
  return { path, tag: element.tagName, id, className }
}

// Only count declarations on actual elements. Skip complex selectors, media branches,
// keyframes, CSS strings, unused classes and external sheets rather than guessing.
type Effect = 'glass' | 'glow' | 'gradient' | 'pill' | 'rounded'
function styleEvidence(source: Source, elements: Element[]): Map<Effect, Element[]> {
  const classes = new Map<string, Set<Effect>>()
  const inline = new Map<Element, Set<Effect>>()
  for (const sheet of source.styles) {
    for (const rule of sheet.root.nodes) {
      if (rule.type !== 'rule' || rule.selector.length > 512) continue
      const effects = new Set<Effect>()
      for (const d of rule.nodes) {
        if (d.type !== 'decl' || d.value.length > 512) continue
        const prop = d.prop.toLowerCase()
        const value = d.value.toLowerCase()
        if (/^(?:-webkit-)?backdrop-filter$/.test(prop) && /blur\(\s*[1-9]/.test(value)) effects.add('glass')
        if (/^background(?:-image)?$/.test(prop) && /(?:linear|conic|radial)-gradient\(/.test(value)) effects.add('gradient')
        if (/^(?:text|box)-shadow$/.test(prop) && /^0(?:px)?\s+0(?:px)?\s+(?:[1-9]\d+)px\b/.test(value)) effects.add('glow')
        if (prop === 'border-radius' && /^\d+px$/.test(value)) {
          if (parseFloat(value) >= 90) effects.add('pill')
          if (parseFloat(value) >= 16) effects.add('rounded')
        }
      }
      if (!effects.size) continue
      if (sheet.inline) inline.set(sheet.inline, effects)
      else for (const selector of rule.selector.split(',').map(s => s.trim())) {
        if (!/^[.#]?[\w-]+$/.test(selector)) continue
        const values = classes.get(selector) ?? new Set<Effect>()
        effects.forEach(effect => values.add(effect))
        classes.set(selector, values)
      }
    }
  }
  const matches = new Map<Effect, Element[]>()
  for (const el of elements) {
    const tokens = attr(el, 'class').split(/\s+/)
    const effects = new Set(inline.get(el))
    for (const key of [el.tagName, `#${attr(el, 'id')}`, ...tokens.map(token => `.${token}`)]) {
      classes.get(key)?.forEach(effect => effects.add(effect))
    }
    if (tokens.some(t => /^backdrop-blur(?:$|-(?!none|0)\w+)/.test(t))) effects.add('glass')
    if (tokens.includes('rounded-full')) effects.add('pill')
    if (tokens.some(t => /^bg-(?:gradient|linear)-to-/.test(t))) effects.add('gradient')
    for (const effect of effects) {
      if (effect === 'pill' && (!['span', 'small', 'em', 'strong', 'div', 'label'].includes(el.tagName) ||
        /^(?:tab|switch|button|checkbox|radio|option)$/.test(attr(el, 'role')) ||
        !el.childNodes.some(n => 'value' in n && !!n.value.trim()))) continue
      const list = matches.get(effect) ?? []
      list.push(el)
      matches.set(effect, list)
    }
  }
  return matches
}

const existing: Partial<Record<ExperienceCode, [Priority, (html: string) => string[]]>> = {
  'weak-destructive-action-safety': [1, weakDestructiveActionSafetyTags],
  'weak-dialog-affordance': [1, weakDialogAffordanceTags],
  'weak-state-recovery-action': [1, weakStateRecoveryActionTags],
  'dead-link-targets': [1, deadAnchorTags],
  'inert-form-submission': [1, inertFormTags],
  'missing-form-labels': [2, unlabeledFieldTags],
  'unnamed-icon-controls': [2, unnamedIconOnlyControlTags],
  'missing-image-alt': [2, missingImageAltTags],
  'nested-card-layout': [3, nestedCardLikeTags]
}

/** Augment the same per-rule findings the turn prompt uses. Never execute the source. */
export function auditExperience(input: DesignHtmlQualityAuditInput, source: Source, findings: DesignHtmlQualityFinding[]): void {
  const root = children(source.document).find(n => n.tagName === 'html')
  const body = root && children(root).find(n => n.tagName === 'body')
  if (!body) return
  const direction = [input.designNotes, input.styleIntent].filter(Boolean).join('\n')
  const elements: Element[] = []
  const ids = new Set<string>()
  const byTag = new Map<string, Element | undefined>()
  const hidden = new Set<Element>()
  const stack = [body]
  while (stack.length) {
    const el = stack.pop()!
    if (['template', 'style', 'script', 'noscript'].includes(el.tagName)) continue
    if (attr(el, 'id')) ids.add(attr(el, 'id'))
    for (const child of children(el).reverse()) stack.push(child)
    // Hidden panels still satisfy aria-controls and hidden descriptions can label fields.
    if ((el.parentNode && 'tagName' in el.parentNode && hidden.has(el.parentNode)) || has(el, 'hidden') || has(el, 'inert') || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attr(el, 'style'))) {
      hidden.add(el)
      continue
    }
    elements.push(el)
    const loc = el.sourceCodeLocation?.startTag
    if (loc) {
      const tag = input.html.slice(loc.startOffset, loc.endOffset)
      // Repeated opening tags are not unique evidence (two <button>s can differ in content).
      byTag.set(tag, byTag.has(tag) ? undefined : el)
    }
  }
  const effects = styleEvidence(source, elements)
  const normalized = stripHtmlComments(input.html)
  const heading = elements.find(el => el.tagName === 'h1')
  const action = elements.find(el => el.tagName === 'button' || attr(el, 'role') === 'button')
  const copy = elements.find(el => el.childNodes.some(n => 'value' in n &&
    VAGUE_TEMPLATE_COPY_PATTERNS.some(pattern => pattern.test(n.value))))
  const attach = (item: DesignHtmlQualityFinding, priority: Priority, node?: Element): void => {
    item.review = { group: isStyleReview(item.code) ? 'style' : 'ux', priority, target: node && targetFor(node) }
    if (node?.sourceCodeLocation) item.line = node.sourceCodeLocation.startLine
  }
  for (const item of findings) {
    const entry = existing[item.code as ExperienceCode]
    if (entry) {
      const [priority, tags] = entry
      const tag = tags(normalized).find(t => byTag.has(t))
      if (tag || isStyleReview(item.code)) attach(item, priority, tag ? byTag.get(tag) : undefined)
    } else if (item.code === 'weak-type-hierarchy') attach(item, 2, heading)
    else if (item.code === 'weak-spacing-system') attach(item, 2)
    else if (item.code === 'missing-interaction-states') attach(item, 2, action)
    else if (isStyleReview(item.code)) {
      const node = item.code === 'generic-ai-gradient' ? effects.get('gradient')?.[0]
        : item.code === 'over-rounded-card-styling' ? effects.get('rounded')?.find(n => /card|panel|tile|surface/i.test(attr(n, 'class')))
        : item.code === 'vague-template-copy' ? copy : undefined
      attach(item, 3, node)
    }
  }
  const seen = new Set(findings.map(f => f.code))
  const add = (code: ExperienceCode, priority: Priority, node: Element, message: string, suggestion: string): void => {
    if (seen.has(code)) return
    seen.add(code)
    const item: DesignHtmlQualityFinding = { code, severity: priority === 3 ? 'info' : 'warning', message, suggestion }
    attach(item, priority, node)
    findings.push(item)
  }
  const repeat = (effect: Effect, threshold: number, code: ExperienceCode, message: string, suggestion: string): void => {
    const nodes = effects.get(effect)
    if (nodes && nodes.length >= threshold) add(code, 3, nodes[0], message, suggestion)
  }
  repeat('glass', 3, 'repeated-glass', 'Frosted surfaces repeat across the page.', 'Reserve blur for overlapping layers; try solid surfaces for reading.')
  repeat('glow', 3, 'repeated-glow', 'Several elements have large halos.', 'Reserve the glow for a single focal point.')
  if (!seen.has('generic-ai-gradient')) repeat('gradient', 3, 'repeated-gradient', 'Several backgrounds use gradients.', 'Try a flat neutral surface for secondary areas.')
  repeat('pill', 5, 'pill-overuse', 'Many labels look like pill controls.', 'Keep status emphasis and remove unnecessary backgrounds from plain metadata.')
  if (heading && seen.has('vague-template-copy')) {
    const parent = heading.parentNode
    if (parent && 'tagName' in parent && children(parent).some(n => n.tagName === 'p') &&
        children(parent).some(n => n.tagName === 'a' || n.tagName === 'button') &&
        (seen.has('center-everything-layout') || /(?:^|[-_ ])hero(?:$|[-_ ])/i.test(attr(parent, 'class')))) {
      add('template-hero', 3, heading, 'A stock headline and action pattern repeats generic claims.', 'Lead with a specific result or demonstrate a real task.')
    }
  }
  const icons: Element[] = []
  for (const el of elements) {
    const tag = el.tagName
    const role = attr(el, 'role')
    const disabled = has(el, 'disabled') || attr(el, 'aria-disabled') === 'true'
    if (['svg', 'i'].includes(tag) && attr(el, 'aria-hidden') === 'true' && el.parentNode && 'tagName' in el.parentNode &&
        /^(?:h[1-6]|p|dt|label)$/.test(el.parentNode.tagName)) icons.push(el)
    if (disabled || attr(el, 'aria-hidden') === 'true') continue
    // Reserve P0 for an explicitly modal, open surface without a way out. Do not
    // assume a missing close button blocks escape if a script may handle it.
    if ((role === 'dialog' || role === 'alertdialog' || (tag === 'dialog' && has(el, 'open'))) &&
        attr(el, 'aria-modal') === 'true' && el.sourceCodeLocation && !/<script\b|\son(?:click|key\w+)\s*=/i.test(normalized)) {
      const fragment = input.html.slice(el.sourceCodeLocation.startOffset, el.sourceCodeLocation.endOffset)
      if (textContent(fragment) && !/<(?:button|a|form|input)\b|\b(?:tabindex|popover|commandfor)\s*=/i.test(fragment)) {
        add('ux-blocked-exit', 0, el, 'No exit detected in an open modal.', 'Provide a visible close action and verify Escape and focus return.')
      }
    }
    if (!['input', 'a', 'button', 'select', 'textarea', 'summary', 'option', 'label'].includes(tag) &&
        (role === 'button' || role === 'link' || has(el, 'onclick')) && !has(el, 'tabindex') && !has(el, 'contenteditable')) {
      add('ux-keyboard-trap', 1, el, 'A custom action is outside the keyboard focus order.', 'Use a native button or link with equivalent keyboard activation.')
    }
    if (Number(attr(el, 'tabindex')) > 0) add('ux-focus-order', 2, el, 'A positive tabindex overrides reading order.', 'Use DOM order and tabindex="0" for custom controls.')
    if (attr(el, 'aria-controls') && attr(el, 'aria-controls').split(/\s+/).some(id => !ids.has(id)) && attr(el, 'aria-expanded') !== 'false') {
      add('ux-broken-control', 1, el, 'A control references a missing panel.', 'Check aria-controls and the destination ID, including lazy rendering.')
    }
    if (attr(el, 'aria-invalid') === 'true' && !['aria-describedby', 'aria-errormessage'].some(name => attr(el, name).split(/\s+/).some(id => ids.has(id)))) {
      add('ux-unexplained-error', 2, el, 'An invalid field has no associated correction.', 'Link a specific inline error with aria-describedby or aria-errormessage.')
    }
    const direct = children(el).filter(child => !has(child, 'hidden') && attr(child, 'aria-hidden') !== 'true')
    if (role === 'tablist') {
      const tabs = direct.filter(n => attr(n, 'role') === 'tab')
      if (tabs.length > 1 && attr(el, 'aria-multiselectable') !== 'true' && tabs.filter(t => attr(t, 'aria-selected') === 'true').length !== 1) {
        add('ux-tab-selection', 2, el, 'A single-select tab list lacks one selected tab.', 'Mark exactly one active tab and show its panel.')
      }
    }
    const primary = direct.filter(n => /^(?:button|a)$/.test(n.tagName) && !has(n, 'disabled') &&
      /(?:^|[\s_-])primary(?:$|[\s_-])/.test(attr(n, 'class')))
    if (primary.length >= 2) add('ux-competing-actions', 2, primary[1], 'Adjacent actions compete for priority.', 'Make the main next step primary and demote alternatives.')
    if (direct.length === 3 && direct.every(n => /(?:feature|benefit|card)/i.test(attr(n, 'class')) &&
      children(n).some(c => /^h[2-5]$/.test(c.tagName)) && children(n).some(c => c.tagName === 'p') &&
      children(n).some(c => ['svg', 'i'].includes(c.tagName) || /icon/i.test(attr(c, 'class'))))) {
      add('repeated-feature-grid', 3, direct[0], 'Three repeated icon, title and description blocks.', 'Check if a concrete example would explain the most important feature better.')
    }
  }
  if (icons.length >= 5) add('decorative-icon-run', 3, icons[0], 'Decorative icons repeat in many text labels.', 'Keep icons that improve scanning or distinguish actions.')
  const blocked = findings.find(f => f.code === 'ux-blocked-exit')
  for (let i = findings.length - 1; i >= 0; i--) {
    const item = findings[i]
    if (item.review?.group === 'style' && intentionalStyle(item.code, direction)) findings.splice(i, 1)
    else if (blocked?.line && item.code === 'weak-dialog-affordance' && item.line === blocked.line) findings.splice(i, 1)
  }
}
