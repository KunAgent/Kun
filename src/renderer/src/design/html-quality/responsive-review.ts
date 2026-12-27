import type { DesignHtmlQualityFinding } from './types'

/** Static hints, not rendered failures. Keep the existing layout and type codes. */
const reviews = {
  'viewport-zoom-restricted': [
    'The viewport limits user zoom.',
    'Remove user-scalable=no and restrictive maximum-scale values; check readability at 200% zoom.'
  ],
  'missing-query-container': [
    'A size query has no matching container declaration in the document.',
    'Check the ancestor wrapper, its container name and container-type: inline-size or size. Style its descendants, not the wrapper.'
  ],
  'hover-only-action': [
    'A hidden control appears to be revealed only on hover.',
    'Make it available to touch and keyboard users by default, or provide an explicit toggle and focus path.'
  ],
  'overlapping-breakpoints': [
    'Two inclusive width ranges set conflicting values for the same selector and property.',
    'Check the shared range and use complementary boundaries or a single override if the overlap is unintended.'
  ],
  'fixed-desktop-frame': [
    'A large fixed width or a viewport-height overflow lock may clip the page.',
    'Use a fluid width with a maximum, or a scrollable shell with min-height instead of a clipped viewport.'
  ],
  'weak-typography-constraints': [
    'Text may become hard to read when the panel or text size changes.',
    'Check viewport-only font sizes and negative tracking; use a bounded scale with a rem term and test text zoom.'
  ],
  'weak-responsive-rules': [
    'No explicit reflow or fluid sizing strategy was found.',
    'Check the narrowest usable width with real labels. Prefer natural wrapping before adding a content-based breakpoint.'
  ]
} as const

export type ResponsiveReviewCode = keyof typeof reviews
export type ResponsiveReview = DesignHtmlQualityFinding & { code: ResponsiveReviewCode; line?: number }

export const responsiveLabels = {
  'viewport-zoom-restricted': 'designResponsiveZoom',
  'missing-query-container': 'designResponsiveContainer',
  'hover-only-action': 'designResponsiveHover',
  'overlapping-breakpoints': 'designResponsiveOverlap',
  'fixed-desktop-frame': 'designResponsiveFrame',
  'weak-typography-constraints': 'designResponsiveType',
  'weak-responsive-rules': 'designResponsiveReflow'
} as const satisfies Record<ResponsiveReviewCode, string>

export function responsiveReview(code: ResponsiveReviewCode, line?: number): ResponsiveReview {
  const [message, suggestion] = reviews[code]
  return { code, severity: 'warning', message, suggestion, ...(line ? { line } : {}) }
}

// Compare exact static codes, not the separate runtime-* findings from the webview.
export function isResponsiveReview(finding: DesignHtmlQualityFinding): boolean {
  return finding.severity === 'warning' && Object.hasOwn(reviews, finding.code)
}
