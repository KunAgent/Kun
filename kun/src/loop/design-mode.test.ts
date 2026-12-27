import { describe, expect, it } from 'vitest'
import {
  DESIGN_MODE_INSTRUCTION,
  SVG_ARTIFACT_ALLOWED_TOOL_NAMES,
  SVG_ARTIFACT_MODE_INSTRUCTION
} from './design-mode.js'
import { DESIGN_HTML_PAGE_MODE_INSTRUCTION } from './design-html-page-mode.js'
import { DESIGN_CANVAS_MODE_INSTRUCTION } from './design-canvas-mode.js'
import { readDesign3dBoard } from '../shared/design-3d.js'
import { COMPONENT_DESIGNER_PROFILE, DESIGN_REVIEWER_PROFILE } from '../delegation/builtin-profiles.js'

describe('DESIGN_MODE_INSTRUCTION', () => {
  it('routes explicit 3D requests through a scene brief and gives the page turn a decodable example', () => {
    for (const policy of [DESIGN_CANVAS_MODE_INSTRUCTION, DESIGN_HTML_PAGE_MODE_INSTRUCTION]) {
      expect(policy).toContain('三维家具')
      expect(policy).toContain('3D 室内装修')
      expect(policy).toContain('<html data-kun-design-3d="1">')
      expect(policy).toContain('<script id="kun-design-3d" type="application/json">')
      expect(policy).toContain('Y up')
      expect(policy).toContain('not a flat plan')
    }
    expect(DESIGN_CANVAS_MODE_INSTRUCTION).toContain('`brief` requesting the Kun 3D JSON board')
    expect(DESIGN_HTML_PAGE_MODE_INSTRUCTION).toContain('Do not apply to normal 2D pages')
    const example = DESIGN_HTML_PAGE_MODE_INSTRUCTION.match(/<!doctype html><html data-kun-design-3d="1">.*?<\/html>/)?.[0]
    expect(readDesign3dBoard(example ?? '')?.objects?.[0]).toMatchObject({ shape: 'box', size: [1.2, 0.04, 0.6] })
  })

  it('defines intent-aware single-screen, multi-screen, edit, and ambiguity behavior', () => {
    expect(DESIGN_MODE_INSTRUCTION).toContain('SINGLE SCREEN')
    expect(DESIGN_MODE_INSTRUCTION).toContain('COMPLETE MULTI-SCREEN EXPERIENCE')
    expect(DESIGN_MODE_INSTRUCTION).toContain('MODIFY EXISTING DESIGN')
    expect(DESIGN_MODE_INSTRUCTION).toContain('screens` array')
    expect(DESIGN_MODE_INSTRUCTION).toContain('ask one concise question through `user_input`')
    expect(DESIGN_MODE_INSTRUCTION).toContain('fewest calls')
    expect(DESIGN_MODE_INSTRUCTION).toContain('FRAME/LAYER MOTION')
    expect(DESIGN_MODE_INSTRUCTION).toContain('`design_motion_*`')
    expect(DESIGN_MODE_INSTRUCTION).toContain('SVG SMIL remains a separate inner animation source')
    expect(DESIGN_MODE_INSTRUCTION).toContain('PROTOTYPE NAVIGATION')
    expect(DESIGN_MODE_INSTRUCTION).not.toContain('design.plan')
    expect(DESIGN_MODE_INSTRUCTION).not.toContain('MANY focused calls')
  })
})

describe('SVG_ARTIFACT_MODE_INSTRUCTION', () => {
  it('keeps a dedicated artifact turn on structured SVG tools only', () => {
    expect(SVG_ARTIFACT_MODE_INSTRUCTION).toContain('already-reserved file')
    expect(SVG_ARTIFACT_MODE_INSTRUCTION).toContain('Do not call design_svg_create')
    expect(SVG_ARTIFACT_MODE_INSTRUCTION).toContain('at least one successful design_svg_edit or design_svg_animate')
    expect(SVG_ARTIFACT_MODE_INSTRUCTION).toContain('revision as expectedRevision')
    expect(SVG_ARTIFACT_MODE_INSTRUCTION).toContain('Never use generic write/edit/patch/shell')
    expect(SVG_ARTIFACT_MODE_INSTRUCTION).toContain('successful design_svg_validate')
    expect(SVG_ARTIFACT_ALLOWED_TOOL_NAMES).toEqual(expect.arrayContaining([
      'design_svg_inspect',
      'design_svg_edit',
      'design_svg_animate',
      'design_svg_validate'
    ]))
    expect(SVG_ARTIFACT_ALLOWED_TOOL_NAMES).not.toContain('write')
    expect(SVG_ARTIFACT_ALLOWED_TOOL_NAMES).not.toContain('bash')
  })
})

describe('design vocabulary craft integration', () => {
  it('propagates craft geometry, control semantics, and AI UI rules to HTML page turns and design agents', () => {
    expect(DESIGN_HTML_PAGE_MODE_INSTRUCTION).toContain('innerRadius = outerRadius - padding')
    expect(DESIGN_HTML_PAGE_MODE_INSTRUCTION).toContain('font-variant-numeric: tabular-nums')
    expect(DESIGN_HTML_PAGE_MODE_INSTRUCTION).toContain('Popover for clickable content')
    expect(DESIGN_HTML_PAGE_MODE_INSTRUCTION).toContain('structured approval gate')

    expect(DESIGN_REVIEWER_PROFILE.systemPrompt).toContain('Cramped')
    expect(DESIGN_REVIEWER_PROFILE.systemPrompt).toContain('No focus')
    expect(DESIGN_REVIEWER_PROFILE.systemPrompt).toContain('Muddy')
    expect(DESIGN_REVIEWER_PROFILE.systemPrompt).toContain('Stiff')
    expect(DESIGN_REVIEWER_PROFILE.systemPrompt).toContain('Tooltip vs Popover')

    expect(COMPONENT_DESIGNER_PROFILE.systemPrompt).toContain('同心圆角')
    expect(COMPONENT_DESIGNER_PROFILE.systemPrompt).toContain('tabular-nums')
    expect(COMPONENT_DESIGNER_PROFILE.systemPrompt).toContain('加载按钮锁宽')
  })
})
