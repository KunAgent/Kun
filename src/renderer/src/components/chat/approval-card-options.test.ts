import { beforeAll, describe, expect, it } from 'vitest'
import i18n from '../../i18n'
import { approvalOptionRows } from './approval-card-options'

describe('approval option rows (rendered copy)', () => {
  beforeAll(async () => {
    await i18n.loadLanguages('zh')
  })
  const zh = (key: string, options?: Record<string, unknown>) => i18n.t(key, { lng: 'zh', ...options })
  const en = (key: string, options?: Record<string, unknown>) => i18n.t(key, { lng: 'en', ...options })

  it('describes allow once, a scoped always and deny like the design', () => {
    const { rows, deny } = approvalOptionRows('command', [
      { optionId: 'once', name: 'Allow', kind: 'allow_once' },
      { optionId: 'always', name: 'Always Allow `npx vitest:*`', kind: 'allow_always' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' }
    ], zh)
    expect(rows.map((row) => row.label)).toEqual(['仅允许这一次', '始终允许'])
    expect(rows[1].description).toEqual({ code: 'npx vitest:*' })
    expect(deny).toMatchObject({ label: '拒绝', choice: { optionId: 'no' } })
  })

  it('keeps the full subject, whitespace, tool qualifier and wildcard syntax', () => {
    const scopes = ['npm test:*', 'npm test:**', '*', 'pnpm  --filter @kun/renderer exec vitest run '.repeat(2)]
    const { rows } = approvalOptionRows('command', [
      ...scopes.map((scope) => ({ optionId: scope, name: 'Always allow `' + scope + '`', kind: 'allow_always' as const })),
      { optionId: 'bash', name: 'Always allow Bash(npm test:*)', kind: 'allow_always' }
    ], en)
    expect(rows.map(row => row.description)).toEqual([...scopes, 'Bash(npm test:*)'].map(code => ({ code })))
  })

  it('localizes explicit session lifetimes without dropping unknown qualifications', () => {
    const names = ['Allow edits in "src/main/" for this session', 'Allow `npm test` for this session',
      'Always allow `a` except `b`', 'Allow edits in "src/main/" for 24 hours', 'Allow `a` and `b`']
    const { rows } = approvalOptionRows('edit', names.map(name => ({ optionId: name, name, kind: 'allow_always' })), zh)
    expect(rows[0]).toMatchObject({ label: '本次会话内允许修改，不再询问', description: { code: 'src/main/' } })
    expect(rows[1]).toMatchObject({ label: '本次会话内允许，不再询问', description: { code: 'npm test' } })
    expect(rows.slice(2).map(row => row.description)).toEqual(names.slice(2).map(text => ({ text })))
  })

  it('puts allow once first whatever order the runtime lists, keeping deny last', () => {
    const { rows, deny } = approvalOptionRows('command', [
      { optionId: 'always', name: 'Always Allow', kind: 'allow_always' },
      { optionId: 'never', name: 'Always Reject', kind: 'reject_always' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      { optionId: 'once', name: 'Allow', kind: 'allow_once' }
    ], en)
    expect(rows.map((row) => row.choice)).toEqual([{ optionId: 'once' }, { optionId: 'always' }, { optionId: 'never' }])
    expect(rows.map((row) => row.decision)).toEqual(['allow', 'allow', 'deny'])
    expect(deny.choice).toEqual({ optionId: 'no' })
  })

  it('does not promise a session boundary for an unscoped always option', () => {
    const { rows } = approvalOptionRows('command', [{ optionId: 'a', name: 'Always Allow', kind: 'allow_always' }], zh)
    expect(rows[0].label).toBe('始终允许')
    expect(rows[0].description).toBeUndefined()
  })
})
