import { afterEach, describe, expect, it } from 'vitest'
import {
  dispatchGuidanceForTools,
  dispatchPreferenceSection,
  MANAGER_DISPATCH_GUIDANCE,
  setDispatchPreferenceSource,
  setTopicBriefGuidanceSource
} from './dispatch-guidance.js'

describe('dispatch guidance preference', () => {
  afterEach(() => {
    setDispatchPreferenceSource(undefined)
    setTopicBriefGuidanceSource(undefined)
  })

  it('adds the live user preference for bridged main Agents', () => {
    let preference = ''
    setDispatchPreferenceSource(() => preference)
    expect(dispatchGuidanceForTools([{ name: 'worker_create' }])).toEqual([MANAGER_DISPATCH_GUIDANCE])
    preference = 'Reviews go to codex.'
    const blocks = dispatchGuidanceForTools([{ name: 'worker_create' }])
    expect(blocks).toHaveLength(2)
    expect(blocks[1]).toContain('Reviews go to codex.')
    expect(dispatchGuidanceForTools([{ name: 'read' }])).toEqual([])
  })

  it('keeps preferences advisory and explains safe parent fallback', () => {
    const block = dispatchPreferenceSection('Reviews: codex')
    expect(block).toContain('not a fixed workflow')
    expect(block).toContain('original conversation with its own Agent and model')
    expect(block).toContain('cannot expand permissions')
    expect(block).toContain('preserve the existing replacement/review policy')
  })

  it('trims and caps the preference text', () => {
    expect(dispatchPreferenceSection('  \n ')).toBe('')
    const block = dispatchPreferenceSection(`  ${'a'.repeat(2_500)}  `)
    expect(block).toContain('a'.repeat(2_000))
    expect(block).not.toContain('a'.repeat(2_001))
  })

  it('injects Autopilot Chief guidance and Topic Brief for SDK-bridged third-party Agents (Claude Code / Cursor)', () => {
    setTopicBriefGuidanceSource((threadId) => threadId === 'thr_sdk' ? {
      version: 1,
      threadId: 'thr_sdk',
      revision: 2,
      autopilot: true,
      goal: 'Ship third-party Chief support',
      progress: 'Testing SDK bridge',
      next: 'Verify Cursor and Claude Code',
      waitingOnYou: [],
      recentCompleted: [],
      compactionCount: 0,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z'
    } : undefined)

    const blocks = dispatchGuidanceForTools([{ name: 'worker_create' }], 'thr_sdk')
    const chief = blocks.find((block) => block.includes('<kun_autopilot_mode>'))
    expect(chief).toMatch(/research worker finishes:.*acceptance criteria.*NEVER call `workspace_integrate`.*instead of passing/)
    expect(chief).toContain('end the turn without polling')
    expect(chief).toMatch(/checks and review pass.*worker_verdict.*Confirm the verdict before calling `workspace_integrate`.*existing Autopilot authority/)
    expect(chief).toContain('at most 3 revision rounds')
    expect(blocks.some((block) => block.includes('taskKind: "research"'))).toBe(true)
    expect(blocks.some((block) => block.includes('single_select'))).toBe(true)
    expect(blocks.some((block) => block.includes('parentTaskSeq'))).toBe(true)
    expect(blocks.some((block) => block.includes('Ship third-party Chief support'))).toBe(true)
  })
})
