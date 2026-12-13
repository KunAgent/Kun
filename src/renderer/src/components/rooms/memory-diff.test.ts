import { describe, expect, it } from 'vitest'
import { diffMemoryText, parseInlineCodeSpans, plainMemoryText, renderInlineCodeRuns } from './memory-diff'

describe('memory-diff', () => {
  it('parses paired single-backtick inline code spans and keeps unmatched backticks literal', () => {
    const parsed = parseInlineCodeSpans('Path `~/Library/Application Support/Kun` and trailing `tick')
    expect(parsed.plain).toBe('Path ~/Library/Application Support/Kun and trailing `tick')
    expect(parsed.codeRanges).toEqual([[5, 38]])
    expect(plainMemoryText('Use `pnpm`')).toBe('Use pnpm')
    expect(renderInlineCodeRuns('Run `npm test` now')).toEqual([
      { text: 'Run ', diff: 'equal', code: false },
      { text: 'npm test', diff: 'equal', code: true },
      { text: ' now', diff: 'equal', code: false }
    ])
  })

  it('keeps paths unhighlighted when only the updated memory adds backticks', () => {
    const prev =
      'The assistant identified ~/Library/Application Support/Kun TestFlight Review/restore as a Tart macOS virtual machine image used for TestFlight review and reported that deleting it would require downloading it again.'
    const next =
      'The assistant identified `~/Library/Application Support/Kun TestFlight Review/restore` as the TestFlight review virtual machine image and noted that deleting it would discard its saved state.'

    const result = diffMemoryText(prev, next)
    const codeRun = result.proposedRuns.find((run) => run.code)
    expect(codeRun).toEqual({
      text: '~/Library/Application Support/Kun TestFlight Review/restore',
      diff: 'equal',
      code: true
    })
    expect(result.proposedRuns.some((run) => run.diff === 'added' && run.text.includes('discard'))).toBe(true)
    expect(result.previousRuns.some((run) => run.diff === 'removed' && run.text.includes('downloading'))).toBe(true)
    expect(result.changeCount).toBeGreaterThanOrEqual(2)
    expect(result.inlineRuns.map((run) => (run.diff !== 'removed' ? run.text : '')).join('')).toBe(
      plainMemoryText(next)
    )
    expect(result.inlineRuns.map((run) => (run.diff !== 'added' ? run.text : '')).join('')).toBe(
      plainMemoryText(prev)
    )
  })

  it('diffs CJK characters cleanly', () => {
    const result = diffMemoryText('默认使用 npm 安装依赖', '默认使用 pnpm 安装项目依赖')
    expect(result.proposedRuns.filter((run) => run.diff === 'added').map((run) => run.text).join('')).toContain('pnpm')
    expect(result.proposedRuns.filter((run) => run.diff === 'added').map((run) => run.text).join('')).toContain('项目')
    expect(result.previousRuns.filter((run) => run.diff === 'removed').map((run) => run.text).join('')).toBe('npm')
    expect(result.changeCount).toBe(2)
  })

  it('reports 1 change for formatting-only backtick changes and 0 for identical text', () => {
    expect(diffMemoryText('Keep it short.', 'Keep it short.').changeCount).toBe(0)
    expect(diffMemoryText('Use pnpm', 'Use `pnpm`').changeCount).toBe(1)
  })
})
