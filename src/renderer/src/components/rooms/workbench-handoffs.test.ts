import { describe, expect, it } from 'vitest'
import { groupHandoffs, readableCommand, workbenchConclusion } from './workbench-handoffs'

const now = Date.parse('2026-12-23T04:00:00.000Z')

describe('handed-off work', () => {
  it('puts decisions first and stops counting a snoozed one until it is due', () => {
    const items = [
      { id: 'run', status: 'running' }, { id: 'plan', status: 'scheduled' }, { id: 'ask', status: 'awaiting_confirmation' },
      { id: 'later', status: 'awaiting_confirmation', snoozedUntil: '2026-12-23T05:00:00.000Z' }, { id: 'done', status: 'completed' }
    ]
    const grouped = groupHandoffs(items, now)
    expect(grouped.items.map((item) => item.id)).toEqual(['ask', 'run', 'plan', 'later'])
    expect(grouped.counts).toEqual({ needs: 1, running: 1, planned: 2 })
    expect(grouped.confirmOnly).toBe(true)
    expect(groupHandoffs(items, now + 2 * 3_600_000).counts.needs).toBe(2)
    expect(groupHandoffs([...items, { id: 'stuck', status: 'needs_attention' }], now).confirmOnly).toBe(false)
  })

  it('reads a result without Markdown marks or headings', () => {
    expect(workbenchConclusion('### 根因\n\n**已完成修复。** 见 [`a.ts`](a.ts)\n- 测试通过')).toBe('已完成修复。 见 a.ts 测试通过')
    expect(workbenchConclusion('')).toBe('')
  })

  it('hides shell setup in front of a command and keeps a bare one', () => {
    expect(readableCommand('export PATH=/opt/bin:$PATH NO_COLOR=1; node_modules/.bin/vitest run')).toBe('node_modules/.bin/vitest run')
    expect(readableCommand('cd /work && CI=1 npm test')).toBe('npm test')
    expect(readableCommand('git status --short')).toBe('git status --short')
    expect(readableCommand('export PATH=/opt/bin:$PATH')).toBe('export PATH=/opt/bin:$PATH')
  })
})
