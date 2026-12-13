import { describe, expect, it } from 'vitest'
import { compilePatterns, PATTERN_BODY_BUDGET } from './compile'
import { patternCatalog, type PatternCard } from './index'

const primary = patternCatalog.find((card) => card.id === 'review-decision')!
const auxiliary = patternCatalog.find((card) => card.id === 'run-evidence')!

function bodyLength(card: PatternCard): number {
  return compilePatterns('auto', card)!.cards[0].body.length
}

describe('pattern body budget', () => {
  it('accepts a body exactly at the 1500-character budget and drops the auxiliary first', () => {
    const example = primary.example + '例'.repeat(PATTERN_BODY_BUDGET - bodyLength(primary))
    const snapshot = compilePatterns('auto', { ...primary, example }, auxiliary)
    expect(snapshot?.cards.map((card) => card.id)).toEqual(['review-decision'])
    expect(snapshot?.cards[0].body).toHaveLength(PATTERN_BODY_BUDGET)
    expect(snapshot?.cards[0].body).toContain(example)
  })

  it('drops only the optional example when primary constraints still fit', () => {
    const rules = [...primary.rules, '必须保留这个约束。']
    const snapshot = compilePatterns('auto', { ...primary, example: '例'.repeat(PATTERN_BODY_BUDGET), rules })
    expect(snapshot?.cards[0].body).not.toContain('示例（')
    for (const rule of rules) expect(snapshot?.cards[0].body).toContain(rule)
    expect(snapshot?.cards[0].checks).toEqual(primary.checks)
  })

  it('does not truncate critical constraints to manufacture a valid snapshot', () => {
    const oversized = { ...primary, rules: ['约'.repeat(PATTERN_BODY_BUDGET)] }
    expect(compilePatterns('manual', oversized)).toBeUndefined()
  })
})
