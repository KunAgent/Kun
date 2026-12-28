import { describe, expect, it, vi } from 'vitest'
import { makeToolResultItem } from '../domain/item.js'
import type { ToolCallLike, ToolHost, ToolHostContext } from '../ports/tool-host.js'
import { createFastContextToolHost } from './fast-context-tool-host.js'

const context = {
  threadId: 'child', turnId: 'turn', workspace: '/workspace', fastContext: true,
  fastContextTaskCount: 2, approvalPolicy: 'auto', abortSignal: new AbortController().signal,
  awaitApproval: async () => 'allow' as const
} as ToolHostContext

const readCall = (arguments_: Record<string, unknown>): ToolCallLike => ({
  callId: 'read_call', toolName: 'read', arguments: arguments_
})

function sourceHost(execute = vi.fn()): ToolHost {
  return {
    id: 'source-host',
    listTools: async () => [
      { name: 'glob', description: 'glob', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
      { name: 'grep', description: 'grep', inputSchema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
      { name: 'read', description: 'read', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'bash', description: 'bash', inputSchema: { type: 'object', properties: {} } }
    ],
    execute: async (call) => {
      execute(call)
      return {
        item: makeToolResultItem({
          id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
          toolName: call.toolName, output: { ok: true }
        }),
        approved: true
      }
    }
  }
}

describe('createFastContextToolHost', () => {
  it('requires task_indexes provenance for every Fast Context source schema', async () => {
    const host = createFastContextToolHost(sourceHost(), 2)
    const tools = await host.listTools(context)
    const read = tools.find((tool) => tool.name === 'read')!
    expect(read.inputSchema).toMatchObject({
      properties: { task_indexes: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer', minimum: 1, maximum: 2 } } },
      required: ['path', 'task_indexes']
    })
    expect(tools.map((tool) => tool.name)).toEqual(['glob', 'grep', 'read'])
    expect(tools.find((tool) => tool.name === 'glob')?.description).toContain('candidate-file discovery')
    expect(tools.find((tool) => tool.name === 'grep')?.description).toContain('at most 30 matches')
    expect(read.description).toContain('capped at 200 lines')
    expect(tools.map((tool) => tool.description).join('\n')).toContain('task_indexes')
  })

  it('rejects missing/invalid attribution and strips valid task_indexes before source execution', async () => {
    const executed = vi.fn()
    const host = createFastContextToolHost(sourceHost(executed), 2)
    const missing = await host.execute(readCall({ path: 'src/a.ts' }), context)
    expect(missing.item).toMatchObject({
      kind: 'tool_result', isError: true,
      output: { code: 'fast_context_task_indexes_required' }
    })
    const invalid = await host.execute(readCall({
      path: 'src/a.ts',
      task_indexes: Array.from({ length: 1_000 }, () => ({ nested: ['untrusted'] }))
    }), context)
    expect(invalid.item).toMatchObject({
      output: { code: 'fast_context_task_indexes_required', task_indexes_provided: true }
    })
    const invalidOutput = invalid.item.kind === 'tool_result' ? invalid.item.output : undefined
    expect(invalidOutput).not.toHaveProperty('task_indexes')
    expect(JSON.stringify(invalidOutput)).not.toContain('untrusted')
    await host.execute(readCall({ path: 'src/a.ts', task_indexes: [2] }), context)
    expect(executed).toHaveBeenCalledWith(expect.objectContaining({
      arguments: { path: 'src/a.ts' }
    }))
    expect(executed.mock.calls[0]?.[0].arguments).not.toHaveProperty('task_indexes')
  })

  it('rejects a non-source call without delegating it to the underlying host', async () => {
    const executed = vi.fn()
    const host = createFastContextToolHost(sourceHost(executed), 2)

    const result = await host.execute({ callId: 'bash_call', toolName: 'bash', arguments: {} }, context)

    expect(result.item).toMatchObject({
      kind: 'tool_result',
      isError: true,
      output: { code: 'fast_context_tool_not_allowed' }
    })
    expect(executed).not.toHaveBeenCalled()
  })

  it('infers missing attribution for a single task and reuses its explicit equivalent', async () => {
    const executed = vi.fn()
    const host = createFastContextToolHost(sourceHost(executed), 1)
    const singleContext = { ...context, fastContextTaskCount: 1 }
    const missing = await host.execute(readCall({ path: 'src/a.ts' }), singleContext)
    expect(missing.approved).toBe(true)
    const explicit = await host.execute(readCall({ path: 'src/a.ts', task_indexes: [1] }), singleContext)
    expect(explicit.item).toMatchObject({ output: { reused_result: true } })
    expect(executed).toHaveBeenCalledTimes(1)
    expect(executed).toHaveBeenCalledWith(expect.objectContaining({ arguments: { path: 'src/a.ts' } }))
  })

  it('accepts bounded model encodings but never drops a bad owner or guesses a group', async () => {
    const executed = vi.fn()
    const host = createFastContextToolHost(sourceHost(executed), 2)
    const args = { path: 'src/a.ts' }
    for (const value of [2, ' 2 ', '[2]', ['2', 2], '[1, 2]']) {
      const result = await host.execute(readCall({ ...args, task_indexes: value }), context)
      expect(result.approved).toBe(true)
    }
    for (const value of [null, [], [0, 1], [1, 3], [1, 'oops'], [true], [[1]], 1.5, '[1,', '1e0', Array(1000).fill(1)]) {
      const result = await host.execute(readCall({ ...args, task_indexes: value }), context)
      expect(result.item).toMatchObject({ isError: true, output: { code: 'fast_context_task_indexes_required' } })
    }
    expect(executed).toHaveBeenCalledTimes(1)
  })

  it('attaches one run scope with hint paths and task terms to every source call', async () => {
    const contexts: ToolHostContext[] = []
    const inner = sourceHost()
    const host = createFastContextToolHost({
      ...inner,
      execute: async (call, callContext, onUpdate) => {
        contexts.push(callContext)
        return inner.execute(call, callContext, onUpdate)
      }
    }, 2, {
      hintPaths: ['src/shared'],
      tasks: [{ title: 'Endpoint URL', query: 'How is the provider endpoint URL built?' }]
    })
    await host.execute(readCall({ path: 'src/a.ts', task_indexes: [1] }), context)
    await host.execute({ callId: 'grep_call', toolName: 'grep', arguments: { pattern: 'x', task_indexes: [2] } }, context)
    expect(contexts[0]?.fastContextRun).toMatchObject({ hintPaths: ['src/shared'], timedOutCommands: 0 })
    expect(contexts[0]?.fastContextRun?.queryTerms).toEqual(expect.arrayContaining(['endpoint', 'url', 'provider', 'built']))
    expect(contexts[1]?.fastContextRun).toBe(contexts[0]?.fastContextRun)
  })

  it('does not reuse a shortlist across task or output budget boundaries', async () => {
    const calls: Array<readonly string[] | undefined> = []
    const inner = sourceHost()
    const host = createFastContextToolHost({
      ...inner,
      execute: async (call, ctx) => {
        calls.push(ctx.fastContextEvidenceTerms)
        return inner.execute(call, ctx)
      }
    }, 2, { tasks: [{ title: 'Widget', query: 'parser' }, { title: 'Renderer', query: 'canvas' }] })
    const grep = (task: number, budget: number) => host.execute({
      toolName: 'grep', callId: `grep_${task}_${budget}`, arguments: { pattern: 'same', task_indexes: [task] }
    }, { ...context, sourceResultBudgetTokens: budget })
    await grep(1, 1000)
    await grep(2, 1000)
    await grep(1, 50)
    await grep(1, 50)
    expect(calls).toEqual([['widget', 'parser'], ['renderer', 'canvas'], ['widget', 'parser']])
  })

  it('reuses an identical successful source call within one run under the new call id', async () => {
    const executed = vi.fn()
    const host = createFastContextToolHost(sourceHost(executed), 2)
    const first = await host.execute(readCall({ path: 'src/a.ts', offset: 1, task_indexes: [1] }), context)
    const [concurrentA, concurrentB] = await Promise.all([
      host.execute({ callId: 'read_again', toolName: 'read', arguments: { offset: 1, path: 'src/a.ts', task_indexes: [2] } }, context),
      host.execute({ callId: 'read_third', toolName: 'read', arguments: { path: 'src/a.ts', offset: 1, task_indexes: [1, 2] } }, context)
    ])
    expect(executed).toHaveBeenCalledTimes(1)
    expect(first.item).toMatchObject({ callId: 'read_call', output: { ok: true } })
    expect(concurrentA.item).toMatchObject({ id: 'item_read_again', callId: 'read_again', output: { ok: true, reused_result: true } })
    expect(concurrentB.item).toMatchObject({ callId: 'read_third', output: { reused_result: true } })
    await host.execute(readCall({ path: 'src/a.ts', offset: 2, task_indexes: [1] }), context)
    expect(executed).toHaveBeenCalledTimes(2)
    // A fresh child run starts with an empty memo.
    const freshExecuted = vi.fn()
    await createFastContextToolHost(sourceHost(freshExecuted), 2).execute(readCall({ path: 'src/a.ts', offset: 1, task_indexes: [1] }), context)
    expect(freshExecuted).toHaveBeenCalledTimes(1)
  })

  it('reuses a read when only surplus tokens change but honors tighter budgets and scopes', async () => {
    const executed = vi.fn()
    const host = createFastContextToolHost(sourceHost(executed), 1)
    const read = (budget: number, allowedReadPaths = ['.']) => host.execute(
      { ...readCall({ path: 'src/a.ts' }), callId: `read_${budget}` },
      { ...context, sourceResultBudgetTokens: budget, allowedReadPaths }
    )
    await read(80_000)
    expect((await read(40_000)).item).toMatchObject({ output: { reused_result: true } })
    await read(500)
    await read(400)
    await read(30_000, ['src'])
    expect(executed).toHaveBeenCalledTimes(4)
  })

  it('does not memoize failed source calls', async () => {
    let attempts = 0
    const failing: ToolHost = {
      ...sourceHost(),
      execute: async (call) => {
        attempts += 1
        return {
          item: makeToolResultItem({
            id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
            toolName: call.toolName, output: { error: 'transient' }, isError: attempts === 1
          }),
          approved: true
        }
      }
    }
    const host = createFastContextToolHost(failing, 1)
    const first = await host.execute(readCall({ path: 'src/a.ts', task_indexes: [1] }), { ...context, fastContextTaskCount: 1 })
    const second = await host.execute(readCall({ path: 'src/a.ts', task_indexes: [1] }), { ...context, fastContextTaskCount: 1 })
    expect(first.item).toMatchObject({ isError: true })
    expect(second.item).toMatchObject({ isError: false })
    expect(attempts).toBe(2)
  })

  it('passes only covering prior discoveries and completed reads, and preserves self-memoization', async () => {
    const snapshots: Array<ToolHostContext['fastContextEvidenceContext']> = []
    let grepRuns = 0
    const inner: ToolHost = {
      ...sourceHost(),
      execute: async (call, ctx) => {
        if (call.toolName === 'grep') {
          grepRuns += 1
          snapshots.push(ctx.fastContextEvidenceContext)
          return {
            item: makeToolResultItem({
              id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
              toolName: 'grep', output: { matches: [{ relative_path: 'src/shared.ts', line: 4, text: 'export function run() {}' }] }
            }),
            approved: true
          }
        }
        if (call.toolName === 'glob') {
          return {
            item: makeToolResultItem({
              id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
              toolName: 'glob', output: { matches: [{ relative_path: `src/${String(call.arguments.pattern)}.ts` }] }
            }),
            approved: true
          }
        }
        return {
          item: makeToolResultItem({
            id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
            toolName: 'read', output: { relative_path: String(call.arguments.path), content: 'ok' }
          }),
          approved: true
        }
      }
    }
    const host = createFastContextToolHost(inner, 2, {
      tasks: [
        { title: 'Check router', query: 'Inspect src/router.ts and helper.ts' },
        { title: 'Check parser', query: 'Inspect parser.ts' }
      ]
    })
    await host.execute({ callId: 'g1', toolName: 'glob', arguments: { pattern: 'both', task_indexes: [1, 2] } }, context)
    await host.execute({ callId: 'g2', toolName: 'glob', arguments: { pattern: 'only1', task_indexes: [1] } }, context)
    await host.execute({ callId: 'g3', toolName: 'glob', arguments: { pattern: 'other-scope', task_indexes: [1, 2] } }, { ...context, allowedReadPaths: ['other'] })
    await host.execute({ callId: 'q1', toolName: 'grep', arguments: { pattern: 'run', task_indexes: [1, 2] } }, context)
    // Repeating the exact same grep without new discoveries reuses the memoized result without self-ingestion.
    await host.execute({ callId: 'q1_dup', toolName: 'grep', arguments: { pattern: 'run', task_indexes: [1, 2] } }, context)
    await host.execute({ callId: 'r1', toolName: 'read', arguments: { path: 'src/shared.ts', task_indexes: [2] } }, context)
    await host.execute({ callId: 'q2', toolName: 'grep', arguments: { pattern: 'run', task_indexes: [1, 2] } }, context)
    expect(grepRuns).toBe(2)
    expect(snapshots[0]?.priorDiscoveries.map((entry) => entry.paths)).toEqual([['src/both.ts']])
    expect(snapshots[0]?.explicitFiles).toEqual(['src/router.ts'])
    expect(snapshots[0]?.bareFileNames).toEqual(expect.arrayContaining(['helper.ts', 'parser.ts']))
    expect(snapshots[1]?.priorDiscoveries.map((entry) => entry.paths)).toEqual([['src/both.ts']])
    expect([...(snapshots[1]?.seenReadPaths ?? [])]).toEqual(['src/shared.ts'])
  })

  it('finalizes parallel batch greps with same-batch covering state without retaining raw reads or mutating memoized output', async () => {
    const finalizedSnapshots: Array<ToolHostContext['fastContextEvidenceContext']> = []
    let releaseBatch!: () => void
    const gate = new Promise<void>((resolve) => { releaseBatch = resolve })
    const inner: ToolHost = {
      ...sourceHost(),
      execute: async (call, ctx) => {
        if (call.arguments.pattern !== 'prior') await gate
        if (call.toolName === 'grep') {
          const pat = String(call.arguments.pattern)
          ctx.onFastContextShortlistCapture?.(async (evidence) => {
            finalizedSnapshots.push(evidence)
            return [{ relative_path: 'src/finalized.ts', line: 7, text: `export const ${pat} = 1`, source: 'related_line' }]
          })
          return {
            item: makeToolResultItem({
              id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
              toolName: 'grep',
              output: {
                fast_context: true,
                matches: [{ relative_path: `src/${pat}.ts`, line: 1, text: `export const ${pat} = 1` }],
                evidence_shortlist: [{ relative_path: `src/${pat}.ts`, line: 1, text: `export const ${pat} = 1`, source: 'grep' }]
              }
            }),
            approved: true
          }
        }
        if (call.toolName === 'glob') {
          return {
            item: makeToolResultItem({
              id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
              toolName: 'glob', output: { matches: [{ relative_path: `src/${String(call.arguments.pattern)}.ts` }] }
            }),
            approved: true
          }
        }
        return {
          item: makeToolResultItem({
            id: `item_${call.callId}`, threadId: 'child', turnId: 'turn', callId: call.callId,
            toolName: 'read',
            output: {
              relative_path: String(call.arguments.path),
              content: "import { dep } from './dep.js'\n// SECRET_RAW_BODY_TOKEN\nsee helper.ts\n"
            }
          }),
          approved: true
        }
      }
    }
    const host = createFastContextToolHost(inner, 2, {
      tasks: [
        { title: 'Task one', query: 'Trace AlphaHandler' },
        { title: 'Task two', query: 'Trace BetaHandler' }
      ]
    })
    await host.execute({ callId: 'g_prior', toolName: 'glob', arguments: { pattern: 'prior', task_indexes: [1, 2] } }, context)

    const cMain: ToolCallLike = { callId: 'g_main', toolName: 'grep', arguments: { pattern: 'alpha', path: 'src', task_indexes: [1, 2] } }
    const cDup: ToolCallLike = { callId: 'g_dup', toolName: 'grep', arguments: { pattern: 'alpha', path: 'src', task_indexes: [1, 2] } }
    const cSib: ToolCallLike = { callId: 'g_sib', toolName: 'grep', arguments: { pattern: 'beta', path: 'src', task_indexes: [1, 2] } }
    const cPart: ToolCallLike = { callId: 'g_part', toolName: 'glob', arguments: { pattern: 'only1', task_indexes: [1] } }
    const cScope: ToolCallLike = { callId: 'g_scope', toolName: 'glob', arguments: { pattern: 'other', task_indexes: [1, 2] } }
    const cRead: ToolCallLike = { callId: 'r_same', toolName: 'read', arguments: { path: 'src/already.ts', task_indexes: [1, 2] } }

    const batchPromise = Promise.all([
      host.execute(cMain, context),
      host.execute(cDup, context),
      host.execute(cSib, context),
      host.execute(cPart, context),
      host.execute(cScope, { ...context, allowedReadPaths: ['other'] }),
      host.execute(cRead, context)
    ])
    releaseBatch()
    const [rMain, rDup, rSib, rPart, rScope, rRead] = await batchPromise
    const originalMainOutput = rMain.item.kind === 'tool_result' ? rMain.item.output : null

    const finalized = await host.finalizeToolBatch!([
      { call: cMain, result: rMain },
      { call: cDup, result: rDup },
      { call: cSib, result: rSib },
      { call: cPart, result: rPart },
      { call: cScope, result: rScope },
      { call: cRead, result: rRead }
    ], context)

    // Both the original and parallel memo-reused call receive cloned finalized outputs.
    expect(finalized[0]?.item).toMatchObject({ output: { evidence_shortlist: [expect.objectContaining({ relative_path: 'src/finalized.ts' })] } })
    expect(finalized[1]?.item).toMatchObject({ output: { reused_result: true, evidence_shortlist: [expect.objectContaining({ relative_path: 'src/finalized.ts' })] } })
    expect(originalMainOutput).toMatchObject({ evidence_shortlist: [expect.objectContaining({ relative_path: 'src/alpha.ts' })] })

    const mainEvidence = finalizedSnapshots[0]!
    const discPaths = mainEvidence.priorDiscoveries.map((entry) => entry.paths[0])
    expect(discPaths).toEqual(['src/prior.ts', 'src/beta.ts'])
    const priorEntry = mainEvidence.priorDiscoveries.find((entry) => entry.paths[0] === 'src/prior.ts')!
    const siblingEntry = mainEvidence.priorDiscoveries.find((entry) => entry.paths[0] === 'src/beta.ts')!
    expect(mainEvidence.currentDiscoveryIds?.has(priorEntry.id)).toBe(false)
    expect(mainEvidence.currentDiscoveryIds?.has(siblingEntry.id)).toBe(true)
    expect(mainEvidence.seenReadPaths.has('src/already.ts')).toBe(true)
    expect(mainEvidence.priorReads).toEqual([{
      taskIndexes: [1, 2],
      path: 'src/already.ts',
      importSpecs: ['./dep.js'],
      bareFileNames: ['helper.ts']
    }])
    expect(JSON.stringify(mainEvidence.priorReads)).not.toContain('SECRET_RAW_BODY_TOKEN')
  })
})
