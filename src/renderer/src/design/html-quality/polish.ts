import type { DesignHtmlQualityFinding } from './types'
import { formatDesignHtmlQualityFindings } from './layout-and-runtime-findings'

// Shared by localized inspector actions and the free-form HTML / screen brief.
export const POLISH_PREFIX = '[UI Polish]'

export function requestsDesignPolish(text = ''): boolean {
  const brief = text.trim()
  if (/(?:重新设计|推倒重来|换(?:个|一种)?风格|重做|\bredesign\b|\brebuild\b|from scratch)/i.test(brief)) return false
  return brief.includes(POLISH_PREFIX) || /(?:精修|润色界面|优化(?:一下)?(?:界面|页面|视觉|排版)|再高级一点|^(?:请|帮我)?优化一下[。！! ]*$|\b(?:polish|refine)\b)/i.test(brief)
}

const localFixes = new Set([
  'weak-spacing-system', 'weak-type-hierarchy', 'missing-focus-states', 'missing-layout-reset',
  'horizontal-overflow', 'clipped-text', 'overlapping-text', 'small-tap-targets', 'low-contrast-text'
])

/** Do not feed a polish turn the general repair playbook: it can add sections or replace copy. */
export function htmlIterationQualityLines(options: {
  basePath?: string; text?: string; mode: 'text' | 'image'; qualityFindings?: DesignHtmlQualityFinding[]
}): string[] {
  if (!options.basePath || options.mode !== 'text' || !requestsDesignPolish(options.text)) {
    return formatDesignHtmlQualityFindings(options.qualityFindings)
  }
  const codes = (options.qualityFindings ?? []).map(f => f.code.replace(/^runtime-/, '')).filter(code => localFixes.has(code))
  return [
    'Style-preserving polish only. The existing screen, not a template or sibling, is the visual reference.',
    'Edit the reserved copy locally. Keep DOM structure and order, wording, data, imagery, brand palette, font families, tokens, icons, scripts, interactions and prototype links intact.',
    'Limit changes to CSS spacing, alignment, wrapping, type weight/line-height, focus and contrast using existing tokens. No new sections, copy, dependencies or restyling.',
    ...(codes.length ? [`Check in scope only: ${[...new Set(codes)].slice(0, 6).join(', ')}.`] : []),
    'Compare against the source before finishing. Revert unrelated drift; report the local changes and anything not verified.'
  ]
}
