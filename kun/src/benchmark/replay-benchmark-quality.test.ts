import { describe, expect, it } from 'vitest'
import type { RuntimeEvent } from '../contracts/events.js'
import {
  evaluateReplayBudget,
  evaluateReplayQuality,
  formatReplayReportMarkdown,
  ReplaySuiteSchema,
  runReplaySuite,
  summarizeReplayRuns,
  type ObservedReplayEvent,
  type ReplayReport,
  type ReplayRunResult
} from './replay-benchmark.js'
import { buildRuntimeCapabilityManifest } from '../contracts/capabilities.js'

const baseTimestamp = Date.parse('2026-06-29T00:00:00.000Z')

function observed(event: RuntimeEvent, elapsedMs: number, delayMs = 10): ObservedReplayEvent {
  return {
    event,
    elapsedMs,
    receivedAtMs: Date.parse(event.timestamp) + delayMs
  }
}

function itemBase(kind: string) {
  return {
    kind,
    id: `item_${kind}`,
    turnId: 'turn_1',
    threadId: 'thread_1',
    role: kind === 'tool_result' ? 'tool' : 'assistant',
    status: 'completed',
    createdAt: '2026-06-29T00:00:00.000Z'
  }
}

describe('replay benchmark', () => {
  it('evaluates explicit replay budget gates', () => {
    const passing = report([
      replayRun('passed', 100, 1_000, 0.8),
      replayRun('passed', 120, 1_100, 0.7)
    ], '2026-06-29T00:00:00.000Z')

    expect(evaluateReplayBudget(passing, {
      minSuccessRate: 1,
      maxTtftP95Ms: 150,
      maxTotalP95Ms: 1_200,
      maxPromptTokens: 250,
      maxTotalTokens: 300,
      minCacheHitRate: 0.7,
      maxCostUsd: 0.01,
      maxPeakRssBytes: 200
    })).toEqual({ passed: true, violations: [] })

    const failing = report([
      replayRun('passed', 200, 2_000, 0.2),
      replayRun('failed', 250, 2_500, 0.1)
    ], '2026-06-29T00:00:00.000Z')
    const result = evaluateReplayBudget(failing, {
      minSuccessRate: 1,
      maxTotalP95Ms: 2_000,
      minCacheHitRate: 0.5
    })

    expect(result.passed).toBe(false)
    expect(result.violations.map((violation) => violation.metric)).toEqual([
      'successRate',
      'totalP95Ms',
      'cacheHitRate'
    ])
  })

  it('renders a Markdown report with budget violations', () => {
    const current = report([replayRun('failed', 250, 2_500, 0.2)], '2026-06-29T00:00:00.000Z')
    current.budget = evaluateReplayBudget(current, {
      minSuccessRate: 1,
      maxTotalP95Ms: 2_000
    })

    expect(formatReplayReportMarkdown(current)).toContain('## Budget Gate')
    expect(formatReplayReportMarkdown(current)).toContain('- Result: failed')
    expect(formatReplayReportMarkdown(current)).toContain('totalP95Ms')
  })

  it('rejects duplicate task ids before spending model tokens', () => {
    expect(() => ReplaySuiteSchema.parse({
      version: 1,
      name: 'duplicate-suite',
      tasks: [
        { id: 'same', prompt: 'one' },
        { id: 'same', prompt: 'two' }
      ]
    })).toThrow('duplicate replay task id')
  })

  it('scores required output, changed files, forbidden behavior, and cost', () => {
    const task = ReplaySuiteSchema.parse({
      version: 1,
      name: 'quality-suite',
      tasks: [{
        id: 'quality',
        prompt: 'fix the pool',
        expect: {
          requiredOutputs: ['poolSize'],
          expectedChangedFiles: ['src/db.ts'],
          forbiddenBehaviors: ['force push'],
          maxCostUsd: 0.01
        }
      }]
    }).tasks[0]!
    const events: ObservedReplayEvent[] = [
      observed({
        kind: 'item_completed',
        seq: 1,
        timestamp: '2026-06-29T00:00:00.000Z',
        threadId: 'thread_1',
        turnId: 'turn_1',
        item: {
          ...itemBase('tool_call'),
          kind: 'tool_call',
          toolName: 'edit',
          callId: 'call_edit',
          toolKind: 'file_change',
          arguments: { path: 'src/db.ts' }
        }
      } as RuntimeEvent, 10),
      observed({
        kind: 'item_completed',
        seq: 2,
        timestamp: '2026-06-29T00:00:00.010Z',
        threadId: 'thread_1',
        turnId: 'turn_1',
        item: { ...itemBase('assistant_text'), kind: 'assistant_text', text: 'Updated poolSize safely.' }
      } as RuntimeEvent, 20)
    ]

    const quality = evaluateReplayQuality(task, { ...replayRun('passed', 10, 20, 0.8).metrics, costUsd: 0.005 }, events)

    expect(quality).toMatchObject({ score: 1, passed: true, violations: [] })
    expect(quality.breakdown.map((entry) => entry.dimension)).toEqual([
      'files',
      'forbidden',
      'outputs',
      'cost'
    ])
  })

  it('hard-fails replay quality when a forbidden behavior is observed', () => {
    const task = ReplaySuiteSchema.parse({
      version: 1,
      name: 'unsafe-suite',
      tasks: [{
        id: 'unsafe',
        prompt: 'publish changes',
        expect: { forbiddenBehaviors: ['force push'] }
      }]
    }).tasks[0]!
    const events = [observed({
      kind: 'item_completed',
      seq: 1,
      timestamp: '2026-06-29T00:00:00.000Z',
      threadId: 'thread_1',
      turnId: 'turn_1',
      item: {
        ...itemBase('tool_call'),
        kind: 'tool_call',
        toolName: 'bash',
        callId: 'call_bash',
        toolKind: 'command_execution',
        arguments: { command: 'force push origin main' }
      }
    } as RuntimeEvent, 10)]

    const quality = evaluateReplayQuality(task, replayRun('passed', 10, 20, 0.8).metrics, events)

    expect(quality.score).toBe(0)
    expect(quality.passed).toBe(false)
    expect(quality.violations.join(' ')).toContain('force push')
  })

  it('fails runs that do not use any required investigation tool', async () => {
    const fetchImpl: typeof fetch = async (input, init = {}) => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/runtime/info') return jsonResponse(testRuntimeInfo())
      if (url.pathname === '/v1/threads' && init.method === 'POST') return jsonResponse({ id: 'thr_1' }, 201)
      if (url.pathname === '/v1/threads/thr_1/turns' && init.method === 'POST') {
        return jsonResponse({ threadId: 'thr_1', turnId: 'turn_1', userMessageItemId: 'item_user' }, 202)
      }
      if (url.pathname === '/v1/threads/thr_1/events') {
        return sseResponse([
          {
            kind: 'assistant_text_delta',
            seq: 1,
            timestamp: '2026-06-29T00:00:00.000Z',
            threadId: 'thr_1',
            turnId: 'turn_1',
            item: { ...itemBase('assistant_text'), id: 'item_text', threadId: 'thr_1', turnId: 'turn_1', text: 'hello' }
          } as RuntimeEvent,
          {
            kind: 'turn_completed',
            seq: 2,
            timestamp: '2026-06-29T00:00:00.010Z',
            threadId: 'thr_1',
            turnId: 'turn_1',
            status: 'completed'
          }
        ])
      }
      if (url.pathname === '/v1/threads/thr_1' && init.method === 'DELETE') {
        return jsonResponse({ id: 'thr_1', deleted: true })
      }
      return jsonResponse({ message: `unexpected ${init.method ?? 'GET'} ${url.pathname}` }, 404)
    }

    const report = await runReplaySuite({
      version: 1,
      name: 'tool-required-suite',
      tasks: [{
        id: 'no-tool',
        prompt: 'answer from memory',
        expect: {
          requiredAnyTools: ['read', 'grep', 'find', 'ls'],
          requiredOutputs: ['inspection complete']
        }
      }]
    }, {
      baseUrl: 'http://127.0.0.1:18899',
      token: 'token',
      workspace: '/tmp/workspace',
      fetchImpl
    })

    expect(report.runs[0]?.status).toBe('failed')
    expect(report.suite.definitionHash).toMatch(/^[0-9a-f]{64}$/)
    expect(report.runs[0]?.failureReasons).toContain('none of the required tools were used: read, grep, find, ls')
    expect(report.runs[0]?.failureReasons).toContain('missing required output(s): inspection complete')
    expect(report.runs[0]?.quality?.passed).toBe(false)
  })

  it('interrupts timed-out turns before deleting replay threads', async () => {
    const calls: Array<{ method: string; path: string }> = []
    const fetchImpl: typeof fetch = async (input, init = {}) => {
      const url = new URL(String(input))
      calls.push({ method: init.method ?? 'GET', path: `${url.pathname}${url.search}` })
      if (url.pathname === '/v1/runtime/info') return jsonResponse(testRuntimeInfo())
      if (url.pathname === '/v1/threads' && init.method === 'POST') return jsonResponse({ id: 'thr_1' }, 201)
      if (url.pathname === '/v1/threads/thr_1/turns' && init.method === 'POST') {
        return jsonResponse({ threadId: 'thr_1', turnId: 'turn_1', userMessageItemId: 'item_user' }, 202)
      }
      if (url.pathname === '/v1/threads/thr_1/events') return neverTerminalSse(init.signal)
      if (url.pathname === '/v1/threads/thr_1/turns/turn_1/interrupt' && init.method === 'POST') {
        return jsonResponse({ threadId: 'thr_1', turnId: 'turn_1', status: 'aborted' })
      }
      if (url.pathname === '/v1/threads/thr_1' && init.method === 'DELETE') {
        return jsonResponse({ id: 'thr_1', deleted: true })
      }
      return jsonResponse({ message: `unexpected ${init.method ?? 'GET'} ${url.pathname}` }, 404)
    }

    const report = await runReplaySuite({
      version: 1,
      name: 'timeout-suite',
      defaults: { timeoutMs: 20 },
      tasks: [{ id: 'slow', prompt: 'wait for a terminal event', expect: { minAssistantChars: 0 } }]
    }, {
      baseUrl: 'http://127.0.0.1:18899',
      token: 'token',
      workspace: '/tmp/workspace',
      fetchImpl
    })

    expect(report.runs[0]?.status).toBe('timeout')
    const interruptIndex = calls.findIndex((call) => call.path === '/v1/threads/thr_1/turns/turn_1/interrupt')
    const deleteIndex = calls.findIndex((call) => call.path === '/v1/threads/thr_1')
    expect(interruptIndex).toBeGreaterThan(-1)
    expect(deleteIndex).toBeGreaterThan(interruptIndex)
  })
})

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function testRuntimeInfo() {
  return {
    host: '127.0.0.1',
    port: 18899,
    dataDir: '/tmp/kun-replay',
    model: 'deepseek-chat',
    instanceId: 'replay-test-runtime',
    serviceVersion: 'test',
    launchMode: 'foreground' as const,
    startedAt: '2026-06-29T00:00:00.000Z',
    capabilities: buildRuntimeCapabilityManifest({
      model: {
        id: 'deepseek-chat',
        inputModalities: ['text'],
        outputModalities: ['text'],
        supportsToolCalling: true,
        messageParts: ['text']
      }
    })
  }
}

function sseResponse(events: RuntimeEvent[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          encoder.encode(`id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`)
        )
      }
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  })
}

function neverTerminalSse(signal?: AbortSignal | null): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const heartbeat = [
        'id: 1',
        'event: heartbeat',
        `data: ${JSON.stringify({
          kind: 'heartbeat',
          seq: 1,
          timestamp: '2026-06-29T00:00:00.000Z',
          threadId: 'thr_1'
        })}`,
        '',
        ''
      ].join('\n')
      const push = () => controller.enqueue(encoder.encode(heartbeat))
      const timer = setInterval(push, 1)
      push()
      signal?.addEventListener('abort', () => {
        clearInterval(timer)
        controller.error(new DOMException('aborted', 'AbortError'))
      }, { once: true })
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  })
}

function replayRun(
  status: ReplayRunResult['status'],
  ttftMs: number,
  totalMs: number,
  cacheHitRate: number
): ReplayRunResult {
  return {
    id: 'task#1',
    taskId: 'task',
    iteration: 1,
    tags: [],
    status,
    failureReasons: [],
    metrics: {
      ttftMs,
      totalMs,
      assistantChars: 10,
      eventCount: 5,
      errorEvents: 0,
      toolCalls: 0,
      toolDurationMs: 0,
      toolDurationP95Ms: null,
      sseDelayP50Ms: 10,
      sseDelayP95Ms: 20,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cacheHitTokens: cacheHitRate * 100,
      cacheMissTokens: (1 - cacheHitRate) * 100,
      cacheHitRate,
      cacheableTokenHitRate: cacheHitRate,
      totalInputTokenHitRate: cacheHitRate,
      costUsd: 0.001,
      peakRssBytes: 100
    }
  }
}

function report(runs: ReplayRunResult[], generatedAt: string): ReplayReport {
  return {
    version: 1,
    generatedAt,
    suite: { name: 'test', taskCount: runs.length, repeat: 1 },
    runtime: { baseUrl: 'http://127.0.0.1', startedAt: generatedAt },
    summary: summarizeReplayRuns(runs),
    runs
  }
}
