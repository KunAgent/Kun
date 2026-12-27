import { describe, expect, it } from 'vitest'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { buildContextCompactToolProviders } from '../adapters/tool/context-compact-tool-provider.js'
import { ContextCompactCoordinator } from '../services/context-compact-coordinator.js'
import type { ContextWindowMode } from '../contracts/context-windows.js'
import { RuntimeEvent } from '../contracts/events.js'
import { COMPACTION_SYSTEM_PROMPT } from './compaction-summary.js'
import { buildContextWindowToolProviders } from '../adapters/tool/context-window-tool-provider.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { projectCompatMessages } from '../adapters/model/compat-message-projector.js'
import { summarizeReplayEvents } from '../benchmark/replay-benchmark.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import type { TurnItem } from '../contracts/items.js'
import { createThreadRecord } from '../domain/thread.js'
import { modelCapabilitiesForModel } from './model-context-profile.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import { SequentialIdGenerator } from '../ports/id-generator.js'
import { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { ContextWindowNotes } from '../services/context-window-notes.js'
import { ContextWindowService } from '../services/context-window-service.js'
import { ContextWindowTurnModes } from '../services/context-window-turn-modes.js'
import { ContextWindowTransitionCoordinator } from '../services/context-window-transition-coordinator.js'
import { TurnService } from '../services/turn-service.js'
import { UsageService } from '../services/usage-service.js'
import { AgentLoop } from './agent-loop.js'
import { ContextWindowBudget } from './context-window-budget.js'
import { ContextCompactor } from './context-compactor.js'
import { InflightTracker } from './inflight-tracker.js'
import { SteeringQueue } from './steering-queue.js'

const NOW = () => '2026-09-15T00:00:00.000Z'
const SECRET = 'PRE-BOUNDARY-SECRET'

function userItem(id: string, text: string): TurnItem {
  return {
    id, turnId: 'turn-seed', threadId: 'thread-w',
    kind: 'user_message', role: 'user', status: 'completed',
    createdAt: NOW(), text
  }
}

function createHarness(model: ModelClient, mode: ContextWindowMode = 'windows') {
  const sessionStore = new InMemorySessionStore()
  const threadStore = new InMemoryThreadStore()
  const eventBus = new InMemoryEventBus()
  const inflight = new InflightTracker()
  const steering = new SteeringQueue()
  const ids = new SequentialIdGenerator()
  const events = new RuntimeEventRecorder({
    eventBus,
    sessionStore,
    allocateSeq: (threadId) => eventBus.allocateSeq(threadId),
    nowIso: NOW
  })
  const modes = new ContextWindowTurnModes(() => mode)
  const budget = new ContextWindowBudget({ nowIso: NOW })
  const contextWindows = new ContextWindowService({
    sessionStore,
    notes: new ContextWindowNotes({
      store: new (class {
        async listNoteFiles() { return [] }
        async readNote() { return null }
        async writeNote() { return { status: 'conflict' as const, path: '', expectedRevision: 0, actualRevision: 0 } }
        async appendNote() { return { status: 'replayed' as const, revision: 0 } }
        async copyThreadData() {}
        async deleteThreadData() {}
      })() as never
    }),
    ids
  })
  const transition = new ContextWindowTransitionCoordinator({
    contextWindows,
    events,
    modes,
    budget,
    ids,
    sessionStore,
    hasPendingInteractions: (threadId, excludedCallId) =>
      inflight.list().some((record) =>
        record.threadId === threadId && record.kind === 'tool' && record.callId !== excludedCallId),
    requestItemCount: async (threadId) => (await sessionStore.loadItems(threadId)).length,
    committedOperation: (threadId, operationId) =>
      contextWindows.hasWindowOperation(threadId, operationId)
  })
  const windowTools = buildContextWindowToolProviders({
    service: contextWindows,
    mode: (context) => modes.modeFor(context.threadId, context.turnId),
    newContextTransition: (context, args) => transition.asToolTransition(model.model)(context, args)
  })[0]!.tools
  const contextCompact = new ContextCompactCoordinator({ sessionStore })
  const compactTools = buildContextCompactToolProviders({
    mode: (context) => modes.modeFor(context.threadId, context.turnId), compact: contextCompact.asTool()
  })[0]!.tools
  const compactor = new ContextCompactor()
  const turns = new TurnService({
    threadStore, sessionStore, events, inflight, steering, compactor, ids, nowIso: NOW
  })
  const loop = new AgentLoop({
    threadStore,
    sessionStore,
    approvalGate: { request: async () => 'allow' } as never,
    userInputGate: {} as never,
    model,
    toolHost: new LocalToolHost({ tools: [...windowTools, ...compactTools] }),
    contextCompact,
    contextCompaction: { summaryMode: 'model' },
    usage: new UsageService(),
    events,
    turns,
    inflight,
    steering,
    compactor,
    prefix: createImmutablePrefix({ systemPrompt: 'test system prompt' }),
    ids,
    nowIso: NOW,
    contextWindowModes: modes,
    contextWindowTransition: transition,
    contextWindowBudget: budget,
    modelCapabilities: (route) => ({
      ...modelCapabilitiesForModel(route),
      contextWindowTokens: 100_000
    })
  })
  return { sessionStore, threadStore, turns, loop, model, modes, budget, transition, contextWindows, eventBus }
}

async function runTurn(harness: ReturnType<typeof createHarness>, prompt: string) {
  if (!await harness.threadStore.get('thread-w')) {
    await harness.threadStore.upsert(createThreadRecord({
      id: 'thread-w',
      title: 'window integration',
      workspace: '/tmp/workspace',
      model: harness.model.model
    }))
  }
  const started = await harness.turns.startTurn({ threadId: 'thread-w', request: { prompt } })
  harness.modes.freeze({ threadId: 'thread-w', turnId: started.turnId })
  return harness.loop.runTurn('thread-w', started.turnId)
}

class NewContextThenDoneModel implements ModelClient {
  readonly provider = 'test'
  readonly model = 'window-model'
  readonly requests: ModelRequest[] = []
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
    this.requests.push(request)
    if (this.requests.length === 1) {
      yield { kind: 'tool_call_complete', callId: 'call_nc1', toolName: 'new_context', arguments: {} }
      yield { kind: 'completed', stopReason: 'tool_calls' }
      return
    }
    yield { kind: 'assistant_text_delta', text: 'continued after transition' }
    yield { kind: 'completed', stopReason: 'stop' }
  }
}

class GrowingModel implements ModelClient {
  readonly provider = 'test'
  readonly model = 'growing-model'
  readonly requests: ModelRequest[] = []
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamChunk> {
    this.requests.push(request)
    const call = this.requests.length
    yield {
      kind: 'assistant_text_delta',
      text: call === 2 ? 'x'.repeat(160_000) : `step ${call} output`
    }
    yield { kind: 'completed', stopReason: 'stop' }
  }
}

describe('window-mode loop integration (review findings P1-1/P1-2/P1-3)', () => {
  it.each(['windows', 'model_compact', 'summary'] as const)('matches the real %s loop emissions to a dispatched request', async mode => {
    const requests: ModelRequest[] = []
    const summaries: ModelRequest[] = []
    const model: ModelClient = {
      model: 'replay-test', provider: 'test',
      async *stream(request): AsyncIterable<ModelStreamChunk> {
        const isSummary = request.systemPrompt === COMPACTION_SYSTEM_PROMPT
        if (isSummary) summaries.push(request)
        else requests.push(request)
        const control = !isSummary && requests.length === 1 && mode !== 'summary'
        if (control) {
          const toolName = mode === 'windows' ? 'new_context' : 'compact_context'
          yield { kind: 'tool_call_complete', callId: 'cut', toolName, arguments: {} }
        } else yield { kind: 'assistant_text_delta', text: isSummary ? 'test summary' : 'done' }
        yield { kind: 'usage', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12,
          costUsd: 0.01, actualProviderId: 'test', actualModelId: isSummary ? 'test-summary-model' : 'replay-test', cacheHitRate: null, turns: 1 } }
        yield { kind: 'completed', stopReason: control ? 'tool_calls' : 'stop' }
      }
    }
    const harness = createHarness(model, mode)
    await harness.sessionStore.appendItem('thread-w', userItem('first', 'earlier task'))
    await harness.sessionStore.appendItem('thread-w', userItem('second', 'earlier task continuation'))
    await expect(runTurn(harness, 'review the code')).resolves.toBe('completed')
    const events = harness.eventBus.snapshotSince('thread-w', 0).map(raw => ({
      event: RuntimeEvent.parse(JSON.parse(JSON.stringify(raw))), receivedAtMs: 1, elapsedMs: 1
    }))
    const metrics = summarizeReplayEvents(events, 1)
    const window = Number(mode === 'windows'), summary = Number(mode === 'model_compact')
    expect(metrics.context).toMatchObject({ mode, windows: window, windowResumes: window,
      summaries: summary, summaryResumes: summary, summaryModelAttempts: summary,
      modelInitiated: window + summary, controlCalls: window + summary })
    expect(summaries).toHaveLength(summary)
    expect(requests).toHaveLength(1 + window + summary)
    expect(metrics).toMatchObject({ usageObserved: true, costObserved: true, totalTokens: 12 * (requests.length + summaries.length) })
    expect(metrics.routeConfirmed).toBe(true)
    expect(metrics.observedTargets).toMatchObject([{ model: 'replay-test' }])
    if (summary) {
      const lost = events.filter(({ event }) => event.kind !== 'usage' || !event.summaryFor)
      expect(summarizeReplayEvents(lost, 1)).toMatchObject({ usageObserved: false, costObserved: false })
    }
  })

  it('retrieves a proposal through the real history tool after a follow-up requests a fresh window', async () => {
    const proposal = '建议下一轮验证工单 FQ-284，容量 80000，输入上限 32000。'
    const requests: ModelRequest[] = []
    const model: ModelClient = {
      model: 'replay-test', provider: 'test',
      async *stream(request): AsyncIterable<ModelStreamChunk> {
        requests.push(request)
        switch (requests.length) {
          case 1:
            yield { kind: 'assistant_text_delta', text: proposal }
            break
          case 2:
            yield { kind: 'tool_call_complete', callId: 'cut', toolName: 'new_context', arguments: {} }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          case 3: {
            // The scripted client must discover the reference in its actual request;
            // it has no access to the fixture's ids, stores or earlier conversation.
            const handoff = request.history.find(item => item.kind === 'assistant_text' && item.text.includes('previous answer'))
            const ref = handoff?.kind === 'assistant_text' && /history_read_item: (\{[^\n]+\})/.exec(handoff.text)
            if (!ref) throw new Error('missing previous answer reference')
            yield { kind: 'tool_call_complete', callId: 'lookup', toolName: 'history_read_item', arguments: JSON.parse(ref[1]!) }
            yield { kind: 'completed', stopReason: 'tool_calls' }
            return
          }
          default: {
            const result = request.history.find(item => item.kind === 'tool_result' && item.callId === 'lookup')
            if (result?.kind !== 'tool_result' || result.isError) throw new Error('no history result')
            const ticket = /FQ-\d+/.exec(JSON.stringify(result.output))?.[0]
            yield { kind: 'assistant_text_delta', text: `继续验证 ${ticket}` }
          }
        }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }
    const harness = createHarness(model)
    await expect(runTurn(harness, '先给建议，不执行。')).resolves.toBe('completed')
    await expect(runTurn(harness, '切窗后按照你的建议继续。')).resolves.toBe('completed')
    expect(requests).toHaveLength(4)
    expect(JSON.stringify(requests[2])).not.toMatch(/先给建议|FQ-284/)
    expect(JSON.stringify(requests[3]!.history)).toContain(proposal)
    const items = await harness.sessionStore.loadItems('thread-w')
    expect(items.filter(item => item.kind === 'assistant_text').at(-1)).toMatchObject({ text: '继续验证 FQ-284' })
    const events = harness.eventBus.snapshotSince('thread-w', 0).filter(event => event.turnId === requests[2]!.turnId)
    const metrics = summarizeReplayEvents(events.map(event => ({ event, receivedAtMs: 1, elapsedMs: 1 })), 1)
    expect(metrics.context).toMatchObject({ windows: 1, windowResumes: 1, historyReads: 1, summaries: 0 })
  })

  it('lets a short follow-up recover the prior answer without copying it into provider messages', async () => {
    const model = new GrowingModel()
    const harness = createHarness(model)
    await expect(runTurn(harness, '先给建议')).resolves.toBe('completed')
    const previous = (await harness.sessionStore.loadItems('thread-w')).find(item => item.kind === 'assistant_text')!
    await harness.sessionStore.appendItem('thread-w', userItem('seed', SECRET.repeat(24_000)))
    const prompt = '按照你的建议继续深挖下去'
    await expect(runTurn(harness, prompt)).resolves.toBe('completed')
    const request = model.requests[1]!
    const messages = JSON.stringify(projectCompatMessages(request, { thinkingMode: false, supportsImages: false }))
    const ref = { windowId: 'win-0', itemId: previous.id }
    expect(messages).toContain(prompt)
    expect(messages).not.toMatch(/先给建议|step 1 output|PRE-BOUNDARY-SECRET/)
    expect(messages).toContain(previous.id)
    expect((await harness.contextWindows.readItem('thread-w', ref)).segments[0]?.text).toBe('step 1 output')
    const events = harness.eventBus.snapshotSince('thread-w', 0).filter(event => event.turnId === request.turnId)
    expect(summarizeReplayEvents(events.map(event => ({ event, receivedAtMs: 1, elapsedMs: 1 })), 1))
      .toMatchObject({ context: { mode: 'windows', windows: 1, windowResumes: 1, summaries: 0 } })
  })

  it('P1-1: a standalone new_context call commits while it is itself inflight', async () => {
    const model = new NewContextThenDoneModel()
    const harness = createHarness(model)
    await harness.sessionStore.appendItem('thread-w', userItem('u-seed', `task with ${SECRET}`))

    await expect(runTurn(harness, 'run the task')).resolves.toBe('completed')

    const items = await harness.sessionStore.loadItems('thread-w')
    const boundary = items.find((item) => item.kind === 'context_window')
    expect(boundary).toBeDefined()
    expect(model.requests).toHaveLength(2)
  })

  it('P1-2: window initialization reaches the next model request with the task pointer', async () => {
    const model = new NewContextThenDoneModel()
    const harness = createHarness(model)
    await harness.sessionStore.appendItem('thread-w', userItem('u-seed', `task with ${SECRET}`))

    await expect(runTurn(harness, 'run the task')).resolves.toBe('completed')

    expect(model.requests).toHaveLength(2)
    const nextRequest = model.requests[1]!
    // The initialization text rides the request as post-prefix context.
    const instructions = nextRequest.contextInstructions ?? []
    const init = instructions.find((entry) => entry.includes('[context window 1 ('))
    expect(init).toBeDefined()
    expect(init).toContain('Current task message:')
    expect(init).not.toContain(SECRET)
    // No pre-boundary conversation text leaked into the new window's history.
    const historyText = JSON.stringify(nextRequest.history)
    expect(historyText).not.toContain(SECRET)
    expect(historyText).not.toContain('u-seed')
    expect(nextRequest.history.filter(item => item.kind === 'user_message'))
      .toMatchObject([{ role: 'user', text: 'run the task' }])
    expect(instructions.join('\n')).not.toContain('run the task')
    expect(instructions.join('\n').match(/\[context window 1 \(.*initialized\]/g)).toHaveLength(1)
    expect(nextRequest.history.some(item => item.kind === 'runtime_context_source')).toBe(false)
    expect(nextRequest.history.some(item => item.kind === 'model_context')).toBe(true)
    expect((await harness.sessionStore.loadItems('thread-w')).filter(item => item.kind === 'user_message'))
      .toHaveLength(2)
  })

  it('rebuilds the active environment on a pressure cut without an extra model call or a later stale handoff', async () => {
    const model = new GrowingModel()
    const harness = createHarness(model)
    await harness.sessionStore.appendItem('thread-w', userItem('old', SECRET.repeat(24000)))
    const prompt = '修复导出；保留接口，不要推送。'
    await expect(runTurn(harness, prompt)).resolves.toBe('completed')
    expect(model.requests).toHaveLength(1)
    const request = model.requests[0]!
    expect(request.history.filter(item => item.kind === 'user_message')).toMatchObject([{ text: prompt }])
    expect(request.history.filter(item => item.kind === 'model_context')).toHaveLength(1)
    expect(request.history.some(item => item.kind === 'runtime_context_source')).toBe(false)
    expect(request.contextInstructions?.filter(line => line.includes('initialized]'))).toHaveLength(1)
    expect(JSON.stringify(request)).not.toContain(SECRET)
    const canonical = await harness.sessionStore.loadItems('thread-w')
    expect(canonical.filter(item => item.kind === 'context_window')).toHaveLength(1)
    expect(canonical.filter(item => item.kind === 'user_message')).toHaveLength(2)
    expect(canonical.filter(item => item.kind === 'model_context').at(-1))
      .toEqual(request.history.find(item => item.kind === 'model_context'))
    await expect(runTurn(harness, '另一个任务')).resolves.toBe('completed')
    expect(model.requests).toHaveLength(2)
    expect((model.requests[1]!.contextInstructions ?? []).join('\n')).not.toContain('initialized]')
    expect(JSON.stringify(model.requests[1]!.history)).not.toContain(prompt)
  })

  it('P1-3: a request crossing 50% delivers exactly one budget notice to the model', async () => {
    const model = new GrowingModel()
    const harness = createHarness(model)

    await expect(runTurn(harness, 'step one')).resolves.toBe('completed')
    await expect(runTurn(harness, 'step two')).resolves.toBe('completed')
    await expect(runTurn(harness, 'step three')).resolves.toBe('completed')
    expect(model.requests).toHaveLength(3)

    const carriesNotice = (request: ModelRequest) =>
      (request.contextInstructions ?? []).some((entry) => entry.includes('[context window'))
    // The bounded output reserve leaves this small request below 25%; it
    // must not invent an initial pressure notice from an oversized reserve.
    expect(carriesNotice(model.requests[0]!)).toBe(false)
    // The same usage on the next request re-fires nothing: marks dedup.
    expect(carriesNotice(model.requests[1]!)).toBe(false)
    // The big response crosses 50/75%: exactly one new notice reaches the model.
    expect(carriesNotice(model.requests[2]!)).toBe(true)
    expect(model.requests.filter(carriesNotice)).toHaveLength(1)

    // The notices counted into the window budget.
    const state = harness.budget.stateFor('thread-w', 'win-0')
      ?? harness.budget.snapshot().find((entry) => entry.threadId === 'thread-w')
    expect(state && state.noticeTokens > 0).toBe(true)
    // And the covered marks prevent a re-fire on the following request.
    await expect(runTurn(harness, 'step four')).resolves.toBe('completed')
    expect(model.requests.filter(carriesNotice)).toHaveLength(1)
  })
})
