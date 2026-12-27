import { describe, expect, it } from 'vitest'
import type { TurnItem } from '../contracts/items.js'
import { buildFastContextEvidencePack, FastContextEvidencePackSchema, fastContextCoverage } from './fast-context-evidence.js'

const tasks = [
  { title: 'Authentication', query: 'Trace createSession and token validation.' },
  { title: 'Renderer card', query: 'Trace SubagentCallCard rendering.' }
]

function sourceItems(): Extract<TurnItem, { kind: 'tool_call' | 'tool_result' }>[] {
  return [
    {
      id: 'call_auth', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
      kind: 'tool_call', callId: 'auth', toolName: 'grep', toolKind: 'tool_call', arguments: { pattern: 'createSession' }
    },
    {
      id: 'result_auth', threadId: 'child', turnId: 'turn', role: 'tool', status: 'completed', createdAt: 'now',
      kind: 'tool_result', callId: 'auth', toolName: 'grep', toolKind: 'tool_call', isError: false,
      output: { matches: [{ relative_path: 'src/auth/session.ts', line: 42, text: 'export function createSession() {}' }], command_timed_out: true }
    },
    {
      id: 'call_card', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
      kind: 'tool_call', callId: 'card', toolName: 'read', toolKind: 'tool_call', arguments: { path: 'src/renderer/src/components/chat/SubagentCallCard.tsx' }
    },
    {
      id: 'result_card', threadId: 'child', turnId: 'turn', role: 'tool', status: 'completed', createdAt: 'now',
      kind: 'tool_result', callId: 'card', toolName: 'read', toolKind: 'tool_call', isError: false,
      output: { relative_path: 'src/renderer/src/components/chat/SubagentCallCard.tsx', start_line: 10, end_line: 18, content: 'export function SubagentCallCard() {}', truncated: true }
    }
  ]
}

describe('buildFastContextEvidencePack', () => {
  it('puts direct hits ahead of indirect shortlist lines and preserves their provenance', () => {
    const items = sourceItems().slice(0, 2).map((item) => item.kind === 'tool_result'
      ? { ...item, output: {
        fast_context: true,
        matches: [{ relative_path: 'src/auth/session.ts', line: 42, text: 'createSession' }],
        evidence_shortlist: [
          { relative_path: 'src/auth/token.ts', line: 9, text: 'validateToken()', source: 'related_file' },
          { relative_path: 'src/auth/session.ts', line: 42, text: 'createSession', source: 'grep' }
        ]
      } } : item)
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    expect(pack.tasks[0]?.evidence).toEqual([
      expect.objectContaining({ path: 'src/auth/session.ts', ranges: [[42, 42]], reason: 'Ranked grep match' }),
      expect.objectContaining({ path: 'src/auth/token.ts', ranges: [[9, 9]], reason: 'Related source line (not a grep match)' })
    ])
  })

  it('keeps a late definition above confirmed reads, references and indirect headers', () => {
    const items = sourceItems().map(item => {
      if (item.kind !== 'tool_result' || item.toolName !== 'grep') return item
      return { ...item, output: {
        fast_context: true,
        evidence_shortlist: Array.from({ length: 5 }, (_, i) => ({
          relative_path: `hint-${i}.ts`, line: 1, text: 'import { createSession }', source: 'related_file'
        })),
        matches: [
          ...Array.from({ length: 12 }, (_, i) => ({ relative_path: 'use.ts', line: i + 2, text: 'createSession()' })),
          { relative_path: 'src/core.ts', line: 85, text: 'export function createSession() {}' }
        ]
      } }
    })
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    expect(pack.tasks[0]?.evidence.map(e => e.reason)).toEqual([
      'grep match for createSession', 'local file read', 'grep match for createSession', 'grep match for createSession'
    ])
    expect(pack.tasks[0]?.evidence[0]).toMatchObject({ path: 'src/core.ts', ranges: [[85, 85]] })
  })

  it('replaces an earlier read with a fifth, more relevant file and skips its import preamble', () => {
    const items = [0, 1, 2, 3, 4].flatMap(i => sourceItems().slice(2).map(item => ({
      ...item, callId: `read_${i}`,
      ...(item.kind === 'tool_result' ? { output: {
        relative_path: `file-${i}.ts`, start_line: 1, end_line: 31,
        content: i === 4 ? 'import "dep"\n'.repeat(30) + 'export function createSession() {}' : 'unrelated()'
      } } : {})
    })))
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    expect(pack.tasks[0]?.evidence).toHaveLength(4)
    expect(pack.tasks[0]?.evidence[0]).toMatchObject({ path: 'file-4.ts', excerpt: 'export function createSession() {}' })
  })

  it('retains a related hint without counting it as coverage or accepting a claim based on it', () => {
    const items = sourceItems().slice(0, 2).map(item => item.kind === 'tool_result'
      ? { ...item, output: { fast_context: true, evidence_shortlist: [
        { relative_path: 'hint.ts', line: 1, text: 'import { createSession }', source: 'related_file' }
      ] } } : item)
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn', summary: 'Task 1: found it.' })
    expect(pack.partialReason).toBe('no_source_evidence')
    expect(pack.tasks[0]?.evidence).toHaveLength(1)
    expect(pack.tasks[0]).not.toHaveProperty('conclusion')
    expect(fastContextCoverage(items, 'turn', 1).missing).toEqual([1])
  })

  it('keeps only supported conclusions and signals missing tasks separately from missing synthesis', () => {
    const partial = buildFastContextEvidencePack({
      tasks, turnId: 'turn', items: sourceItems().slice(0, 2), summary: 'Task 1: verified\nTask 2: invented'
    })
    expect(partial.partialReason).toBe('incomplete_task_evidence')
    expect(partial.tasks.map(task => task.conclusion)).toEqual(['verified', undefined])
    const omitted = buildFastContextEvidencePack({ tasks, turnId: 'turn', items: sourceItems(), summary: 'Task 1: verified' })
    expect(omitted.partialReason).toBe('missing_synthesis')
    expect(omitted.tasks.map(task => task.conclusion)).toEqual(['verified', undefined])
  })

  it('bounds the final prefixed diagnostic without dropping valid citations', () => {
    const items = sourceItems().map(item => {
      if (item.toolName !== 'read') return item
      return item.kind === 'tool_call' ? { ...item, arguments: { path: 'other.ts', task_indexes: [99] } }
        : { ...item, isError: true, output: { error: 'x'.repeat(2_000) } }
    })
    const pack = buildFastContextEvidencePack({ tasks, turnId: 'turn', items })
    expect(pack.uncertainties[0]).toMatch(/^Unattributed source uncertainty: Read tool failed:/)
    expect(pack.uncertainties[0]).toHaveLength(360)
    expect(FastContextEvidencePackSchema.parse(pack).tasks[0]?.evidence).toHaveLength(1)
    expect(pack.callStats).toMatchObject({ requestedCalls: 2, executedCalls: 2, failedCalls: 1 })
  })

  it('pairs identical call IDs within each provider turn, not across them', () => {
    const first = sourceItems().slice(2)
    const second = first.map(item => ({ ...item, turnId: 'fallback', ...(item.kind === 'tool_result'
      ? { output: { relative_path: 'new.ts', start_line: 1, content: 'next()' } } : {}) }))
    const input = { tasks: tasks.slice(0, 1), turnId: 'fallback', items: [...first, ...second] }
    expect(buildFastContextEvidencePack(input).tasks[0]?.evidence).toHaveLength(1)
    const pack = buildFastContextEvidencePack({ ...input, includePriorTurns: true })
    expect(pack.tasks[0]?.evidence).toHaveLength(2)
    expect(pack.callStats?.executedCalls).toBe(2)
  })

  it('associates only positive task matches and retains incomplete-search uncertainty', () => {
    const pack = buildFastContextEvidencePack({ tasks, items: sourceItems(), turnId: 'turn' })
    expect(pack.tasks[0]?.evidence).toEqual([expect.objectContaining({ path: 'src/auth/session.ts', ranges: [[42, 42]] })])
    expect(pack.tasks[1]?.evidence).toEqual([expect.objectContaining({ path: 'src/renderer/src/components/chat/SubagentCallCard.tsx', ranges: [[10, 18]] })])
    expect(pack.tasks[0]?.uncertainties).toContain('Search command timed out; results may be incomplete.')
    expect(pack.tasks[1]?.uncertainties).toContain('Read result was truncated; more source data may be available.')
  })

  it('tells the parent when a search was narrowed to the defining package or hit the candidate limit', () => {
    const items = sourceItems().slice(0, 2).map((item) => item.kind === 'tool_result'
      ? { ...item, output: { matches: [{ relative_path: 'src/auth/session.ts', line: 42, text: 'createSession' }], scope: 'definition_scope', scope_hint: { searched: 'src/auth' }, candidate_files_truncated: true } }
      : item) as TurnItem[]
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    expect(pack.tasks[0]?.uncertainties).toEqual(expect.arrayContaining([
      'Search covered only src/auth, where the identifier is defined; references elsewhere were not searched.',
      'Search stopped at its candidate-file limit; ranking may have missed files.'
    ]))
  })

  it('retains later task evidence after a broad grep fills the first task', () => {
    const items = sourceItems().map((item) => {
      if (item.kind === 'tool_call') return { ...item, arguments: { ...item.arguments, task_indexes: [item.toolName === 'grep' ? 1 : 2] } }
      if (item.kind === 'tool_result' && item.toolName === 'grep') return {
        ...item, output: { matches: Array.from({ length: 30 }, (_, i) => ({ relative_path: 'src/auth/session.ts', line: i + 1 })) }
      }
      return item
    })
    const pack = buildFastContextEvidencePack({ tasks, items, turnId: 'turn' })
    expect(pack.tasks[0]?.evidence.map((e) => e.ranges)).toEqual([[[1, 1]], [[2, 2]], [[3, 3]], [[4, 4]]])
    expect(pack.tasks[1]?.evidence).toEqual([expect.objectContaining({ ranges: [[10, 18]] })])
  })

  it('lets a repaired task-specific lookup precede a broad shared lookup without leaking to the other task', () => {
    const items = [1, 2].flatMap(batch => sourceItems().slice(0, 2).map(item => {
      const callId = `lookup_${batch}`
      if (item.kind === 'tool_call') return { ...item, callId,
        arguments: { pattern: 'createSession', task_indexes: batch === 1 ? [1, 2] : '2' } }
      return { ...item, callId, output: { matches: Array.from({ length: 4 }, (_, i) => ({
        relative_path: batch === 1 ? 'shared.ts' : 'renderer.ts', line: i + 1
      })) } }
    }))
    const pack = buildFastContextEvidencePack({ tasks, items, turnId: 'turn' })
    expect(pack.tasks.map(task => task.evidence.map(hit => hit.path))).toEqual([
      Array(4).fill('shared.ts'), Array(4).fill('renderer.ts')
    ])
    expect(pack.uncertainties).toEqual([])
  })

  it('excludes failed, empty, omitted and out-of-range reads from recoverable evidence', () => {
    const reads = sourceItems().slice(2)
    const items = [
      { start_line: 2, end_line: 1, content: '' },
      { start_line: 1, end_line: 1, content: 'omitted', first_line_exceeds_limit: true },
      { start_line: 1, end_line: 1, content: '   ' },
      { start_line: 1, end_line: 1, content: 'failed' }
    ].flatMap((output, i) => reads.map(item => ({
      ...item, callId: `read_${i}`,
      ...(item.kind === 'tool_result' ? { output, status: i === 3 ? 'failed' as const : 'completed' as const } : {})
    })))
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    expect(pack.tasks[0]?.evidence).toEqual([])
  })

  it('reserves a slot for a confirmed read without displacing the first three grep hits', () => {
    const items = sourceItems().map((item) => item.kind === 'tool_result' && item.toolName === 'grep'
      ? { ...item, output: { matches: Array.from({ length: 8 }, (_, i) => ({ relative_path: 'src/search.ts', line: i + 1 })) } }
      : item)
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    expect(pack.tasks[0]?.evidence.map((e) => e.ranges)).toEqual([[[10, 18]], [[1, 1]], [[2, 2]], [[3, 3]]])
  })

  it.each(['match 2', 'updated line'])('upgrades a grep citation without duplicating it when a read confirms the same location (%s)', (content) => {
    const items = sourceItems().map((item) => {
      if (item.kind !== 'tool_result') return item
      if (item.toolName === 'grep') return {
        ...item, output: { matches: Array.from({ length: 4 }, (_, i) => ({ relative_path: 'src/search.ts', line: i + 1, text: `match ${i + 1}` })) }
      }
      return { ...item, output: { relative_path: 'src/search.ts', start_line: 2, end_line: 2, content } }
    })
    const pack = buildFastContextEvidencePack({ tasks: tasks.slice(0, 1), items, turnId: 'turn' })
    const evidence = pack.tasks[0]!.evidence
    expect(evidence.map((entry) => entry.ranges)).toEqual([[[2, 2]], [[1, 1]], [[3, 3]], [[4, 4]]])
    expect(evidence[0]).toMatchObject({ reason: 'local file read', excerpt: content })
  })

  it('deduplicates identical hits per assigned task, not across explicit owners', () => {
    const items = [1, 1, 2].flatMap((owner, i) => sourceItems().slice(0, 2).map((item) => ({
      ...item, id: `${item.id}_${i}`, callId: `lookup_${i}`,
      ...(item.kind === 'tool_call' ? { arguments: { ...item.arguments, task_indexes: [owner] } } : {})
    })))
    const pack = buildFastContextEvidencePack({ tasks, items, turnId: 'turn' })
    for (const task of pack.tasks) expect(task.evidence).toEqual([expect.objectContaining({ ranges: [[42, 42]] })])
  })

  it('does not assign unrelated evidence when no task term matches', () => {
    const pack = buildFastContextEvidencePack({
      tasks: [
        { title: 'Database migrations', query: 'Find schema migration ownership.' },
        { title: 'Metrics pipeline', query: 'Find telemetry aggregation.' }
      ],
      items: sourceItems(), turnId: 'turn'
    })
    expect(pack.tasks[0]).toMatchObject({ evidence: [], uncertainties: expect.arrayContaining(['No source-tool evidence could be confidently associated with this task.']) })
    expect(pack.tasks[1]).toMatchObject({ evidence: [], uncertainties: expect.arrayContaining(['No source-tool evidence could be confidently associated with this task.']) })
  })

  it('assigns each multi-task candidate once, using the first task for stable ties', () => {
    const pack = buildFastContextEvidencePack({
      tasks: [
        { title: 'Session owner', query: 'Find session validation.' },
        { title: 'Session callers', query: 'Find session refresh.' }
      ],
      items: sourceItems(), turnId: 'turn'
    })
    const sessionEvidence = pack.tasks.flatMap((task) => task.evidence)
      .filter((entry) => entry.path === 'src/auth/session.ts')
    expect(sessionEvidence).toHaveLength(1)
    expect(pack.tasks[0]?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'src/auth/session.ts' })
    ]))
    expect(pack.tasks[1]?.evidence).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'src/auth/session.ts' })
    ]))
  })

  it('keeps a source uncertainty at pack level when no task can own its call', () => {
    const pack = buildFastContextEvidencePack({
      tasks,
      items: [
        {
          id: 'call_glob', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
          kind: 'tool_call', callId: 'glob', toolName: 'glob', toolKind: 'tool_call', arguments: { pattern: '**/generated/**' }
        },
        {
          id: 'result_glob', threadId: 'child', turnId: 'turn', role: 'tool', status: 'completed', createdAt: 'now',
          kind: 'tool_result', callId: 'glob', toolName: 'glob', toolKind: 'tool_call', isError: false,
          output: { truncated: true }
        }
      ] as TurnItem[], turnId: 'turn'
    })
    expect(pack.uncertainties).toEqual(expect.arrayContaining([
      'Unattributed source uncertainty: Glob result was truncated; more source data may be available.'
    ]))
    expect(pack.tasks.flatMap((task) => task.uncertainties)).not.toContain(
      'Glob result was truncated; more source data may be available.'
    )
  })

  it('retains failed source-call uncertainty without treating its output as evidence', () => {
    const pack = buildFastContextEvidencePack({
      tasks,
      items: [
        {
          id: 'call_failed', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
          kind: 'tool_call', callId: 'failed', toolName: 'grep', toolKind: 'tool_call', arguments: { pattern: 'createSession' }
        },
        {
          id: 'result_failed', threadId: 'child', turnId: 'turn', role: 'tool', status: 'failed', createdAt: 'now',
          kind: 'tool_result', callId: 'failed', toolName: 'grep', toolKind: 'tool_call', isError: true,
          output: { error: 'Fast Context source call exceeded its limit', matches: [{ relative_path: 'src/auth/session.ts', line: 42 }] }
        }
      ] as TurnItem[], turnId: 'turn'
    })
    expect(pack.tasks[0]).toMatchObject({ evidence: [], uncertainties: expect.arrayContaining([
      'Search tool failed: Fast Context source call exceeded its limit'
    ]) })
    expect(pack.tasks.flatMap((task) => task.evidence)).toEqual([])
  })

  it('keeps rejected task_indexes provenance at pack level instead of lexical fallback', () => {
    const pack = buildFastContextEvidencePack({
      tasks,
      items: [
        {
          id: 'call_binding', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
          kind: 'tool_call', callId: 'binding', toolName: 'grep', toolKind: 'tool_call', arguments: { pattern: 'createSession' }
        },
        {
          id: 'result_binding', threadId: 'child', turnId: 'turn', role: 'tool', status: 'failed', createdAt: 'now',
          kind: 'tool_result', callId: 'binding', toolName: 'grep', toolKind: 'tool_call', isError: true,
          output: { code: 'fast_context_task_indexes_required', error: 'Fast Context source calls require task_indexes.' }
        }
      ] as TurnItem[], turnId: 'turn'
    })
    expect(pack.tasks[0]?.uncertainties.join(' ')).not.toContain('task_indexes')
    expect(pack.uncertainties).toContain('Source request rejected before execution: check the tool name and task_indexes.')
    expect(pack.callStats).toMatchObject({ requestedCalls: 1, rejectedCalls: 1, executedCalls: 0, failedCalls: 0 })
  })

  it('does not lexically reassign an explicitly invalid task_indexes binding', () => {
    const pack = buildFastContextEvidencePack({
      tasks,
      items: [
        {
          id: 'call_invalid', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
          kind: 'tool_call', callId: 'invalid', toolName: 'grep', toolKind: 'tool_call',
          arguments: { pattern: 'createSession', task_indexes: [3] }
        },
        {
          id: 'result_invalid', threadId: 'child', turnId: 'turn', role: 'tool', status: 'completed', createdAt: 'now',
          kind: 'tool_result', callId: 'invalid', toolName: 'grep', toolKind: 'tool_call', isError: false,
          output: { matches: [{ relative_path: 'src/auth/session.ts', line: 42, text: 'export function createSession() {}' }] }
        }
      ] as TurnItem[], turnId: 'turn'
    })
    expect(pack.tasks.flatMap((task) => task.evidence)).toEqual([])
    expect(pack.uncertainties).toContain(
      'Unattributed source uncertainty: Source call had invalid task_indexes; task attribution was withheld.'
    )
  })

  it('parses Markdown task headings in the bounded child conclusion', () => {
    const pack = buildFastContextEvidencePack({
      tasks,
      items: sourceItems(), turnId: 'turn',
      summary: '### Task 1:\nAuth conclusion\n\n**Task 2:**\nRenderer conclusion'
    })
    expect(pack.tasks[0]?.conclusion).toBe('Auth conclusion')
    expect(pack.tasks[1]?.conclusion).toBe('Renderer conclusion')
  })

  it('associates Chinese task terms with Chinese source excerpts without zero-score fallback', () => {
    const pack = buildFastContextEvidencePack({
      tasks: [
        { title: '认证会话', query: '查找会话创建逻辑。' },
        { title: '渲染卡片', query: '查找子代理卡片展示。' }
      ],
      items: [
        {
          id: 'call_chinese', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
          kind: 'tool_call', callId: 'chinese', toolName: 'grep', toolKind: 'tool_call', arguments: { pattern: '会话' }
        },
        {
          id: 'result_chinese', threadId: 'child', turnId: 'turn', role: 'tool', status: 'completed', createdAt: 'now',
          kind: 'tool_result', callId: 'chinese', toolName: 'grep', toolKind: 'tool_call', isError: false,
          output: { matches: [{ relative_path: 'src/认证/会话.ts', line: 12, text: 'export function 创建会话() {}' }] }
        }
      ] as TurnItem[], turnId: 'turn'
    })
    expect(pack.tasks[0]?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'src/认证/会话.ts' })
    ]))
    expect(pack.tasks[1]?.evidence).toEqual([])
  })

  it('uses explicit shared task_indexes before language matching', () => {
    const pack = buildFastContextEvidencePack({
      tasks: [
        { title: '认证会话', query: '查找会话创建逻辑。' },
        { title: '调用位置', query: '查找会话调用方。' }
      ],
      items: [
        {
          id: 'call_explicit', threadId: 'child', turnId: 'turn', role: 'assistant', status: 'completed', createdAt: 'now',
          kind: 'tool_call', callId: 'explicit', toolName: 'grep', toolKind: 'tool_call',
          arguments: { pattern: 'createSession', task_indexes: [1, 2] }
        },
        {
          id: 'result_explicit', threadId: 'child', turnId: 'turn', role: 'tool', status: 'completed', createdAt: 'now',
          kind: 'tool_result', callId: 'explicit', toolName: 'grep', toolKind: 'tool_call', isError: false,
          output: { matches: [{ relative_path: 'src/auth/session.ts', line: 42, text: 'export function createSession() {}' }] }
        }
      ] as TurnItem[], turnId: 'turn'
    })
    for (const task of pack.tasks) {
      expect(task.evidence).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'src/auth/session.ts', ranges: [[42, 42]] })
      ]))
    }
  })
})
