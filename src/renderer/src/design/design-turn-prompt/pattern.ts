import type { DesignPagePlanEntry } from '../design-pages'
import { skipPatternBrief, type PatternSnapshot } from '../patterns'
import type { DesignTurnOptions } from './shared'

export function patternForBrief(snapshot: PatternSnapshot | undefined, brief: string): PatternSnapshot | undefined {
  return snapshot?.scope === 'html' && !skipPatternBrief(brief) ? snapshot : undefined
}

export function patternPlanPrompt(prompt: string, snapshot?: PatternSnapshot): string {
  if (!snapshot) return prompt
  return [
    prompt,
    '',
    `Locked HTML pattern plan (${snapshot.hash}):`,
    ...snapshot.cards.map((card) => `${card.id}@${card.revision}: ${card.states.join(', ')}`),
    'Use the exact state IDs in each relevant page’s states array. Assign each state once. Do not add pages for states; honor a single-screen request with interactive branches or notes.'
  ].join('\n')
}

/** Allocate before creating drafts. Older planner replies may omit the states field. */
export function allocatePatternStates(snapshot: PatternSnapshot, plan: DesignPagePlanEntry[]): string[][] {
  const states = [...new Set(snapshot.cards.flatMap((card) => card.states))]
  const assignments = plan.map((): string[] => [])
  const unassigned: string[] = []
  for (const state of states) {
    const owner = plan.findIndex((page) => page.states?.includes(state))
    if (owner < 0) unassigned.push(state)
    else assignments[owner].push(state)
  }
  // Prefer screens the planner identified as relevant over unrelated siblings.
  const claimed = assignments.filter((group) => group.length > 0)
  const eligible = claimed.length ? claimed : assignments
  if (eligible.length) unassigned.forEach((state, index) => eligible[index % eligible.length].push(state))
  return assignments
}

export function htmlPatternLines(options: DesignTurnOptions): string[] {
  const snapshot = options.designContext?.patternSnapshot
  if (!snapshot || options.canvasEngine === 'excalidraw') return []
  // A delegated brief includes generated context. Only the parent user brief controls skipping.
  const assigned = options.patternStates
  if (!assigned && !patternForBrief(snapshot, options.text ?? '')) return []
  return [
    '',
    `Locked HTML pattern (${snapshot.hash}):`,
    ...(options.basePath || options.htmlElementContext
      ? ['Read the original first. Apply only requested changes inside the selected scope. Preserve unrelated layout, content and interactions.']
      : []),
    assigned
      ? `Only cover these assigned states here: ${assigned.join(', ') || 'none (shared constraints only)'}. Do not add other flows or screens.`
      : 'Keep the states on this single screen as interactive branches or design notes. Do not add screens.',
    ...snapshot.cards.flatMap((card) => [
      `${card.id}@${card.revision}:`,
      // Preserve locked rules verbatim; the page assignment replaces only the compiled state list.
      assigned && !card.states.every((state) => assigned.includes(state))
        ? card.body.split('\n').filter((line) => line !== `状态：${card.states.join('、')}`).join('\n')
        : card.body
    ])
  ]
}
