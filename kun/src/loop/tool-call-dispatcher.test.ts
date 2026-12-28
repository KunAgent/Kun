import { describe, expect, it, vi } from 'vitest'
import { makeToolResultItem } from '../domain/item.js'
import type { ToolCallLike, ToolHostContext, ToolHostResult } from '../ports/tool-host.js'
import type { ToolDispatchInput } from './turn-execution-types.js'
import { ToolStormBreaker } from './tool-storm-breaker.js'
import { ToolCallDispatcher } from './tool-call-dispatcher.js'
import type { ToolExecutionInput } from './tool-execution-service.js'
import {
  FastContextSourceSemaphore,
  fastContextSourceToolSemaphoreSnapshot,
  withFastContextSourceToolSlot
} from './fast-context-source-semaphore.js'

const context = {
  threadId: 'thread_1',
  turnId: 'turn_1',
  workspace: '/workspace',
  approvalPolicy: 'auto',
  sandboxMode: 'workspace-write',
  abortSignal: new AbortController().signal,
  awaitApproval: async () => 'allow' as const
} as ToolHostContext

const call = (toolName: string, callId: string): ToolCallLike => ({ callId, toolName, arguments: {} })

function resultFor(call: ToolCallLike): ToolHostResult {
  return {
    item: makeToolResultItem({
      id: `item_${call.callId}`,
      threadId: 'thread_1',
      turnId: 'turn_1',
      callId: call.callId,
      toolName: call.toolName,
      output: { ok: true }
    }),
    approved: true
  }
}

function dispatchInput(calls: ToolCallLike[]): ToolDispatchInput {
  return {
    calls,
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace: '/workspace',
    clientSurface: 'api',
    modelCapabilities: {
      id: 'model_1',
      inputModalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: true,
      messageParts: ['text']
    },
    activeSkillIds: [],
    toolProviderKinds: new Map([
      ['read', 'built-in'],
      ['grep', 'built-in'],
      ['glob', 'built-in'],
      ['delegate_task', 'delegation']
    ]),
    approvalPolicy: 'auto',
    sandboxMode: 'workspace-write',
    signal: new AbortController().signal
  }
}

describe('ToolCallDispatcher', () => {
  it('scopes each check to prior edits and successfully settled writes, not proposed or later ones', async () => {
    const scopes: Array<readonly string[] | undefined> = []
    const dispatcher = new ToolCallDispatcher({
      executeSafely: async ({ call: entry, context: current }) => {
        const result = resultFor(entry)
        if (entry.toolName === 'verify_changes') scopes.push(current.verificationPaths)
        if (entry.toolName === 'write' && result.item.kind === 'tool_result') {
          result.item.toolKind = 'file_change'
          result.item.output = { path: `${entry.callId}.ts` }
          result.item.isError = entry.callId === 'denied'
        }
        return result
      },
      persistResult: async () => undefined,
      persistSuppressed: async () => undefined
    })
    const calls = [call('write', 'first'), call('write', 'denied'), call('verify_changes', 'check1'),
      call('write', 'second'), call('verify_changes', 'check2')]
    const seed = ['previous.ts']
    await dispatcher.dispatch({ dispatch: dispatchInput(calls), context: { ...context, verificationPaths: seed } })
    expect(scopes).toEqual([['previous.ts', 'first.ts'], ['previous.ts', 'first.ts', 'second.ts']])
    expect(seed).toEqual(['previous.ts'])
  })

  it.each(['notes_read_file', 'read'])('bounds repeated failures in a large %s batch and pairs every result', async (toolName) => {
    const persisted: string[] = []
    const suppressed: string[] = []
    const executeSafely = vi.fn(async ({ call: entry }: ToolExecutionInput) => {
      const result = resultFor(entry)
      if (result.item.kind === 'tool_result') result.item.isError = true
      return result
    })
    const dispatcher = new ToolCallDispatcher({
      executeSafely,
      persistResult: async (_thread, _turn, entry) => { persisted.push(entry.callId) },
      persistSuppressed: async ({ call: entry }) => { suppressed.push(entry.callId) }
    })
    const stormBreaker = new ToolStormBreaker()
    const calls = Array.from({ length: 20 }, (_, i) => call(toolName, `call-${i}`))
    expect(await dispatcher.dispatch({ dispatch: dispatchInput(calls), context, stormBreaker })).toBe('some_suppressed')
    expect(executeSafely).toHaveBeenCalledTimes(3)
    expect(suppressed).toHaveLength(17)
    expect(executeSafely.mock.calls.every(([entry]) => !('parallelBatchId' in entry))).toBe(true)
    expect(new Set([...persisted, ...suppressed]).size).toBe(20)
    expect(await dispatcher.dispatch({ dispatch: dispatchInput([call(toolName, 'again')]), context, stormBreaker })).toBe('all_suppressed')
    expect(executeSafely).toHaveBeenCalledTimes(3)
  })

  it('records distinct parallel failures and reports suppression mixed with unrelated success', async () => {
    const dispatcher = new ToolCallDispatcher({
      executeSafely: async ({ call: entry }) => {
        const result = resultFor(entry)
        if (result.item.kind === 'tool_result') result.item.isError = entry.toolName !== 'echo'
        return result
      },
      persistResult: async () => undefined,
      persistSuppressed: async () => undefined
    })
    const stormBreaker = new ToolStormBreaker()
    for (let i = 0; i < 3; i++) {
      expect(await dispatcher.dispatch({
        dispatch: dispatchInput([call('read', `r${i}`), call('grep', `g${i}`)]), context, stormBreaker
      })).toBe('continue')
    }
    expect(await dispatcher.dispatch({
      dispatch: dispatchInput([call('read', 'r4'), call('echo', 'ok')]), context, stormBreaker
    })).toBe('some_suppressed')
    expect(stormBreaker.inspect(call('grep', 'g4')).suppress).toBe(true)
  })
  it('admits four small pages together but never crosses a write or admits a fifth page', async () => {
    const started: string[] = []
    const persisted: string[] = []
    const executeSafely = vi.fn(async (input: ToolExecutionInput) => {
      started.push(`${input.call.callId}:${persisted.length}`)
      return resultFor(input.call)
    })
    const dispatcher = new ToolCallDispatcher({ executeSafely,
      persistResult: async (_thread, _turn, entry) => { persisted.push(entry.callId) },
      persistSuppressed: async () => undefined })
    const pages = Array.from({ length: 6 }, (_, i) => ({ ...call('read', String(i)), arguments: { path: `${i}.ts`, limit: 50 } }))
    const calls: ToolCallLike[] = [...pages.slice(0, 5), call('edit', 'w'), pages[5]]
    await dispatcher.dispatch({ dispatch: dispatchInput(calls), context: { ...context, sourceResultBudgetTokens: 100 },
      stormBreaker: new ToolStormBreaker() })
    expect(started).toEqual(['0:0', '1:0', '2:0', '3:0', '4:4', 'w:5', '5:6'])
    expect(persisted).toEqual(calls.map(c => c.callId))
    expect(executeSafely.mock.calls.slice(0, 4).map(([c]) => c.context.sourceResultBudgetTokens)).toEqual([25, 25, 25, 25])
  })

  it('shares the source result budget across a parallel source batch', async () => {
    const observed: number[] = []
    const dispatcher = new ToolCallDispatcher({
      executeSafely: vi.fn(async (input: { call: ToolCallLike; context: ToolHostContext }) => {
        observed.push(input.context.sourceResultBudgetTokens ?? 0)
        return resultFor(input.call)
      }),
      persistResult: vi.fn(async () => undefined), persistSuppressed: vi.fn(async () => undefined)
    } as never)
    await dispatcher.dispatch({ dispatch: dispatchInput([call('read', 'a'), call('grep', 'b')]), context: { ...context, sourceResultBudgetTokens: 100 } })
    expect(observed).toEqual([50, 50])
  })

  it('shares one Fast Context result budget but not batch identity across sequential parallel batches', async () => {
    const executeSafely = vi.fn(async (input: ToolExecutionInput) => resultFor(input.call))
    const dispatcher = new ToolCallDispatcher({
      executeSafely,
      persistResult: async () => undefined,
      persistSuppressed: async () => undefined
    })
    await dispatcher.dispatch({
      dispatch: dispatchInput(Array.from({ length: 8 }, (_, index) => call('read', `read_${index}`))),
      context: { ...context, fastContext: true, sourceResultBudgetTokens: 80 }
    })

    const inputs = executeSafely.mock.calls.map(([input]) => input)
    expect(inputs.map((input) => input.context.sourceResultBudgetTokens)).toEqual(Array.from({ length: 8 }, () => 10))
    const batchIds = inputs.map((input) => input.parallelBatchId)
    expect(batchIds).toEqual([
      ...Array.from({ length: 4 }, () => batchIds[0]), ...Array.from({ length: 4 }, () => batchIds[4])
    ])
    expect(batchIds[0]).toEqual(expect.any(String))
    expect(batchIds[4]).toEqual(expect.any(String))
    expect(batchIds[0]).not.toBe(batchIds[4])
  })

  it('fans out a read-only batch but persists results in model order', async () => {
    const started: string[] = []
    const persisted: string[] = []
    const executed: string[] = []
    const toolExecution = {
      executeSafely: vi.fn(async (input: { call: ToolCallLike }) => {
        started.push(input.call.callId)
        return resultFor(input.call)
      }),
      persistResult: vi.fn(async (_threadId: string, _turnId: string, entry: ToolCallLike) => {
        persisted.push(entry.callId)
      }),
      persistSuppressed: vi.fn(async () => undefined)
    }
    const dispatcher = new ToolCallDispatcher(toolExecution as never)
    const calls = [call('read', 'read_1'), call('grep', 'grep_1')]

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput(calls),
      context,
      onToolExecuted: (toolName) => { executed.push(toolName) }
    })).resolves.toBe('continue')

    expect(started).toEqual(['read_1', 'grep_1'])
    expect(persisted).toEqual(['read_1', 'grep_1'])
    expect(executed).toEqual(['read', 'grep'])
  })

  it('marks only the admitted calls in each parallel batch, even within one model round', async () => {
    const executeSafely = vi.fn(async (input: ToolExecutionInput) => resultFor(input.call))
    const dispatcher = new ToolCallDispatcher({
      executeSafely,
      persistResult: async () => undefined,
      persistSuppressed: async () => undefined
    })
    const calls = Array.from({ length: 5 }, (_, index) => call('read', `read_${index}`))
    await expect(dispatcher.dispatch({
      dispatch: dispatchInput(calls), context, maxParallelCalls: () => 2
    })).resolves.toBe('continue')

    const inputs = executeSafely.mock.calls.map(([input]) => input)
    const firstId = inputs[0]?.parallelBatchId
    const secondId = inputs[2]?.parallelBatchId
    expect(inputs.map((input) => input.call)).toEqual(calls)
    expect(firstId).toEqual(expect.any(String))
    expect(secondId).toEqual(expect.any(String))
    expect(firstId).not.toBe(secondId)
    expect(inputs.map((input) => input.parallelBatchId)).toEqual([firstId, firstId, secondId, secondId, undefined])
    expect(inputs[4]).not.toHaveProperty('parallelBatchId')
  })

  it('rejects a batch mixing new_context before any side effect', async () => {
    const executeSafely = vi.fn(async (input: { call: ToolCallLike }) => resultFor(input.call))
    const persisted: Array<{ call: ToolCallLike; isError: boolean }> = []
    const dispatcher = new ToolCallDispatcher({
      executeSafely,
      persistResult: vi.fn(async (_t: string, _u: string, entry: ToolCallLike, result: ToolHostResult) => {
        persisted.push({ call: entry, isError: result.item.kind === 'tool_result' ? result.item.isError : false })
      }),
      persistSuppressed: vi.fn(async () => undefined)
    } as never)

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput([call('read', 'read_1'), call('new_context', 'nc_1')]),
      context
    })).resolves.toBe('continue')

    expect(executeSafely).not.toHaveBeenCalled()
    expect(persisted).toHaveLength(2)
    expect(persisted.every((entry) => entry.isError)).toBe(true)

    // A lone new_context call is admissible and reaches execution.
    executeSafely.mockClear()
    await dispatcher.dispatch({
      dispatch: dispatchInput([call('new_context', 'nc_2')]),
      context
    })
    expect(executeSafely).toHaveBeenCalledTimes(1)
  })

  it('rejects a batch mixing compact_context before any side effect', async () => {
    const executeSafely = vi.fn(async (input: { call: ToolCallLike }) => resultFor(input.call))
    const dispatcher = new ToolCallDispatcher({
      executeSafely,
      persistResult: vi.fn(async () => undefined),
      persistSuppressed: vi.fn(async () => undefined)
    } as never)

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput([call('read', 'read_1'), call('compact_context', 'cc_1')]),
      context
    })).resolves.toBe('continue')
    expect(executeSafely).not.toHaveBeenCalled()

    await dispatcher.dispatch({
      dispatch: dispatchInput([call('compact_context', 'cc_2')]),
      context
    })
    expect(executeSafely).toHaveBeenCalledTimes(1)
  })

  it('reports execution only after the result is durably persisted', async () => {
    const onToolExecuted = vi.fn()
    const dispatcher = new ToolCallDispatcher({
      executeSafely: vi.fn(async (input: { call: ToolCallLike }) => resultFor(input.call)),
      persistResult: vi.fn(async () => { throw new Error('item log unavailable') }),
      persistSuppressed: vi.fn(async () => undefined)
    } as never)

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput([call('write', 'write_1')]), context, onToolExecuted
    })).rejects.toThrow('item log unavailable')
    expect(onToolExecuted).not.toHaveBeenCalled()
  })

  it('continues a parallel batch when one result is a tool-level cancellation', async () => {
    const persisted: Array<{ callId: string; isError?: boolean }> = []
    const dispatcher = new ToolCallDispatcher({
      executeSafely: vi.fn(async (input: { call: ToolCallLike }) => {
        if (input.call.callId === 'read_1') {
          return {
            item: makeToolResultItem({
              id: 'item_read_1',
              threadId: 'thread_1',
              turnId: 'turn_1',
              callId: 'read_1',
              toolName: input.call.toolName,
              output: { code: 'tool_cancelled_by_user' },
              isError: true
            }),
            approved: false
          }
        }
        return resultFor(input.call)
      }),
      persistResult: vi.fn(async (_threadId: string, _turnId: string, entry: ToolCallLike, result: ToolHostResult) => {
        persisted.push({
          callId: entry.callId,
          isError: result.item.kind === 'tool_result' ? result.item.isError : undefined
        })
      }),
      persistSuppressed: vi.fn(async () => undefined)
    } as never)

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput([call('read', 'read_1'), call('grep', 'grep_1')]),
      context
    })).resolves.toBe('continue')
    expect(persisted).toEqual([
      { callId: 'read_1', isError: true },
      { callId: 'grep_1', isError: false }
    ])
  })

  it('reports all-suppressed only when no call executes', async () => {
    const persistSuppressed = vi.fn(async () => undefined)
    const dispatcher = new ToolCallDispatcher({
      executeSafely: vi.fn(),
      persistResult: vi.fn(),
      persistSuppressed
    } as never)
    const calls = [call('read', 'read_1'), call('grep', 'grep_1')]

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput(calls),
      context,
      stormBreaker: { inspect: () => ({ suppress: true, reason: 'duplicate' }) } as never
    })).resolves.toBe('all_suppressed')

    expect(persistSuppressed).toHaveBeenCalledTimes(2)
  })

  it('shares four source slots across concurrent Fast Context dispatchers', async () => {
    let active = 0
    let maximum = 0
    let resolveFirstFour: () => void = () => undefined
    const firstFour = new Promise<void>((resolve) => { resolveFirstFour = resolve })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => { release = resolve })
    const toolExecution = {
      executeSafely: async (input: { call: ToolCallLike }) => {
        active += 1
        maximum = Math.max(maximum, active)
        if (active === 4) resolveFirstFour()
        try {
          await held
          return resultFor(input.call)
        } finally {
          active -= 1
        }
      },
      persistResult: async () => undefined,
      persistSuppressed: async () => undefined
    }
    const dispatcher = new ToolCallDispatcher(toolExecution as never)
    const fastContext = { ...context, fastContext: true, fastContextScopeId: 'parent_a' }
    const first = dispatcher.dispatch({
      dispatch: dispatchInput(Array.from({ length: 8 }, (_, index) => call('read', `first_${index}`))), context: fastContext
    })
    const second = dispatcher.dispatch({
      dispatch: dispatchInput(Array.from({ length: 8 }, (_, index) => call('grep', `second_${index}`))), context: fastContext
    })

    await firstFour
    expect(maximum).toBe(4)
    expect(fastContextSourceToolSemaphoreSnapshot('parent_a')).toMatchObject({ active: 4, capacity: 4 })
    release()
    await expect(Promise.all([first, second])).resolves.toEqual(['continue', 'continue'])
    expect(fastContextSourceToolSemaphoreSnapshot('parent_a')).toMatchObject({
      active: 0, waiting: 0, exists: false
    })
  })

  it('gives different parent sessions independent four-slot source budgets', async () => {
    let active = 0
    let maximum = 0
    let resolveEight: () => void = () => undefined
    const eightStarted = new Promise<void>((resolve) => { resolveEight = resolve })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => { release = resolve })
    const toolExecution = {
      executeSafely: async (input: { call: ToolCallLike }) => {
        active += 1
        maximum = Math.max(maximum, active)
        if (active === 8) resolveEight()
        try {
          await held
          return resultFor(input.call)
        } finally {
          active -= 1
        }
      },
      persistResult: async () => undefined,
      persistSuppressed: async () => undefined
    }
    const dispatcher = new ToolCallDispatcher(toolExecution as never)
    const callsA = Array.from({ length: 4 }, (_, index) => call('read', `a_${index}`))
    const callsB = Array.from({ length: 4 }, (_, index) => call('grep', `b_${index}`))
    const first = dispatcher.dispatch({
      dispatch: dispatchInput(callsA),
      context: { ...context, threadId: 'child_a', fastContext: true, fastContextScopeId: 'parent_a' }
    })
    const second = dispatcher.dispatch({
      dispatch: dispatchInput(callsB),
      context: { ...context, threadId: 'child_b', fastContext: true, fastContextScopeId: 'parent_b' }
    })

    await eightStarted
    expect(maximum).toBe(8)
    expect(fastContextSourceToolSemaphoreSnapshot('parent_a')).toMatchObject({ active: 4, waiting: 0 })
    expect(fastContextSourceToolSemaphoreSnapshot('parent_b')).toMatchObject({ active: 4, waiting: 0 })
    release()
    await expect(Promise.all([first, second])).resolves.toEqual(['continue', 'continue'])
    expect(fastContextSourceToolSemaphoreSnapshot('parent_a')).toMatchObject({
      active: 0, waiting: 0, exists: false
    })
    expect(fastContextSourceToolSemaphoreSnapshot('parent_b')).toMatchObject({
      active: 0, waiting: 0, exists: false
    })
  })

  it('removes a newly created source scope when its signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(withFastContextSourceToolSlot({
      context: {
        ...context,
        threadId: 'aborted_child',
        fastContext: true,
        fastContextScopeId: 'aborted_parent',
        abortSignal: controller.signal
      },
      toolName: 'read',
      work: async () => resultFor(call('read', 'never'))
    })).rejects.toThrow('aborted while queued')
    expect(fastContextSourceToolSemaphoreSnapshot('aborted_parent')).toMatchObject({
      active: 0,
      waiting: 0,
      exists: false
    })
  })

  it('releases Fast Context source permits after errors and queued cancellation', async () => {
    const semaphore = new FastContextSourceSemaphore(1)
    await expect(semaphore.run(new AbortController().signal, async () => {
      throw new Error('source failure')
    })).rejects.toThrow('source failure')
    expect(semaphore.snapshot()).toEqual({ active: 0, waiting: 0, capacity: 1 })

    const holder = new AbortController()
    const release = await semaphore.acquire(holder.signal)
    const queued = new AbortController()
    const waiting = semaphore.acquire(queued.signal)
    queued.abort()
    await expect(waiting).rejects.toThrow('aborted while queued')
    release()
    await expect(semaphore.run(new AbortController().signal, async () => 'released')).resolves.toBe('released')
    expect(semaphore.snapshot()).toEqual({ active: 0, waiting: 0, capacity: 1 })
  })

  it('invokes finalizeToolBatch before persisting parallel Fast Context results, and skips ordinary or aborted batches', async () => {
    const order: string[] = []
    const persistedOutputs: unknown[] = []
    const observedOutputs: unknown[] = []
    const finalizeToolBatch = vi.fn(async (
      entries: ReadonlyArray<{ readonly call: ToolCallLike; readonly result: ToolHostResult }>,
      _context: ToolHostContext
    ): Promise<ReadonlyArray<ToolHostResult | undefined>> => {
      order.push(`finalize:${entries.map((entry) => entry.call.callId).join(',')}`)
      const first = entries[0]!.result
      if (first.item.kind !== 'tool_result') throw new Error('Expected a tool result before finalization')
      return [{ ...first, item: { ...first.item, output: { ok: true, finalized: true } } }, undefined]
    })
    const dispatcher = new ToolCallDispatcher({
      executeSafely: vi.fn(async (input: { call: ToolCallLike }) => {
        order.push(`exec:${input.call.callId}`)
        return resultFor(input.call)
      }),
      finalizeToolBatch,
      persistResult: vi.fn(async (_t: string, _u: string, entry: ToolCallLike, result: ToolHostResult) => {
        order.push(`persist:${entry.callId}`)
        persistedOutputs.push(result.item.kind === 'tool_result' ? result.item.output : null)
      }),
      persistSuppressed: vi.fn(async () => undefined)
    })

    await expect(dispatcher.dispatch({
      dispatch: dispatchInput([call('grep', 'g1'), call('grep', 'g2')]),
      context: { ...context, fastContext: true },
      onToolExecuted: (_tool, result) => {
        observedOutputs.push(result.item.kind === 'tool_result' ? result.item.output : null)
      }
    })).resolves.toBe('continue')
    expect(finalizeToolBatch).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['exec:g1', 'exec:g2', 'finalize:g1,g2', 'persist:g1', 'persist:g2'])
    expect(persistedOutputs).toEqual([{ ok: true, finalized: true }, { ok: true }])
    expect(observedOutputs).toEqual([{ ok: true, finalized: true }, { ok: true }])

    // Ordinary (non-Fast-Context) batches bypass finalization.
    finalizeToolBatch.mockClear()
    await dispatcher.dispatch({
      dispatch: dispatchInput([call('grep', 'g3'), call('grep', 'g4')]),
      context
    })
    expect(finalizeToolBatch).not.toHaveBeenCalled()

    // Aborted batches bypass finalization and clear deferred presentation state.
    const abortController = new AbortController()
    const clearDeferredPresentation = vi.fn()
    const abortedDispatcher = new ToolCallDispatcher({
      executeSafely: vi.fn(async (input: { call: ToolCallLike }) => {
        abortController.abort(new Error('stopped'))
        return resultFor(input.call)
      }),
      finalizeToolBatch,
      clearDeferredPresentation,
      persistResult: vi.fn(async () => undefined),
      persistSuppressed: vi.fn(async () => undefined)
    })
    await expect(abortedDispatcher.dispatch({
      dispatch: dispatchInput([call('grep', 'g5'), call('grep', 'g6')]),
      context: { ...context, fastContext: true, abortSignal: abortController.signal }
    })).rejects.toThrow('stopped')
    expect(finalizeToolBatch).not.toHaveBeenCalled()
    expect(clearDeferredPresentation).toHaveBeenCalledTimes(2)
  })
})
