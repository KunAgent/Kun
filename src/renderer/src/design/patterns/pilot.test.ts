import { describe, expect, it } from 'vitest'
import { buildDesignTurnPrompt } from '../design-turn-prompt/entry'
import { buildDesignTaskProfileInput, designContextFromTaskProfile } from '../design-task-profile-input'
import { pilotCases } from './fixtures/pattern-match-cases'
import { DesignTaskProfileInputSchema } from '../../../../../kun/src/contracts/design-task-profile'
import { patternCatalog } from './catalog'

// Paired prompt inputs only. The model's generated behavior must be evaluated separately.
function sample(brief: string, mode?: 'auto' | 'off' | 'manual', id?: string) {
  const profile = buildDesignTaskProfileInput({
    selection: { outputMedium: 'html', target: 'web', preset: 'none' },
    documentTarget: { documentId: 'doc', boardArtifactId: 'board' },
    designContext: mode ? { patternChoice: { mode, ids: id ? [id] : undefined } } : {}, brief
  })
  const parsed = DesignTaskProfileInputSchema.parse(JSON.parse(JSON.stringify(profile)))
  const prompt = buildDesignTurnPrompt({ target: 'html', mode: 'text', workspaceRoot: '/workspace',
    text: brief, artifactRelativePath: '.kun-design/doc/page/v1.html', designContext: designContextFromTaskProfile(parsed) })
  return { prompt, snapshot: parsed.patternSnapshot }
}

describe('paired pilot prompts', () => {
  it.each(pilotCases)('$id compares to the unconfigured path', ({ brief, expected }) => {
    const baseline = sample(brief)
    expect(sample(brief, 'off')).toEqual(baseline)
    expect(baseline.snapshot).toBeUndefined()
    const treatment = sample(brief, 'auto')
    expect(treatment.snapshot?.cards[0].id).toBe(expected)
    if (!expected) expect(treatment).toEqual(baseline)
    else {
      expect(treatment.prompt.split(treatment.snapshot!.cards[0].body)).toHaveLength(2)
      expect(treatment.prompt.length - baseline.prompt.length).toBeLessThan(2000)
    }
  })
  it.each(patternCatalog)('$id survives the actual runtime schema', ({ id }) => {
    expect(sample('继续设计', 'manual', id).snapshot?.cards[0].id).toBe(id)
  })
})
