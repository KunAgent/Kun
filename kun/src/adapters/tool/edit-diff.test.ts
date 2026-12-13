import { describe, expect, it } from 'vitest'
import {
  applyEditsToNormalizedContent,
  fuzzyFindText,
  generateDisplayDiff
} from './edit-diff.js'

describe('edit-diff fuzzy matching and normalization', () => {
  it('maps fuzzy matches back to the original slice without rewriting untouched text or trailing spaces', () => {
    const original = [
      'const greeting = \u2018hello\u2019   ',
      'const ligature = \uFB01le   ',
      'const untouched = \u201Ckeep\u201D  '
    ].join('\n')

    const { baseContent, newContent } = applyEditsToNormalizedContent(
      original,
      [{ oldText: "const greeting = 'hello'", newText: "const greeting = 'hi'" }],
      'sample.ts'
    )

    expect(baseContent).toBe(original)
    expect(newContent).toBe([
      "const greeting = 'hi'   ",
      'const ligature = \uFB01le   ',
      'const untouched = \u201Ckeep\u201D  '
    ].join('\n'))

    const diff = generateDisplayDiff(baseContent, newContent)
    expect(diff).toContain('-1 const greeting = \u2018hello\u2019')
    expect(diff).toContain("+1 const greeting = 'hi'")
    expect(diff).not.toContain('-2 ')
    expect(diff).not.toContain('-3 ')
  })

  it('handles NFKC expansions and combining characters without splitting ligatures', () => {
    const content = 'prefix \uFB01le cafe\u0301 suffix'
    const ligatureMatch = fuzzyFindText(content, 'file')
    expect(ligatureMatch).toEqual({
      found: true,
      index: 7,
      matchLength: 3,
      usedFuzzyMatch: true,
      contentForReplacement: content
    })
    expect(content.slice(ligatureMatch.index, ligatureMatch.index + ligatureMatch.matchLength)).toBe('\uFB01le')

    // Partial match ending strictly inside an expanded ligature is rejected.
    expect(fuzzyFindText('x\uFB01y', 'xf').found).toBe(false)

    const combiningResult = applyEditsToNormalizedContent(
      content,
      [{ oldText: 'caf\u00E9', newText: 'tea' }],
      'unicode.txt'
    )
    expect(combiningResult.baseContent).toBe(content)
    expect(combiningResult.newContent).toBe('prefix \uFB01le tea suffix')
  })

  it('rejects whitespace-only oldText that normalizes to empty string on fuzzy match', () => {
    expect(fuzzyFindText('a', '   ').found).toBe(false)
    expect(fuzzyFindText('hello', '\u00A0\u00A0').found).toBe(false)
    expect(() =>
      applyEditsToNormalizedContent('a', [{ oldText: '   ', newText: 'injected' }], 'tiny.txt')
    ).toThrow(/Could not find/)
  })

  it('uses exact occurrence counting when an exact match succeeds', () => {
    const content = "const a = 'hello'\nconst b = \u2018hello\u2019\n"
    const { baseContent, newContent } = applyEditsToNormalizedContent(
      content,
      [{ oldText: "'hello'", newText: "'world'" }],
      'quotes.ts'
    )
    expect(baseContent).toBe(content)
    expect(newContent).toBe("const a = 'world'\nconst b = \u2018hello\u2019\n")
  })
})
