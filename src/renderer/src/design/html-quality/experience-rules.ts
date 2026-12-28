import type { DesignContext } from '../design-context'
import type { DesignArtifact } from '../design-types'

// Only the brief, saved design direction and notes are evidence of intentional styling.
// Class names and copy on the page itself must not opt it out of review.
export function reviewStyleIntent(
  context: DesignContext, artifact: DesignArtifact | undefined, path: string, ...briefs: (string | undefined)[]
): string {
  // Follow the actual edit lineage, not newer sibling branches. A short follow-up
  // such as “change the title” should not erase the original visual direction.
  const versions = artifact?.versions ?? []
  const lineage: string[] = []
  let index = versions.findIndex(v => v.relativePath === path)
  for (let n = 0; index >= 0 && index < versions.length && n < 32; n++) {
    const version = versions[index]
    if (version.summary) lineage.unshift(version.summary.slice(0, 4000))
    const parent = version.baseVersionId ? versions.findIndex(v => v.id === version.baseVersionId) : index + 1
    if (parent <= index) break
    index = parent
  }
  return [context.designGuidelines, context.tone?.join(', '), context.designSystemPreset,
    context.radius, ...lineage, ...briefs].filter(Boolean).join('\n')
}

const gradient = /渐变|\bgradients?\b/i
const rounded = /圆角|胶囊|\b(?:round(?:ed)?|pills?|capsules?)\b/i
const requested: Record<string, RegExp> = {
  'generic-ai-gradient': gradient,
  'repeated-gradient': gradient,
  'repeated-glass': /玻璃|毛玻璃|磨砂|\b(?:glass(?:morphism|y)?|frosted|translucen\w*)\b/i,
  'repeated-glow': /发光|霓虹|光晕|\b(?:glow(?:ing)?|neon)\b/i,
  'pill-overuse': rounded,
  'over-rounded-card-styling': rounded,
  'nested-card-layout': /卡片嵌套|嵌套卡片|卡片套卡片|nested cards?|bento/i,
  'default-cream-background': /奶油|暖白|米色|米白|\b(?:cream|beige|sand|ivory)\b/i,
  'center-everything-layout': /居中|cent(?:er|re)(?:ed|d)? layout/i,
  'repeated-feature-grid': /三栏|三列|(?:three|3)[ -]column|triptych/i,
  'template-hero': /模板化?首屏|居中首屏|(?:template|centered) hero/i,
  'decorative-icon-run': /图标装饰|装饰图标|decorative icons?/i,
  'one-note-palette': /单色|同色系|monochrom\w*|single hue/i
}

export function intentionalStyle(code: string, direction: string): boolean {
  const pattern = requested[code]
  if (!pattern) return false
  // A later instruction (including “不要渐变”) supersedes an earlier preference.
  for (const clause of direction.split(/[\n，,。.;；！!]/).reverse()) {
    const hit = pattern.exec(clause)
    if (hit) return !/(?:不想要|不要|不用|避免|去掉|取消|别用|禁用|减少|拒绝|禁止|\b(?:no|not|never|avoid|remove|without|less|disable)\b).{0,28}$/i.test(clause.slice(0, hit.index))
  }
  return false
}

/** The localization key is also the allowlist for the inspector. Audit messages stay
 * in the checker contract; the user gets a concise, actionable localized explanation. */
export const experienceLabels = {
  'repeated-gradient': 'designReviewGradients',
  'generic-ai-gradient': 'designReviewGradient',
  'repeated-glass': 'designReviewGlass',
  'repeated-glow': 'designReviewGlow',
  'pill-overuse': 'designReviewPills',
  'over-rounded-card-styling': 'designReviewRadius',
  'nested-card-layout': 'designReviewNesting',
  'default-cream-background': 'designReviewCream',
  'center-everything-layout': 'designReviewCentered',
  'one-note-palette': 'designReviewPalette',
  'repeated-feature-grid': 'designReviewGrid',
  'decorative-icon-run': 'designReviewIcons',
  'vague-template-copy': 'designReviewCopy',
  'template-hero': 'designReviewHero',
  'weak-type-hierarchy': 'designReviewHierarchy',
  'weak-spacing-system': 'designReviewSpacing',
  'missing-interaction-states': 'designReviewFeedback',
  'ux-blocked-exit': 'designReviewExit',
  'weak-destructive-action-safety': 'designReviewDanger',
  'weak-dialog-affordance': 'designReviewDialog',
  'weak-state-recovery-action': 'designReviewRecovery',
  'dead-link-targets': 'designReviewLink',
  'missing-form-labels': 'designReviewField',
  'unnamed-icon-controls': 'designReviewName',
  'inert-form-submission': 'designReviewSubmit',
  'missing-image-alt': 'designReviewAlt',
  'ux-keyboard-trap': 'designReviewKeyboard',
  'ux-broken-control': 'designReviewTarget',
  'ux-tab-selection': 'designReviewTabs',
  'ux-unexplained-error': 'designReviewError',
  'ux-competing-actions': 'designReviewActions',
  'ux-focus-order': 'designReviewOrder'
} as const
export type ExperienceCode = keyof typeof experienceLabels
export function isStyleReview(code: string): boolean {
  return Object.hasOwn(requested, code) || code === 'vague-template-copy'
}
