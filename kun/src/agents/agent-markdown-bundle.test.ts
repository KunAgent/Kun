import { describe, expect, it, vi } from 'vitest'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import type { MemoryRecord } from '../contracts/memory.js'
import type { RoomRuntime } from '../rooms/room-runtime.js'
import { decideAgentMemoryCandidatesBatch } from './agent-memory-candidates.js'
import type { AgentMemoryService } from './agent-memory-service.js'
import {
  exportAgentMarkdownBundle,
  formatMemoryMarkdown,
  formatSoulMarkdown,
  importAgentMarkdownBundle,
  parseMemoryMarkdown,
  parseSoulMarkdown
} from './agent-markdown-bundle.js'

const sampleAgent = (overrides: Partial<AgentIdentity> = {}): AgentIdentity => ({
  schemaVersion: 1,
  id: 'agent-default-kun',
  name: '小 Kun',
  title: '日常 AI 助手',
  instructions: '简洁回复。\n优先验证再下结论。',
  defaultRole: 'developer',
  presetId: 'general',
  memory: { readEnabled: true, captureEnabled: true },
  revision: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  ...overrides
})

const sampleMemory = (id: string, type: MemoryRecord['type'], content: string): MemoryRecord => ({
  schemaVersion: 2,
  id,
  scope: 'user',
  type,
  authority: 'reference',
  content,
  confidence: 0.9,
  importance: 0.7,
  revision: 1,
  history: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  observedAt: '2026-12-01T00:00:00.000Z',
  tags: [],
  sources: [{ id: 'src-1', kind: 'user', trust: 'explicit-user' }],
  provenance: { kind: 'user', origin: 'test' },
  agentContext: {
    schemaVersion: 1,
    agentId: 'agent-default-kun',
    sourceConversationId: 'room-1',
    shared: false,
    sharedConversationIds: [],
    sharedProjectRoots: [],
    locked: false
  }
})

describe('agent markdown bundle (SOUL.md / MEMORY.md)', () => {
  it('round-trips frontmatter SOUL.md and accepts plain Orca-style SOUL.md', () => {
    const md = formatSoulMarkdown(sampleAgent(), '2026-12-07T00:00:00.000Z')
    expect(parseSoulMarkdown(md)).toEqual({
      name: '小 Kun',
      title: '日常 AI 助手',
      instructions: '简洁回复。\n优先验证再下结论。'
    })
    expect(parseSoulMarkdown('You are a focused PR reviewer.\nAlways check edge cases.')).toEqual({
      instructions: 'You are a focused PR reviewer.\nAlways check edge cases.'
    })
    expect(parseSoulMarkdown('---\nname: "小 Kun"\ntitle: "新标题"\n---\n')).toEqual({
      name: '小 Kun',
      title: '新标题'
    })
    expect(parseSoulMarkdown('---\nname: "小 Kun"\n---\n\n# 小 Kun\n\n> 旧标题\n\n只保留这一段指令。')).toEqual({
      name: '小 Kun',
      instructions: '只保留这一段指令。'
    })
  })

  it('round-trips multiline MEMORY.md and filters secrets/duplicates', () => {
    const md = formatMemoryMarkdown(sampleAgent(), [
      sampleMemory('mem-1', 'preference', 'Use concise Chinese replies'),
      sampleMemory('mem-2', 'decision', 'Line one\nLine two')
    ], '2026-12-07T00:00:00.000Z')
    const parsed = parseMemoryMarkdown(md)
    expect(parsed.entries).toEqual([
      { type: 'preference', content: 'Use concise Chinese replies' },
      { type: 'decision', content: 'Line one\nLine two' }
    ])

    const dirty = parseMemoryMarkdown([
      '- Plain bullet memory item',
      '-   plain bullet memory item  ',
      '- [fact] api_key=sk-1234567890abcdefghijklmnop',
      '- [preference] Prefer vitest for unit tests'
    ].join('\n'))
    expect(dirty.entries).toEqual([
      { type: 'fact', content: 'Plain bullet memory item' },
      { type: 'preference', content: 'Prefer vitest for unit tests' }
    ])
    expect(dirty.skippedDuplicates).toBe(1)
    expect(dirty.skippedFiltered).toBe(1)
  })

  it('does not flatten project-bound Code evidence or inactive records into portable Markdown', async () => {
    const local = sampleMemory('mem-local', 'fact', 'Scoped source')
    local.agentContext!.codeProject = '/private/project'
    const expired = { ...sampleMemory('mem-old', 'fact', 'Expired source'), expiresAt: '2000-01-01T00:00:00Z' }
    const agent = sampleAgent()
    const rooms = {
      agents: { get: async () => agent },
      agentMemory: { available: async () => true, list: async () => ({ memories: [local, expired].map(memory => ({ memory })) }) }
    } as unknown as RoomRuntime
    const bundle = await exportAgentMarkdownBundle(rooms, agent.id)
    expect(bundle.memoryCount).toBe(0)
    expect(bundle.memoryMarkdown).not.toMatch(/Scoped source|Expired source/)
  })

  it('exports active memories and imports new MEMORY.md entries as pending candidates', async () => {
    const requests = new Map<string, { fingerprint: string; result: unknown }>()
    const puts: Array<{ kind: string; id: string; value: unknown }> = []
    let current = sampleAgent()
    const rooms = {
      agents: {
        get: vi.fn(async () => current),
        active: vi.fn(async () => current),
        update: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
          current = { ...current, ...patch, revision: current.revision + 1 }
          return { agent: current }
        }),
        store: {
          get: vi.fn(async () => ({ id: 'room-kun', revision: 1, value: { id: 'room-kun', conversationKind: 'user_agent', members: [{ id: current.id, participantAgentId: current.id }] } })),
          list: vi.fn(async () => [{ id: 'room-kun', revision: 1, value: { id: 'room-kun', conversationKind: 'user_agent', members: [{ id: current.id, participantAgentId: current.id }] } }])
        }
      },
      agentMemory: {
        available: vi.fn(async () => true),
        list: vi.fn(async () => ({
          available: true,
          memories: [{ memory: sampleMemory('mem-1', 'fact', 'Existing confirmed fact'), fingerprint: 'a'.repeat(64) }]
        }))
      },
      service: {
        get: vi.fn(async () => ({ id: 'room-kun', conversationKind: 'user_agent', members: [{ id: current.id, participantAgentId: current.id }] }))
      },
      deps: {
        store: {
          getRequest: vi.fn(async (key: string) => requests.get(key)),
          get: vi.fn(async (kind: string, id: string) =>
            kind === 'room' ? { id, revision: 1, value: { id, conversationKind: 'user_agent', members: [{ id: current.id, participantAgentId: current.id }] } } : null),
          list: vi.fn(async () => []),
          commit: vi.fn(async (tx: { requestId: string; fingerprint: string; puts: typeof puts; result: unknown }) => {
            puts.push(...tx.puts)
            requests.set(tx.requestId, { fingerprint: tx.fingerprint, result: tx.result })
            return { result: tx.result }
          })
        }
      }
    } as unknown as RoomRuntime

    const exported = await exportAgentMarkdownBundle(rooms, current.id)
    expect(exported.memoryCount).toBe(1)
    expect(exported.soulMarkdown).toContain('小 Kun')
    expect(exported.memoryMarkdown).toContain('Existing confirmed fact')

    const imported = await importAgentMarkdownBundle(rooms, current.id, {
      clientRequestId: 'req-1',
      expectedRevision: 3,
      soulMarkdown: '---\nname: "小 Kun"\ntitle: "研发助手"\n---\n\n## Instructions\n\n保持简洁。',
      memoryMarkdown: '- [fact] Existing confirmed fact\n- [preference] Prefer small focused diffs\n'
    })
    expect(imported.profileUpdated).toBe(true)
    expect(imported.memory.candidatesCreated).toBe(1)
    expect(imported.memory.skippedDuplicates).toBe(1)
    expect(puts).toHaveLength(1)
    expect(puts[0]).toMatchObject({
      kind: 'agent_memory_job',
      value: {
        phase: 'candidate',
        status: 'pending',
        action: 'create',
        reason: 'markdown_import',
        candidate: { type: 'preference', content: 'Prefer small focused diffs' }
      }
    })

    const replayed = await importAgentMarkdownBundle(rooms, current.id, {
      clientRequestId: 'req-1',
      expectedRevision: 3,
      soulMarkdown: '---\nname: "小 Kun"\ntitle: "研发助手"\n---\n\n## Instructions\n\n保持简洁。',
      memoryMarkdown: '- [fact] Existing confirmed fact\n- [preference] Prefer small focused diffs\n'
    })
    expect(replayed).toEqual(imported)
    expect(puts).toHaveLength(1)
  })

  it('marks truncated: true when active memories exceed 500 inside a single page and handles batch candidate decisions', async () => {
    const lastPage = Array.from({ length: 120 }, (_, i) => ({
      memory: sampleMemory(`mem-${i}`, 'fact', `Fact #${i}`),
      fingerprint: 'a'.repeat(64)
    }))
    const fullPages = Array.from({ length: 5 }, (_, p) => ({
      available: true,
      memories: p === 4 ? lastPage : Array.from({ length: 100 }, (_, i) => ({
        memory: sampleMemory(`mem-${p}-${i}`, 'fact', `Fact ${p}-${i}`),
        fingerprint: 'b'.repeat(64)
      })),
      nextCursor: p < 4 ? `cursor-${p}` : undefined
    }))
    let pageIdx = 0
    const rooms = {
      agents: { get: vi.fn(async () => sampleAgent()) },
      agentMemory: {
        available: vi.fn(async () => true),
        list: vi.fn(async () => fullPages[pageIdx++]!)
      }
    } as unknown as RoomRuntime
    const exported = await exportAgentMarkdownBundle(rooms, 'agent-default-kun')
    expect(exported.memoryCount).toBe(500)
    expect(exported.truncated).toBe(true)

    const storeDocs = new Map<string, { id: string; roomId: string; revision: number; value: unknown }>([
      ['cand-1', {
        id: 'cand-1', roomId: 'room-kun', revision: 1,
        value: {
          id: 'cand-1', phase: 'candidate', participantAgentId: 'agent-default-kun', roomId: 'room-kun',
          rootRequestId: 'run-1', status: 'pending', action: 'create', captureScope: { conversationId: 'room-kun' },
          runId: 'run-1', sourceMessageIds: [],
          candidate: {
            content: 'Batch fact 1', type: 'fact', confidence: 0.9, importance: 0.6,
            observedAt: '2026-12-01T00:00:00.000Z', tags: [], sources: [{ id: 's1', kind: 'imported', trust: 'imported' }]
          }
        }
      }],
      ['cand-stale', {
        id: 'cand-stale', roomId: 'room-kun', revision: 2,
        value: {
          id: 'cand-stale', phase: 'candidate', participantAgentId: 'agent-default-kun', roomId: 'room-kun',
          rootRequestId: 'run-1', status: 'pending', action: 'create', captureScope: { conversationId: 'room-kun' },
          runId: 'run-1', sourceMessageIds: [],
          candidate: {
            content: 'Batch fact 2', type: 'fact', confidence: 0.9, importance: 0.6,
            observedAt: '2026-12-01T00:00:00.000Z', tags: [], sources: [{ id: 's2', kind: 'imported', trust: 'imported' }]
          }
        }
      }]
    ])
    const fakeMemService = {
      available: vi.fn(async () => true),
      scrubForgotten: vi.fn(async () => undefined),
      store: () => ({ getById: vi.fn(async () => undefined), createWithId: vi.fn(async () => undefined) }),
      agents: {
        store: {
          getRequest: vi.fn(async () => null),
          get: vi.fn(async (_kind: string, id: string) => storeDocs.get(id) ?? null),
          commit: vi.fn(async () => ({}))
        }
      }
    } as unknown as AgentMemoryService

    const batch = await decideAgentMemoryCandidatesBatch(fakeMemService, 'agent-default-kun', {
      clientRequestId: 'batch-1',
      decision: 'allow',
      items: [
        { candidateId: 'cand-1', expectedRevision: 1 },
        { candidateId: 'cand-stale', expectedRevision: 0 }
      ]
    })
    expect(batch).toEqual({ decidedCount: 1, skippedConflicts: 1 })
  })
})
