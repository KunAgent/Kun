import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Built-in "design system & craft" skill. Seeded once into ~/.kun/skills/ on
 * first launch (idempotent seed marker, mirrors ensureBundledUiPlugins). The
 * Kun runtime discovers it from the skills root and the agent can load it
 * (auto-activated on design prompts, or via load_skill). Deleting it is honored
 * — it is not force-recreated. Appears after the next runtime restart.
 */

const BUNDLED_SEED_MARKER = '.bundled-skills-seed-v2'
const SKILL_ID = 'design-system'

const SKILL_MANIFEST = {
  id: SKILL_ID,
  name: 'Design system & craft',
  version: '1.2.0',
  description:
    'Brand-grade visual craft for design work — design-system-first thinking and anti-AI-slop rules.',
  entry: 'SKILL.md',
  triggers: {
    commands: ['/design'],
    promptPatterns: ['design', 'mockup', 'prototype', 'ui', 'design system', '设计', '原型', '界面', '配色'],
    fileTypes: []
  },
  priority: 0
}

const SKILL_INSTRUCTIONS = `# Design system & craft

Hold this bar on any visual work — HTML mockups, prototypes, real UI.

## 1. Design system is the source of truth
- Look for root \`DESIGN.md\` first. When it exists and validates, it is the canonical Google-compatible project theme shared by the canvas, HTML/SVG generation, and code implementation.
- Patch its YAML front matter structurally, preserve its Markdown rationale and unknown extension keys, and use the exact current source hash for conflict-safe updates.
- Never draw a separate HTML, SVG, or freeform "style guide" artifact. Kun renders \`DESIGN.md\` through its fixed built-in specimen board.
- \`.kun-design/HANDOFF.md\` is generated project handoff, not a theme. \`.kun-design/DESIGN.md\` and \`.kun-design/design-system.json\` are compatibility/migration inputs only.
- Derive every visual decision from tokens (color, spacing scale, radius, type scale), not ad-hoc values. Keep them consistent across the whole artifact.

## 2. Avoid generic AI tells
These read as "AI made this" — do not ship them:
- Cream / sand / beige default backgrounds; default to a deliberate neutral that fits the brand.
- Purple→blue diagonal gradients as a hero default.
- Bounce / elastic / overshoot easing. Use calm, short, standard easing.
- Endlessly nested cards (a card inside a card inside a card).
- Low-contrast gray text on colored or tinted backgrounds.
- Emoji as iconography in a serious product.

## 3. Craft baseline
- **Contrast, color & a11y**: verify text contrast (WCAG AA ≥4.5:1); keep one accent for the single primary action and a 3-level neutral text ramp; use light tinted fills + faint hairline border + deep same-hue text (or 6px semantic status dots in dense rows) instead of loud 100% solid status pills; style disabled controls as flat matte muted surfaces with zero shadow; isolate destructive actions behind a hairline divider in restrained crimson; never rely on color alone; provide a \`prefers-reduced-motion\` fallback for any animation.
- **Type & data**: a real type scale (not two sizes); generous line-height for body (~1.6–1.7), tighten headings (~1.2); differentiate tight lists with weight (600) instead of inflating size; use \`text-wrap: balance\` on short headlines, \`font-variant-numeric: tabular-nums\` on numbers/prices/timers, and \`align-items: baseline\` for mixed-size numbers and units; middle-truncate long filenames/paths and right-align shortcuts as monospace keycaps.
- **Spacing & geometry**: one spacing scale applied rhythmically; group by proximity and separate with space before adding hairline dividers; align key-value pairs in two columns without colons; bottom-align sibling card CTAs (\`margin-top: auto\`); lock media to uniform \`aspect-ratio\` + \`object-fit: cover\`; use proportional input widths with internal affixes; compute nested corners concentrically (\`innerRadius = outerRadius - padding\`) and use hairline borders + layered faint shadows instead of heavy outlines or dark smudges.
- **Hierarchy & controls**: one clear focal point and one primary button per area; choose controls by semantics — Tooltip for short labels vs. Popover for clickable content, Modal for interrupting confirmations vs. Drawer to keep context, Tabs for pages vs. Segmented for views of the same data, Switch for immediate effect vs. Checkbox for form submit; fold low-frequency options with progressive disclosure and use searchable comboboxes for long lists.
- **Motion & tactile feedback**: purposeful and fast (\`cubic-bezier(0.32, 0.72, 0, 1)\` ease-out or snappy spring); directional page transitions, trigger-corner \`transform-origin\` on popovers/menus, subtle press scale (\`0.97\`), width-locked loading buttons so siblings never jump, smooth exit-before-reflow, and respect reduced-motion.
- **States & AI UI**: show layout-matched skeletons, inline validation right under the offending field, and helpful empty states (icon + one-line explanation + CTA). For AI/agent surfaces, collapse thinking into a single summary row, show per-step tool-call rows, removable context chips above the composer, inline citation pills, inline diff views, undo toasts for reversible actions, and structured approval gates before external or irreversible actions.
- **Responsive**: design mobile and desktop intentionally, add edge fades to horizontal scroll strips, opaque hairline+shadow seams to sticky headers/columns, and viewport-edge flipping on overlays.

## 4. Symptom-based critique (diagnose before editing)
When a screen feels "off", classify the symptom first and apply the targeted fix:
- **Cramped**: separate container padding from item gap, tighten label-to-input proximity, add whitespace before dividers, align card CTAs at the bottom, clamp card excerpts, cap tag overflow (\`+N\`), and fold secondary settings with progressive disclosure.
- **No focus**: reserve one accent and one primary button per area, enforce a 3-step text tone ramp, use weight instead of oversized text in dense rows, align numbers/units on one baseline, and isolate destructive items.
- **Muddy**: replace nested cards, heavy borders, and dark smudge shadows with hairline borders, concentric radii, layered faint shadows, tint-and-shade status pills (or 6px status dots), flat matte disabled controls, and \`tabular-nums\`.
- **Stiff**: replace linear/hard cuts with ease-out or spring settling, directional transitions, origin-aware menus, tactile press states, width-locked loading buttons, and exit motion before reflow.

## 5. Output
- Choose the artifact that matches the request: self-contained HTML for interactive UI, SVG for vector illustration or motion, and editable native shapes for whiteboard structure.
- Make HTML/SVG runnable as-is. Prefer system fonts or a single well-chosen web font.
- When the user iterates, change only what they asked for — keep the rest stable.
`

let seedPromise: Promise<void> | null = null

export function ensureBundledSkills(kunHomeDir: string): Promise<void> {
  seedPromise ??= seedDesignSystemSkill(join(kunHomeDir, 'skills'))
  return seedPromise
}

async function seedDesignSystemSkill(skillsRoot: string): Promise<void> {
  const markerPath = join(skillsRoot, BUNDLED_SEED_MARKER)
  try {
    await stat(markerPath)
    return
  } catch {
    // not seeded yet
  }
  let seeded = false
  try {
    const skillDir = join(skillsRoot, SKILL_ID)
    await mkdir(skillDir, { recursive: true })
    await writeFile(join(skillDir, 'skill.json'), `${JSON.stringify(SKILL_MANIFEST, null, 2)}\n`, 'utf8')
    await writeFile(join(skillDir, 'SKILL.md'), SKILL_INSTRUCTIONS, 'utf8')
    seeded = true
  } catch (error) {
    console.error('[skill] failed to seed bundled design skill:', error)
  }
  if (seeded) {
    await mkdir(skillsRoot, { recursive: true })
    await writeFile(markerPath, `${SKILL_ID}\n`, 'utf8').catch(() => undefined)
  }
}
