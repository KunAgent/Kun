import { describe, expect, it } from 'vitest'
import { designPatternHash } from './design-pattern-hash.js'
import { DesignTaskProfileInputSchema, type DesignTaskProfileInput } from './design-task-profile.js'
import { lockDesignTaskProfile, sameDesignTaskProfile } from '../domain/design-task-profile.js'

const card = { id: 'source-quota', revision: 1, body: 'Never fake a zero.', checks: ['retry-isolation'], states: ['fresh'], reason: 'test' }
function input(cards = [structuredClone(card)]): DesignTaskProfileInput {
  const payload = { version: 1, mode: 'auto', scope: 'html', cards } as const
  return { version: 1, documentTarget: { documentId: 'doc', boardArtifactId: 'board' }, target: 'web',
    outputMedium: 'html', preset: 'none', context: { tone: [], designGuidelines: 'a'.repeat(4000) },
    patternSnapshot: { ...payload, hash: designPatternHash(payload) } }
}

describe('pattern lock', () => {
  it('locks independent copies, including nested lists and full-length user guidance', () => {
    const submitted = input()
    const locked = lockDesignTaskProfile(submitted, 'turn')
    submitted.patternSnapshot!.cards[0].checks.length = 0
    expect(sameDesignTaskProfile(locked, input())).toBe(true)
    expect(sameDesignTaskProfile(locked, input([{ ...card, revision: 2 }]))).toBe(false)
    expect(locked.context.designGuidelines).toHaveLength(4000)
  })
  it('rejects wrong medium, drift, unknown fields, duplicates and overflow', () => {
    const valid = input()
    for (const invalid of [
      { ...valid, outputMedium: 'image' }, { ...valid, canvasEngine: 'excalidraw' },
      { ...valid, patternSnapshot: { ...valid.patternSnapshot, hash: '01234567' } },
      { ...valid, patternSnapshot: { ...valid.patternSnapshot, script: 'noop' } },
      input([]), input([card, card]), input([{ ...card, states: ['x', 'x'] }]),
      input([{ ...card, checks: [] }]), input([card, { ...card, id: 'extra', body: 'x'.repeat(1500) }])
    ]) expect(DesignTaskProfileInputSchema.safeParse(invalid).success).toBe(false)
  })
})
