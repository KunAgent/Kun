import { describe, expect, it } from 'vitest'
import { parseMemoryImport } from '@shared/memory-import-export'
import type { CoreMemoryRecordJson as Memory } from '../../agent/kun-contract'
import { hubScopes, indexMemories, isFollowUp, isLesson, lessonInput, matchesMemory, personal,
  portableSelection, scopeId, withinDates } from './hub-model'

const stamp = '2026-12-02T00:00:00.000Z'
const now = Date.parse(stamp)
const record = (id: string, patch: Partial<Memory> = {}): Memory => ({ id, scope: 'user', content: id,
  updatedAt: stamp, createdAt: stamp, revision: 2, ...patch })

describe('personal memory hub index', () => {
  it('isolates personal, workspace, project and private records, including through linked decisions', () => {
    const chosen = record('chosen', { supersedes: 'old', tags: ['人物:林', 'event:release'], content: 'Discussed with @Lin' })
    const entries = [chosen, record('old', { supersedes: 'hidden', supersededAt: stamp }),
      record('hidden', { disabledAt: stamp, supersededAt: stamp }), record('deleted', { deletedAt: stamp }),
      record('expired', { expiresAt: stamp }), record('future', { timelineFrom: now + 1 }), record('rule', { authority: 'directive' }),
      record('missing', { timelineBodyUnavailable: true }), record('work', { scope: 'workspace', workspace: '/A' }),
      record('project', { scope: 'project', project: '/A' }), { ...record('private', { scope: 'project', project: '/secret' }), agentContext: {} }]
    const scopes = hubScopes(entries, '/A')
    expect(scopes.size).toBe(3)
    expect(scopes.has(scopeId({ scope: 'project', path: '/secret' }))).toBe(false)
    const index = indexMemories(entries, personal, now)
    expect(index.active).toEqual([chosen])
    expect(index.predecessors(chosen).map(r => r.id)).toEqual(['old'])
    expect([...index.entities.keys()]).toEqual(['person:林', 'event:release', 'person:Lin'])
    expect(indexMemories(entries, { scope: 'workspace', path: '/a' }, now).active).toEqual([])
    expect(matchesMemory(chosen, 'RELEASE')).toBe(true)
  })

  it('flags duplicate and conflicting values without merging uncertain statements', () => {
    const index = indexMemories([record('a', { content: '项目已经换成 pnpm' }), record('b', { content: 'This project uses pnpm' }),
      record('c', { content: 'Use npm' }), record('d', { content: 'Only use npm when testing' })], personal, now)
    expect(index.issues.get('b')).toEqual(expect.arrayContaining(['conflict', 'duplicate']))
    expect(index.issues.get('c')).toContain('conflict')
    expect(index.issues.get('d')).not.toContain('conflict')
    expect(index.active).toHaveLength(4)
  })

  it('checks revision and lifecycle at export and never exports evidence, history or directives', () => {
    const selected = new Map([['one', 2]])
    const one = record('one', { sourceThreadId: 'excluded_thread', sources: [{ id: 'excluded_evidence',
      kind: 'imported', trust: 'imported', locator: 'excluded_path', excerpt: 'excluded_excerpt' }] })
    const archive = portableSelection([one, record('excluded_other')], personal, selected, now)!
    expect(archive).not.toContain('excluded')
    expect(parseMemoryImport(archive)).toMatchObject({ kind: 'portable', records: [{ content: 'one', authority: 'reference', sources: [] }] })
    for (const patch of [{ revision: 3 }, { expiresAt: stamp }, { authority: 'directive' as const }]) {
      expect(portableSelection([{ ...one, ...patch }], personal, selected, now)).toBeUndefined()
    }
  })

  it('requires conditions, solution and validation for a playbook and never claims verified trust', () => {
    const lesson = { when: 'offline', failed: '', solution: 'use cache', verify: 'run the suite' }
    const input = lessonInput({ scope: 'workspace', path: '/A' }, lesson, s => s)!
    expect(input).toMatchObject({ targetPath: '/A', type: 'insight', authority: 'reference', tags: ['playbook'] })
    expect(input).not.toHaveProperty('sources')
    expect(isLesson(record('entry', input))).toBe(true)
    expect(isFollowUp(record('entry', { tags: ['待跟进'] }))).toBe(true)
    for (const field of ['when', 'solution', 'verify']) expect(lessonInput(personal, { ...lesson, [field]: ' ' }, s => s)).toBeUndefined()
  })

  it('filters inclusive local dates and omits undated results only when a filter is set', () => {
    const dates = { from: '2026-12-01', to: '2026-12-02' }
    expect(withinDates('2026-12-01', dates)).toBe(true)
    expect(withinDates(new Date(2026, 11, 2, 23, 59).toISOString(), dates)).toBe(true)
    expect(withinDates('2026-12-03', dates)).toBe(false)
    expect(withinDates('', dates)).toBe(false)
    expect(withinDates('', { from: '', to: '' })).toBe(true)
  })
})
