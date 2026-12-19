import { describe, expect, it } from 'vitest'
import {
  DESIGN_CRAFT_LINES,
  defaultDevicePresetForDesignTarget,
  defaultFrameSizeForDesignTarget,
  formatDesignContextLines,
  formatDesignSystemMarkdown,
  mergeDesignContextWithTokens,
  type DesignContext
} from './design-context'
import { NEGATIVE_LETTER_SPACING_RE } from './html-quality/patterns'

const tokens = {
  palette: { primary: { base: '#3b82d8' } },
  typeRows: [{ fontFamily: 'Inter, sans-serif' }]
}

describe('mergeDesignContextWithTokens', () => {
  it('fills unset brandColor + fontStyle from the realized tokens', () => {
    expect(mergeDesignContextWithTokens(undefined, tokens)).toMatchObject({
      brandColor: '#3b82d8',
      fontStyle: 'geometric'
    })
  })

  it('never overrides an explicit user choice', () => {
    const ctx: DesignContext = { brandColor: '#ff0000', fontStyle: 'serif', tone: ['专业'] }
    expect(mergeDesignContextWithTokens(ctx, tokens)).toEqual(ctx)
  })

  it('infers font style buckets from common families', () => {
    expect(mergeDesignContextWithTokens(undefined, { palette: {}, typeRows: [{ fontFamily: 'Georgia, serif' }] })?.fontStyle).toBe('serif')
    expect(mergeDesignContextWithTokens(undefined, { palette: {}, typeRows: [{ fontFamily: 'JetBrains Mono' }] })?.fontStyle).toBe('mono')
    expect(mergeDesignContextWithTokens(undefined, { palette: {}, typeRows: [{ fontFamily: 'Roboto' }] })?.fontStyle).toBe('humanist')
  })

  it('returns the context unchanged when there are no tokens', () => {
    expect(mergeDesignContextWithTokens({ tone: ['专业'] }, undefined)).toEqual({ tone: ['专业'] })
  })
})

describe('design target context', () => {
  it('defaults every design turn to web target context', () => {
    const lines = formatDesignContextLines(undefined)
    expect(lines.join('\n')).toContain('Target: Web')
    expect(defaultDevicePresetForDesignTarget(undefined)).toBe('desktop')
    expect(defaultFrameSizeForDesignTarget(undefined)).toEqual({ width: 1280, height: 800 })
  })

  it('describes app target as mobile-first phone frames', () => {
    const lines = formatDesignContextLines({ designTarget: 'app' })
    expect(lines.join('\n')).toContain('Target: App')
    expect(lines.join('\n')).toContain('390x844')
    expect(defaultDevicePresetForDesignTarget('app')).toBe('mobile')
    expect(defaultFrameSizeForDesignTarget('app')).toEqual({ width: 390, height: 844 })
  })
})

describe('design craft baseline invariants', () => {
  it('preserves the leading 5 craft-line slots relied on by foundation, pages, canvas, and SVG slices', () => {
    expect(DESIGN_CRAFT_LINES[0]).toMatch(/^Design craft/)
    expect(DESIGN_CRAFT_LINES[1]).toMatch(/^- Anti-AI-slop:/)
    expect(DESIGN_CRAFT_LINES[2]).toMatch(/^- Icons:/)
    expect(DESIGN_CRAFT_LINES[3]).toMatch(/^- Color:/)
    expect(DESIGN_CRAFT_LINES[4]).toMatch(/^- Typography:/)
  })

  it('encodes vocabulary craft rules in DESIGN_SYSTEM.md without contradicting the negative letter-spacing audit', () => {
    const markdown = formatDesignSystemMarkdown({ designTarget: 'web', brandColor: '#0088ff' })
    expect(markdown).toContain('innerRadius = outerRadius - padding')
    expect(markdown).toContain('font-variant-numeric: tabular-nums')
    expect(markdown).toContain('Tooltip for short read-only labels vs. Popover for clickable content')
    expect(markdown).toContain('Modal for interrupting confirmations vs. side Drawer')
    expect(markdown).toContain('Switch for immediate effect vs. Checkbox for form submission')
    expect(markdown).toContain('thinking disclosure')
    expect(markdown).toContain('structured approval gate')
    expect(NEGATIVE_LETTER_SPACING_RE.test(markdown)).toBe(false)
  })
})
