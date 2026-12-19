import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { reanchorComment, type ReanchorResult } from './review-anchor.js'

type FixtureCase = {
  name: string
  line: number
  anchor: { lineText: string; before: string[]; after: string[] }
  file: string
  expected: ReanchorResult
}

const FIXTURES = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('./__fixtures__/review-anchor.json', import.meta.url)),
    'utf8'
  )
) as { cases: FixtureCase[] }

describe('range re-anchoring', () => {
  const rangeLines = ['start', '  middle', 'end']
  const anchor = { lineText: rangeLines[0], rangeLines, before: ['one', 'two'], after: ['three'] }
  const block = [...anchor.before, ...rangeLines, ...anchor.after]
  const input = { line: 3, anchor }

  it('moves only an intact block and uses context outside both ends in file order', () => {
    expect(reanchorComment(input, ['p', ...block])).toEqual({ line: 4 })
    expect(reanchorComment(input, [...Array(30).fill('pad'), ...block])).toEqual({ line: 33 })
    expect(reanchorComment({ ...input, line: 1 }, ['one', 'two', ...rangeLines, 'other', ...block]))
      .toEqual({ line: 9 })
  })

  it('does not break ties by distance, even for a copy outside the search window', () => {
    expect(reanchorComment(input, [...block, ...block])).toEqual({ outdated: true })
    expect(reanchorComment(input, [...block, ...Array(30).fill('pad'), ...block])).toEqual({ outdated: true })
    expect(reanchorComment({ line: 1, anchor: { ...anchor, before: [], after: [] } },
      [...rangeLines, 'pad', ...rangeLines])).toEqual({ outdated: true })
  })

  it('rejects internal edits, insertions, deletion and a surviving unrelated copy', () => {
    for (const changed of [
      ['start', 'middle', 'end'], ['start', 'end'], ['start', '  middle'],
      ['start', 'insert', '  middle', 'end'], ['start', 'edited', 'end', ...block]
    ]) {
      expect(reanchorComment(input, [...anchor.before, ...changed, ...anchor.after])).toEqual({ outdated: true })
    }
  })
})

describe('kun review reanchor (shared fixture)', () => {
  it('loads the shared fixture', () => {
    expect(FIXTURES.cases.length).toBeGreaterThan(0)
  })

  it.each(FIXTURES.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const result = reanchorComment(
      { line: c.line, anchor: c.anchor },
      c.file.split('\n')
    )
    expect(result).toEqual(c.expected)
  })
})
