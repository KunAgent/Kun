import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { UltraInvestigation } from '../src/loop/ultra-investigation.js'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { buildDelegationToolProviders } from '../src/adapters/tool/delegation-tool-provider.js'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { createImmutablePrefix } from '../src/cache/immutable-prefix.js'
import { KunCapabilitiesConfig } from '../src/contracts/capabilities.js'
import { createChildAgentExecutor } from '../src/delegation/child-agent-executor.js'
import { DelegationRuntime, FileDelegationStore } from '../src/delegation/delegation-runtime.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { aggregateUltraResults } from '../src/loop/ultra-result-aggregator.js'
import type { ModelClient } from '../src/ports/model-client.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'
import { ScriptedCapturingModel } from './loop-transcript-harness.js'
import { deferred, waitFor } from './support/delegation-runtime-fixtures.js'

/** Independent model streams held open at the actual runtime boundary, not timed sleeps. */
async function investigate(maxParallel: number, cancel: boolean, stopEarly = false) {
  const dir = await mkdtemp(join(tmpdir(), 'kun-ultra-'))
  const gates = [deferred<void>(), deferred<void>()]
  let started = 0, running = 0, peak = 0, canceled = 0, writes = 0
  const childModel: ModelClient = {
    provider: 'test', model: 'test',
    async *stream(request) {
      if (!request.history.some(item => item.kind === 'tool_result')) {
        yield { kind: 'tool_call_complete', toolName: 'ls', callId: 'child-ls', arguments: {} }
        yield { kind: 'completed', stopReason: 'tool_calls' }
        return
      }
      const index = started++
      peak = Math.max(peak, ++running)
      const gate = gates[index]
      try {
        if (gate) {
          const stop = () => gate.resolve()
          request.abortSignal.addEventListener('abort', stop, { once: true })
          if (request.abortSignal.aborted) stop()
          await gate.promise
          request.abortSignal.removeEventListener('abort', stop)
          if (request.abortSignal.aborted) { canceled++; return }
        }
        yield { kind: 'assistant_text_delta', text: `Report-${index}: see source.ts:7` }
        yield { kind: 'completed', stopReason: 'stop' }
      } finally { running-- }
    }
  }
  const runtime = new DelegationRuntime({
    config: KunCapabilitiesConfig.parse({ subagents: { enabled: true, useExistingAgents: true, maxParallel,
      profiles: { explore: { toolPolicy: 'inherit' }, 'code-reviewer': { toolPolicy: 'readOnly' } } } }).subagents,
    store: new FileDelegationStore(join(dir, 'children')),
    executor: createChildAgentExecutor({ model: childModel, defaultModel: 'test',
      toolHost: new LocalToolHost({ tools: [LocalToolHost.defineTool({ name: 'ls', description: 'Test',
        policy: 'auto', inputSchema: { type: 'object' }, execute: async () => ({ output: 'source.ts' }) })] }),
      prefix: createImmutablePrefix({ systemPrompt: 'Test' }) })
  })
  const base = { description: 'Test', policy: 'auto' as const, inputSchema: { type: 'object' } }
  const toolHost = new LocalToolHost({ registry: new CapabilityRegistry([
    ...buildDelegationToolProviders(runtime),
    { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: [
      LocalToolHost.defineTool({ ...base, name: 'ls', execute: async () => ({ output: 'parent-only evidence' }) }),
      LocalToolHost.defineTool({ ...base, name: 'edit', toolKind: 'file_change', execute: async () => {
        writes++; return { output: {} }
      } })
    ] }
  ]) })
  const parentGate = deferred<void>()
  const parent = new ScriptedCapturingModel([
    async function *() {
      await parentGate.promise
      if (stopEarly) {
        yield { kind: 'assistant_text_delta', text: 'Wait for both reports' }
        yield { kind: 'completed', stopReason: 'stop' }
        return
      }
      yield { kind: 'tool_call_complete', callId: 'read-parent', toolName: 'ls', arguments: {} }
      yield { kind: 'completed', stopReason: 'tool_calls' }
    },
    ...(stopEarly ? [] : [[{ kind: 'assistant_text_delta', text: 'Premature draft' },
      { kind: 'tool_call_complete', callId: 'early-write', toolName: 'edit', arguments: {} },
      { kind: 'completed', stopReason: 'tool_calls' }] as const]),
    [{ kind: 'assistant_text_delta', text: 'Verified result' }, { kind: 'completed', stopReason: 'stop' }]
  ])
  const h = makeHarness(parent, { toolHost,
    compactor: new ContextCompactor({ softThreshold: 32000, hardThreshold: 64000 }),
    modelCapabilities: () => ({ id: 'test', inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'], supportsToolCalling: true }) })
  await bootstrapThread(h, { workspace: dir, request: { prompt: '只读对比两个仓库的源码', mode: 'agent',
    sandboxMode: 'danger-full-access', model: 'test', harnessId: 'kun', reasoningEffort: 'kun-ultra' } })
  const run = h.loop.runTurn(h.threadId, h.turnId)
  const items = () => h.sessionStore.loadItems(h.threadId)
  try {
    await waitFor(() => parent.requests.length === 1 && running === maxParallel)
    expect(parent.requests[0]?.tools.map(t => t.name)).toEqual(['ls'])
    expect((await items()).find(i => i.kind === 'user_message')?.ultra).toMatchObject({ phase: 'investigate', planned: 2 })
    if (cancel) {
      h.turns.abortTurnExecution(h.turnId)
      parentGate.resolve()
      expect(await run).toBe('aborted')
      expect(canceled).toBe(maxParallel)
      expect(started).toBe(maxParallel)
      expect(running).toBe(0)
      return
    }
    if (stopEarly) {
      const join = vi.spyOn(UltraInvestigation.prototype, 'join')
      try {
        parentGate.resolve()
        await waitFor(() => join.mock.calls.length > 0)
        gates[0]!.resolve()
        await waitFor(() => running === 1)
        expect(parent.requests).toHaveLength(1)
      } finally { join.mockRestore() }
    } else {
      parentGate.resolve()
      await waitFor(async () => (await items()).some(i => i.kind === 'tool_result' && i.callId === 'read-parent'))
      expect(running).toBe(2)
      gates[0]!.resolve()
      await waitFor(() => parent.requests.length === 2)
      const partial = JSON.stringify(parent.requests[1]!.history)
      expect(partial).toContain('Report-0')
      expect(partial).not.toContain('Report-1')
      expect(partial).toContain('parent-only evidence')
      expect(running).toBe(1)
    }
    gates[1]!.resolve()
    expect(await run).toBe('completed')
    expect(peak).toBe(2)
    expect(writes).toBe(0)
    expect(parent.requests).toHaveLength(stopEarly ? 2 : 3)
    const final = JSON.stringify(parent.requests.at(-1)!.history)
    expect(final).toContain('Report-0')
    expect(final).toContain('Report-1')
    expect(final).toContain('Report-2')
    const history = await items()
    expect(history.filter(i => i.kind === 'assistant_text').map(i => i.text)).toEqual(['Verified result'])
    expect(history.find(i => i.kind === 'user_message')?.ultra).toMatchObject({ phase: 'synthesize', planned: 2 })
    const reports = aggregateUltraResults(history, h.turnId)
    expect(reports.map(r => r.role).sort()).toEqual(['counterpart', 'review', 'source'])
  } finally {
    parentGate.resolve()
    for (const gate of gates) gate.resolve()
    h.turns.abortTurnExecution(h.turnId)
    await run
    await rm(dir, { recursive: true, force: true })
  }
}

it('overlaps the parent with two child models, consumes one result early, then joins and reviews', () => investigate(2, false))
it('aborts the running investigation and cancels the queued sibling without starting it', () => investigate(1, true))
it('joins both reports after a no-read stop without another speculative parent request', () => investigate(2, false, true))
