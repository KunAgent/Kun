import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InMemoryEventBus } from '../adapters/in-memory-event-bus.js'
import { InMemorySessionStore } from '../adapters/in-memory-session-store.js'
import { FileContextWindowStore } from '../adapters/file/file-context-window-store.js'
import { createImmutablePrefix } from '../cache/immutable-prefix.js'
import type { ContextWindowMode } from '../contracts/context-windows.js'
import { makeToolCallItem, makeToolResultItem } from '../domain/item.js'
import type { TurnItem } from '../contracts/items.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import { emptyUsageSnapshot } from '../contracts/usage.js'
import { SequentialIdGenerator } from '../ports/id-generator.js'
import { UsageService } from './usage-service.js'
import { RuntimeEventRecorder } from './runtime-event-recorder.js'
import { ContextWindowNotes } from './context-window-notes.js'
import { ContextWindowService } from './context-window-service.js'
import { ContextWindowTurnModes } from './context-window-turn-modes.js'
import { ContextWindowTransitionCoordinator } from './context-window-transition-coordinator.js'
import { ContextWindowBudget } from '../loop/context-window-budget.js'
import { ContextCompactor } from '../loop/context-compactor.js'
import { HistoryCompactionService } from '../loop/history-compaction-service.js'
import { ContextWindowStrategyCoordinator } from '../loop/context-window-strategy.js'
import {
  CONTEXT_WINDOWS_NOTE_FILE_MAX_BYTES,
  CONTEXT_WINDOWS_NOTE_MAX_FILES_PER_THREAD,
  CONTEXT_WINDOWS_NOTE_TOTAL_MAX_BYTES
} from '../contracts/context-windows.js'

const CAPACITY = 100_000
const HARD_CAP = 85_000
const SOFT_THRESHOLD = 60_000
const BASE_INPUT = 45_000
const INPUT_GROWTH = 8_000

const NOW = () => '2026-09-14T00:00:00.000Z'

class CountingModel implements ModelClient {
  readonly provider = 'test'
  readonly model: string
  requests = 0
  constructor(model: string) {
    this.model = model
  }
  async *stream(_request: ModelRequest): AsyncIterable<ModelStreamChunk> {
    this.requests += 1
    yield { kind: 'assistant_text_delta', text: 'step output' }
    yield { kind: 'usage', usage: { ...emptyUsageSnapshot(), promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
    yield { kind: 'completed', stopReason: 'stop' }
  }
}

// Replay the same public coding transcript, not a live-model benchmark.
const TASK = 'Fix CSV quoting in src/csv.ts. Keep the public API and do not add dependencies.'
const CORRECTION = 'Keep CRLF line endings; add a regression test.'
const actions = [
  ['read', 'src/csv.ts'], ['read', 'test/csv.test.ts'], ['edit', 'test/csv.test.ts'],
  ['bash', 'npm test'], ['edit', 'src/csv.ts'], ['bash', 'npm test'],
  ['read', 'src/csv.ts'], ['bash', 'npm run typecheck']
] as const

function stepItems(step: number): TurnItem[] {
  const base = { turnId: 'turn-1', threadId: 'thread-run', status: 'completed' as const, createdAt: NOW() }
  const [toolName, target] = actions[step - 1]!
  const call = { ...base, callId: `call-${step}`, toolName,
    toolKind: toolName === 'edit' ? 'file_change' as const : 'tool_call' as const }
  const items: TurnItem[] = []
  if (step === 1 || step === 4) items.push({ ...base, id: `u${step}`, role: 'user',
    kind: 'user_message', text: step === 1 ? TASK : CORRECTION })
  items.push(
    makeToolCallItem({ ...call, id: `c${step}`, arguments: toolName === 'bash' ? { command: target } : { path: target } }),
    makeToolResultItem({ ...call, id: `r${step}`, output: toolName === 'bash'
      ? { exit_code: step === 4 ? 1 : 0, output: `step ${step} log` } : { path: target, output: `step ${step} file` } }),
    { ...base, id: `a${step}`, kind: 'assistant_text', role: 'assistant', text: `step ${step}: ${toolName} ${target}` }
  )
  return items
}

type RunMetrics = {
  mode: ContextWindowMode
  steps: number
  summaryModelCalls: number
  compactions: number
  transitions: number
  notices: number
  retrievalBytes: number
  resumedTailIds: string[]
  prefixStable: boolean
}

async function runScriptedTask(mode: ContextWindowMode, dataDir: string): Promise<RunMetrics> {
  const sessionStore = new InMemorySessionStore()
  const eventBus = new InMemoryEventBus()
  const events = new RuntimeEventRecorder({
    eventBus,
    sessionStore,
    allocateSeq: (threadId) => eventBus.allocateSeq(threadId),
    nowIso: NOW
  })
  const summaryModel = new CountingModel('summary-model')
  const prefix = createImmutablePrefix({
    systemPrompt: 'Stable Kun system prefix for the comparison run.',
    pinnedConstraints: ['system: keep the prefix byte-stable']
  })
  const prefixBefore = JSON.stringify(prefix)
  let promptPressure: { model: string; promptTokens: number } | undefined
  const summary = new HistoryCompactionService({
    sessionStore,
    compactor: new ContextCompactor({
      contextCompaction: {
        defaultSoftThreshold: SOFT_THRESHOLD,
        defaultHardThreshold: HARD_CAP,
        summaryMode: 'model',
        summaryModel: 'summary-model',
        summaryMaxTokens: 256
      }
    }),
    prefix,
    model: summaryModel,
    usage: new UsageService(),
    events,
    ids: new SequentialIdGenerator(),
    telemetry: { consumePromptPressure: () => promptPressure },
    getContextCompaction: () => ({
      defaultSoftThreshold: SOFT_THRESHOLD,
      defaultHardThreshold: HARD_CAP,
      summaryMode: 'model' as const,
      summaryModel: 'summary-model',
      summaryMaxTokens: 256
    }),
    recordGoalUsage: async () => {},
    rewriteThreadItemsFromSession: async () => {}
  })
  const modes = new ContextWindowTurnModes(() => mode)
  modes.freeze({ threadId: 'thread-run', turnId: 'turn-1' })
  const contextWindows = new ContextWindowService({
    sessionStore,
    notes: new ContextWindowNotes({
      store: new FileContextWindowStore({
        dataDir,
        limits: {
          maxFileBytes: CONTEXT_WINDOWS_NOTE_FILE_MAX_BYTES,
          maxFilesPerThread: CONTEXT_WINDOWS_NOTE_MAX_FILES_PER_THREAD,
          maxTotalBytes: CONTEXT_WINDOWS_NOTE_TOTAL_MAX_BYTES
        }
      })
    }),
    ids: new SequentialIdGenerator()
  })
  const transition = new ContextWindowTransitionCoordinator({
    contextWindows,
    sessionStore,
    events,
    modes,
    budget: new ContextWindowBudget({ nowIso: NOW }),
    ids: new SequentialIdGenerator(),
    requestItemCount: async () => (await sessionStore.loadItems('thread-run')).length,
    committedOperation: (threadId, operationId) =>
      contextWindows.hasWindowOperation(threadId, operationId)
  })
  const strategy = new ContextWindowStrategyCoordinator({
    summary,
    mode: (threadId, turnId) => modes.modeFor(threadId, turnId),
    transition,
    budget: new ContextWindowBudget({ nowIso: NOW }),
    capacityTokens: () => CAPACITY,
    window: (threadId) => modes.windowFor(threadId),
    sessionStore
  })

  const metrics: RunMetrics = {
    mode, steps: 0, summaryModelCalls: 0, compactions: 0,
    transitions: 0, notices: 0, retrievalBytes: 0, resumedTailIds: [], prefixStable: true
  }

  for (let step = 1; step <= actions.length; step += 1) {
    for (const item of stepItems(step)) await sessionStore.appendItem('thread-run', item)
    const items = await sessionStore.loadItems('thread-run')
    const requestInput = BASE_INPUT + step * INPUT_GROWTH
    promptPressure = { model: 'main-model', promptTokens: requestInput }
    const outcome = await strategy.compactIfNeeded({
      items,
      model: 'main-model',
      signal: new AbortController().signal,
      threadId: 'thread-run',
      turnId: 'turn-1',
      requestOverheadTokens: 8_000,
      requestInputTokens: requestInput,
      outputBudgetTokens: 4_000,
      reserveModelRequest: async () => ({ allowed: true })
    })
    metrics.steps += 1
    metrics.summaryModelCalls = summaryModel.requests
    if (outcome.compacted && outcome.windowTransition) metrics.transitions += 1
    else if (outcome.compacted) metrics.compactions += 1
    if (outcome.notice) metrics.notices += 1

    if (outcome.windowTransition) {
      const users = outcome.history.filter(item => item.kind === 'user_message')
      expect(users.map(item => item.text)).toEqual([TASK, CORRECTION])
      const init = outcome.history.find(item => item.kind === 'runtime_context_source')
      expect(init?.content).toContain('{"windowId":"win-0","itemId":"u1"}')
      const evidence = outcome.history.find(item => item.kind === 'assistant_text')
      expect(evidence?.text).toContain('Changed file: "src/csv.ts"')
      expect(evidence?.text).toContain(`"itemId":"r${step}"`)
    }
    if (mode === 'windows' && step === actions.length - 1) {
      // Representative recovery work: search + read + note round trip.
      const search = await contextWindows.searchContents('thread-run', { query: 'step 1' })
      for (const match of search.matches) {
        const read = await contextWindows.readItem('thread-run', {
          windowId: match.windowId, itemId: match.itemId
        })
        metrics.retrievalBytes += Buffer.byteLength(read.segments.map((s) => s.text).join(''), 'utf8')
      }
      await contextWindows.notes.appendToFile('thread-run', {
        path: 'progress/log.md', text: '- checkpoint', operationId: `note-${step}`
      })
      const note = await contextWindows.notes.readFile('thread-run', { path: 'progress/log.md' })
      metrics.retrievalBytes += Buffer.byteLength(note.segments.map((s) => s.text).join(''), 'utf8')
    }
  }

  metrics.prefixStable = JSON.stringify(prefix) === prefixBefore
  // Exercise real reconstruction after reload, not only canonical tail slicing.
  const reloaded = new InMemorySessionStore()
  await reloaded.rewriteItems('thread-run', JSON.parse(JSON.stringify(await sessionStore.loadItems('thread-run'))))
  const restarted = new ContextWindowStrategyCoordinator({ summary, mode: () => mode, sessionStore: reloaded })
  promptPressure = undefined
  const restored = await restarted.compactIfNeeded({
    items: await reloaded.loadItems('thread-run'), threadId: 'thread-run', turnId: 'turn-1',
    model: 'main-model', signal: new AbortController().signal
  })
  if (mode === 'windows') {
    expect(restored.history.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual([TASK, CORRECTION])
    const restoredWindows = new ContextWindowService({ sessionStore: reloaded, notes: contextWindows.notes })
    const read = await restoredWindows.readItem('thread-run', { windowId: 'win-0', itemId: 'u1' })
    expect(read.segments[0]?.text).toBe(TASK)
    metrics.retrievalBytes += Buffer.byteLength(TASK)
  }
  metrics.resumedTailIds = restored.history.filter(item => item.kind !== 'runtime_context_source').slice(-2).map(item => item.id)
  return metrics
}

describe('context strategy coding transcript comparison', () => {
  let dataDir: string

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'kun-cw-comparison-'))
  })

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  it('replays the same eight steps with synthetic pressure across all three strategies', async () => {
    const summary = await runScriptedTask('summary', dataDir)
    const modelCompact = await runScriptedTask('model_compact', dataDir)
    const windows = await runScriptedTask('windows', dataDir)
    const runs = [summary, modelCompact, windows]
    console.log(runs.map(run => [run.mode, `steps=${run.steps}`, `summary calls=${run.summaryModelCalls}`,
      `compactions=${run.compactions}`, `transitions=${run.transitions}`, `retrieval bytes=${run.retrievalBytes}`].join(' | ')).join('\n'))
    for (const run of runs) {
      expect(run.steps).toBe(actions.length)
      expect(run.prefixStable).toBe(true)
    }
    for (const run of [summary, modelCompact]) {
      expect(run.transitions).toBe(0)
      expect(run.compactions).toBeGreaterThan(0)
      expect(run.summaryModelCalls).toBeGreaterThan(0)
      expect(run.resumedTailIds.at(-1)).toBe(`a${actions.length}`)
    }
    expect(modelCompact.compactions).toBeLessThan(summary.compactions)
    expect(windows.transitions).toBeGreaterThanOrEqual(3)
    expect(windows.compactions).toBe(0)
    expect(windows.summaryModelCalls).toBe(0)
    expect(windows.retrievalBytes).toBeGreaterThan(0)
    expect(windows.retrievalBytes).toBeLessThan(16 * 1024 * 4)
  })
})
