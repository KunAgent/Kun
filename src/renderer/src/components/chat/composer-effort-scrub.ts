import {
  clamp,
  orderComposerReasoningRailEfforts,
  type ComposerReasoningEffort
} from './floating-composer-model-picker-logic'

/** Horizontal travel before a press turns into a scrub instead of a tap. */
export const EFFORT_SCRUB_ACTIVATE_PX = 6
/** Horizontal travel that moves the selection by one level. */
export const EFFORT_SCRUB_STEP_PX = 26

/** Levels in rail order, with Auto leading when the model supports it. */
export function composerReasoningRail(
  options: readonly { id: ComposerReasoningEffort }[]
): ComposerReasoningEffort[] {
  const ids = options.map((option) => option.id)
  const levels = orderComposerReasoningRailEfforts(ids).filter((effort) => effort !== 'auto')
  return ids.includes('auto') ? ['auto', ...levels] : levels
}

export function composerEffortScrubActivated(deltaX: number): boolean {
  return Number.isFinite(deltaX) && Math.abs(deltaX) >= EFFORT_SCRUB_ACTIVATE_PX
}

/** The level reached after dragging `deltaX` from `start`; the rail is clamped, never wrapped. */
export function composerEffortForScrub(
  rail: readonly ComposerReasoningEffort[],
  start: ComposerReasoningEffort,
  deltaX: number,
  stepPx: number = EFFORT_SCRUB_STEP_PX
): ComposerReasoningEffort | undefined {
  if (rail.length === 0) return undefined
  const startIndex = Math.max(0, rail.indexOf(start))
  const steps = Number.isFinite(deltaX) && stepPx > 0 ? Math.trunc(deltaX / stepPx) : 0
  return rail[clamp(startIndex + steps, 0, rail.length - 1)]
}
