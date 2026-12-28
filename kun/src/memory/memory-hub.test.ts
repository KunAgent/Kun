import { expect, it, vi } from 'vitest'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { MemoryDiagnostics, MemoryRecord, MemoryRetrievalTrace } from '../contracts/memory.js'
import { extractAgentFact } from '../agents/agent-memory-facts.js'
import { compareFact, inferSingleFact } from './memory-fact-identity.js'
import { formatMemoryReferenceBlock } from './memory-context-format.js'
import { retrieveMemoryRecords } from './memory-retrieval.js'
import { memoryDiagnostics } from '../server/routes/memory.js'
import type { MemoryStore } from './memory-store.js'
import type { MemoryFeedbackRuntime } from './memory-feedback-runtime.js'

const nowIso = '2026-12-01T00:00:00.000Z'
function memory(id: string, content: string, patch: Partial<MemoryRecord> = {}) {
  return MemoryRecord.parse({ id, content, scope: 'user', confidence: 1, createdAt: nowIso, updatedAt: nowIso, ...patch })
}
function retrieve(records: MemoryRecord[], query: string, purpose: 'tool' | 'injection' | 'preview' = 'injection') {
  return retrieveMemoryRecords({ records, policy: MemoryCapabilityConfig.parse({ enabled: true, maxInjectedRecords: 4 }),
    request: { query, limit: 4, workspace: '/a', purpose, promptCharacterBudget: 2400 }, nowIso, mode: 'filesystem-fallback' })
}

it('recognizes bounded bilingual equivalents and contradictions across capture and distillation', () => {
  for (const [a, b, c] of [
    ['用户喜欢简洁回答', '回答不要太啰嗦', 'I prefer detailed replies'],
    ['主数据库使用 PostgreSQL', 'The database is Postgres', '数据库使用 SQLite'],
    ['用户偏好深色模式', 'I prefer a dark theme', '我喜欢浅色界面'],
    ['前端框架使用 React', 'UI framework is React', '前端框架改用 Vue']
  ]) {
    expect(compareFact(inferSingleFact(a), memory('one', b))).toBe('duplicate')
    expect(compareFact(inferSingleFact(a), memory('two', c))).toBe('conflict')
    expect(extractAgentFact(a)).toEqual(extractAgentFact(b))
    expect(inferSingleFact('本次' + b)).toBeUndefined()
    expect(inferSingleFact(a + '，如果需要')).toBeUndefined()
  }
  expect(retrieve([memory('a', '回答简洁'), memory('b', '回答详细')], '回答简洁').records).toEqual([])
})

it('compares only resolved, eligible references; preview and production agree without recording the prompt', () => {
  const records = [memory('first', 'Falcon status'), memory('second', 'Falcon schedule', { tags: ['project:Falcon'] }),
    memory('private', 'Falcon', { scope: 'workspace', workspace: '/b' }), memory('old', 'Falcon', { expiresAt: nowIso }),
    memory('hidden', 'Falcon', { disabledAt: nowIso })]
  const live = retrieve(records, 'Falcon')
  expect(MemoryRetrievalTrace.parse(live.trace).shadow).toMatchObject({ compared: 2, overlap: 2 })
  expect(JSON.stringify(live.trace)).not.toMatch(/Falcon|private|hidden/u)
  const preview = retrieve(records, 'Falcon', 'preview')
  expect(preview.trace.shadow).toBeUndefined()
  expect(preview.records).toEqual(live.records)
  expect(retrieve(records, 'Falcon', 'tool').trace.shadow).toBeUndefined()
})

it('only the shadow lane can find a missing topic, and it abstains on conflicts or private requests', () => {
  const light = memory('light', '我喜欢浅色主题')
  const records = [light, memory('private', 'dark theme', { scope: 'workspace', workspace: '/b' }),
    memory('old', 'dark theme', { expiresAt: nowIso })]
  const query = '按平时的审美设计'
  const result = retrieve(records, query)
  expect(result.records).toEqual([])
  expect(result.trace.rankings).toEqual([])
  expect(MemoryRetrievalTrace.parse(result.trace).shadow).toMatchObject({ compared: 1, additional: 1, selected: 1, overlap: 0 })
  expect(JSON.stringify(result.trace.shadow)).not.toMatch(/light|private|theme|审美/u)
  expect(retrieve([...records, memory('dark', 'I prefer a dark theme')], query).trace.shadow).toBeUndefined()
  expect(retrieve(records, '审美 密码').trace.shadow).toBeUndefined()
  expect(retrieve(records, query, 'preview').trace.shadow).toBeUndefined()
})

it('keeps room for the next reference, safely truncating Unicode without changing the source', () => {
  const original = memory('one', 'Falcon ' + '🪶'.repeat(3500), { importance: 1 })
  const result = retrieve([original, memory('two', 'Falcon schedule')], 'Falcon')
  expect(result.trace.truncatedIds).toEqual(['one'])
  expect(result.trace.selectedIds).toEqual(['one', 'two'])
  expect(result.records[0].content).not.toMatch(/[\uD800-\uDFFF]$/u)
  expect(original.content.length).toBeGreaterThan(6000)
  expect(formatMemoryReferenceBlock(result.records, Date.parse(nowIso)).length).toBeLessThanOrEqual(2400)
})

it('exposes feedback counts only for recent injections, without enumerating the private journal', async () => {
  const store = { diagnostics: async () => MemoryDiagnostics.parse({ enabled: true, rootDir: '', activeCount: 2,
    tombstoneCount: 0, lastInjectedIds: ['first'] }) } as unknown as MemoryStore
  const aggregate = vi.fn(async (memoryId: string) => ({ memoryId, retrievalCount: 3, confirmationCount: 2, correctionCount: 0 }))
  const response = await memoryDiagnostics(store, { diagnostics: async () => ({ enabled: true, state: 'ready' }),
    aggregate } as unknown as MemoryFeedbackRuntime)
  expect(aggregate).toHaveBeenCalledExactlyOnceWith('first')
  expect(JSON.stringify(response)).toContain('recentFeedback')
})
