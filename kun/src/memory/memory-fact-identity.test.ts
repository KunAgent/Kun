import { describe, expect, it } from 'vitest'
import { MemoryRecord } from '../contracts/memory.js'
import { decideMemoryCandidate } from './memory-distillation.js'
import { buildMemoryDistillationApplyReceipt, MemoryDistillationConflictError } from './memory-distillation-apply.js'
import { MEMORY_DISTILLATION_FIXTURES } from './memory-distillation-fixtures.js'
import { MemoryDistillationPendingStore } from './memory-distillation-pending-store.js'
import { inferSingleFact } from './memory-fact-identity.js'
import { backends, day, replayFixture } from './memory-longitudinal.test-support.js'
import { relationCandidates } from './memory-relation-analysis.js'
import { resolveMemoryTurnContext } from './memory-turn-context.js'

it('does not infer a global value from a topic, condition, negation, or a local exception', () => {
  for (const value of ['Do not use npm', 'Use npm if offline', 'Use yarn for the mobile app',
    '通常不用 pnpm', '本项目用 npm，前端使用 yarn', 'The package manager changed.']) {
    expect(inferSingleFact(value), value).toBeUndefined()
  }
  expect(inferSingleFact('请用中文回答。')).toEqual(inferSingleFact('Answer in Chinese.'))
  expect(inferSingleFact('用户偏好编辑器深色主题')).toEqual(inferSingleFact('I prefer a dark editor theme'))
})

it('recognizes an equivalent translation or a conflicting create without trusting model comparisons', () => {
  const sample = MEMORY_DISTILLATION_FIXTURES.find(item => item.id === 'fact-create')!
  for (const [command, reason] of [['npm run test', 'duplicate'], ['pnpm test', 'conflict']]) {
    const record = MemoryRecord.parse({ id: 'prior', content: `项目测试命令：${command}`, scope: 'workspace',
      workspace: '/synthetic', createdAt: day(0), updatedAt: day(0), provenance: { kind: 'user' } })
    expect(decideMemoryCandidate(sample.assessment, [record], sample.evidence, Date.parse(day(250))))
      .toEqual({ action: 'skip', reason })
  }
})

describe.each(backends)('%s fact identity and recall', backend => {
  const mode = backend === 'Hybrid' ? 'sqlite-fts5' : 'filesystem-fallback'
  it('coalesces equivalent facts, withholds conflicting values, and follows the effective timeline', async () => {
    const f = await replayFixture()
    let store = await f.open(backend)
    const input = (content: string) => ({ scope: 'workspace' as const, ...f.access, content })
    const first = await store.createWithId('english', input('Use pnpm for this workspace.'))
    const second = await store.createWithId('chinese', input('本项目包管理器：pnpm。'))
    const other = await store.createWithId('elsewhere', { ...input('Use npm.'), ...f.foreign })
    const request = { ...f.access, query: '项目应该用哪种包管理器？', limit: 5 }
    expect(await store.retrieve(request)).toHaveLength(1)
    expect(await store.diagnostics()).toMatchObject({ lastRetrieval: { mode, filtered: { duplicate: 1 } } })
    expect(relationCandidates(first, [other, second], f.now())).toEqual([second])
    await store.timeline(second.id, { action: 'commit', operationId: 'switch', reason: 'scheduled',
      expectedRevision: 1, change: { kind: 'set', effectiveFrom: day(4), content: '本项目使用 yarn。' } }, f.access)
    expect(await store.retrieve(request)).toHaveLength(1)
    f.at(4)
    const turn = await resolveMemoryTurnContext(store, request, f.now())
    expect(turn.referenceBlocks).toEqual([])
    expect(await store.diagnostics()).toMatchObject({ lastRetrieval: { mode, filtered: { conflicting: 2 } } })
    store = await f.open(backend, true)
    expect(await store.retrieve(request)).toEqual([])
    expect((await store.retrieve({ ...request, purpose: 'tool' })).map(row => row.id).sort()).toEqual(['chinese', 'english'])
    await store.lifecycle(first.id, { action: 'disable', expectedRevision: 1 }, f.access)
    expect(await store.retrieve(request)).toMatchObject([{ id: second.id, content: '本项目使用 yarn。' }])
    f.allowWorkspace(false)
    expect(await store.retrieve(request)).toEqual([])
  })

  it('checks a non-matching sibling before injecting even when its text and type do not match the query', async () => {
    const f = await replayFixture()
    const store = await f.open(backend)
    const input = { ...f.access, scope: 'workspace' as const, factKey: 'service.region' }
    await store.createWithId('a', { ...input, content: 'Avalon', normalizedValue: 'alpha', type: 'fact' })
    await store.createWithId('b', { ...input, content: '天山', normalizedValue: 'beta', type: 'decision' })
    expect(await store.retrieve({ ...f.access, query: 'Avalon', filter: { type: 'fact' }, limit: 1 })).toEqual([])
    expect(await store.diagnostics()).toMatchObject({ lastRetrieval: { mode, filtered: { conflicting: 1 } } })
  })

  it('rechecks translations added between extraction and approval and never overwrites another ID', async () => {
    const f = await replayFixture()
    const store = await f.open(backend)
    const fixture = MEMORY_DISTILLATION_FIXTURES.find(item => item.id === 'fact-create')!
    f.at(250)
    const decision = decideMemoryCandidate(fixture.assessment, [], fixture.evidence, f.now())
    if (decision.action !== 'create') throw new Error('expected create')
    const pending = new MemoryDistillationPendingStore({ dataDir: f.access.workspace, nowIso: () => day(250) })
    await pending.beginRun('thread', 'turn')
    const [entry] = await pending.completeRun('thread', 'turn', [{ threadId: 'thread', turnId: 'turn',
      target: { scope: 'workspace', ...f.access }, candidate: decision.candidate, proposedAction: { action: 'create' } }])
    const applying = await pending.transition(entry.id, ['pending'], 'applying', {
      applyReceipt: buildMemoryDistillationApplyReceipt(entry)
    })
    await store.createWithId('late', { ...f.access, scope: 'workspace', content: '测试命令：npm run test' })
    await expect(store.commitDistillation(applying)).rejects.toThrow(/equivalent/)
    await store.update('late', { content: '测试命令：yarn test', expectedRevision: 1 }, f.access)
    await expect(store.commitDistillation(applying)).rejects.toBeInstanceOf(MemoryDistillationConflictError)
    expect(await store.list(f.access)).toMatchObject([{ id: 'late', revision: 2 }])
    await store.lifecycle('late', { action: 'disable', expectedRevision: 2 }, f.access)
    const approved = await store.commitDistillation(applying)
    expect(approved.consolidation?.sourceMemoryIds).toEqual([])
    const result = await store.timeline(approved.id, { action: 'commit', expectedRevision: 1,
      operationId: 'approved', reason: 'new test command', change: { kind: 'set', content: '测试命令：pytest' } }, f.access)
    expect(result.outcome).toBe('committed')
  })

  it('recalls Chinese paraphrases without sending preference-only or private topic matches', async () => {
    const f = await replayFixture()
    const store = await f.open(backend)
    await store.createWithId('brief', { ...f.access, scope: 'workspace', content: '我不喜欢太啰嗦的回答。' })
    await store.createWithId('other', { ...f.access, scope: 'workspace', type: 'preference', content: '周三打球。' })
    for (const query of ['按照我平时喜欢的风格总结一下。', 'What is my preferred response length?']) {
      expect(await store.retrieve({ ...f.access, query, limit: 4 })).toMatchObject([{ id: 'brief' }])
      expect(await store.diagnostics()).toMatchObject({ lastRetrieval: { mode,
        rankings: [{ features: { concept: expect.any(Number) } }] } })
    }
    expect(await store.retrieve({ ...f.access, query: 'concise password', limit: 4 })).toEqual([])
  })
})
