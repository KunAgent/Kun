import { expect, it } from 'vitest'
import { detailLevel, type DetailLevel } from './canvas-stream'

it('suppresses zoom boundary chatter and supports direct jumps across both levels', () => {
  let level: DetailLevel = 'full'
  const changes: DetailLevel[] = []
  for (const zoom of [.71, .69, .7, .66, .69, .71, .36, .34, .32, .35, .38, .41, .74, .1, 1]) {
    const next = detailLevel(zoom, level)
    if (next !== level) changes.push(next)
    level = next
  }
  expect(changes).toEqual(['near', 'far', 'near', 'full', 'far', 'full'])
})
