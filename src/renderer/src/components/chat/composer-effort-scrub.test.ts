import { describe, expect, it } from 'vitest'
import {
  composerEffortForScrub,
  composerEffortScrubActivated,
  composerReasoningRail,
  EFFORT_SCRUB_STEP_PX
} from './composer-effort-scrub'

const RAIL = ['auto', 'low', 'medium', 'high', 'max'] as const

describe('composer effort scrub', () => {
  it('puts Auto first and orders the levels', () => {
    expect(composerReasoningRail([{ id: 'max' }, { id: 'auto' }, { id: 'low' }, { id: 'high' }]))
      .toEqual(['auto', 'low', 'high', 'max'])
    expect(composerReasoningRail([{ id: 'high' }, { id: 'low' }])).toEqual(['low', 'high'])
  })

  it('treats a few pixels of travel as a tap', () => {
    expect(composerEffortScrubActivated(3)).toBe(false)
    expect(composerEffortScrubActivated(-7)).toBe(true)
    expect(composerEffortScrubActivated(Number.NaN)).toBe(false)
  })

  it('moves one level per step and clamps at both ends', () => {
    expect(composerEffortForScrub(RAIL, 'medium', EFFORT_SCRUB_STEP_PX - 1)).toBe('medium')
    expect(composerEffortForScrub(RAIL, 'medium', EFFORT_SCRUB_STEP_PX)).toBe('high')
    expect(composerEffortForScrub(RAIL, 'medium', -EFFORT_SCRUB_STEP_PX * 2)).toBe('auto')
    expect(composerEffortForScrub(RAIL, 'medium', EFFORT_SCRUB_STEP_PX * 9)).toBe('max')
    expect(composerEffortForScrub(RAIL, 'medium', -EFFORT_SCRUB_STEP_PX * 9)).toBe('auto')
  })

  it('stays put for an empty rail, an unknown start or a bad delta', () => {
    expect(composerEffortForScrub([], 'high', 100)).toBeUndefined()
    expect(composerEffortForScrub(RAIL, 'off', 0)).toBe('auto')
    expect(composerEffortForScrub(RAIL, 'high', Number.NaN)).toBe('high')
  })
})
