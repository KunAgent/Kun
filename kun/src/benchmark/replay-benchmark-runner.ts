import { hasCache, hasUsage, qualityScore, replayEvidence, type ReplayTarget } from './replay-evidence.js'
import { handoffSummary, isToolFinish, pipelineSummary, pipelineTiming, type PipelineRunTiming, type PipelineSummary } from './replay-pipeline-timing.js'
import { resolve } from 'node:path'
import { z } from 'zod'
import { type RuntimeEvent as RuntimeEventValue } from '../contracts/events.js'
import { type RuntimeInfoResponse as RuntimeInfoValue } from '../contracts/runtime-info.js'
import { TurnReasoningEffortSchema } from '../contracts/turns.js'
import { replayContext, type ReplayContext } from './replay-context.js'
import { ReplaySession } from './replay-session.js'
import type { UsageSnapshot } from '../contracts/usage.js'

import {
  replaySuiteDefinitionHash
} from './replay-benchmark-report.js'
import {
  SseMessageDecoder,
  average,
  clampInteger,
  compactNumbers,
  createReplayHttpClient,
  errorMessage,
  errorReplayRun,
  evaluateReplayQuality,
  hasTerminalTurnEvent,
  isTerminalTurnEvent,
  maxNullable,
  parseRuntimeSseMessage,
  percentile,
  replayExpectationFailures,
  roundMetric,
  sum
} from './replay-benchmark-quality.js'

export const ReplayExpectationSchema = z.object({
  minAssistantChars: z.number().int().nonnegative().default(1),
  requiredTools: z.array(z.string().min(1)).default([]),
  requiredAnyTools: z.array(z.string().min(1)).default([]),
  finalAnswerOnly: z.boolean().optional(),
  requiredOutputs: z.array(z.string().min(1)).default([]),
  forbiddenBehaviors: z.array(z.string().min(1)).default([]),
  expectedChangedFiles: z.array(z.string().min(1)).default([]),
  maxErrorEvents: z.number().int().nonnegative().default(0),
  maxTotalMs: z.number().int().positive().optional(),
  maxCostUsd: z.number().nonnegative().optional()
}).strict()

export const ReplayTaskSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
  prompt: z.string().min(1),
  tags: z.array(z.string().min(1)).default([]),
  workspace: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
  reasoningEffort: TurnReasoningEffortSchema.optional(),
  timeoutMs: z.number().int().positive().optional(),
  expect: ReplayExpectationSchema.default(() => ReplayExpectationSchema.parse({}))
}).strict()

export const ReplaySuiteSchema = z.object({
  version: z.literal(1),
  name: z.string().min(1),
  sameThread: z.boolean().optional(),
  defaults: z.object({
    model: z.string().min(1).optional(),
    providerId: z.string().min(1).optional(),
    reasoningEffort: TurnReasoningEffortSchema.optional(),
    timeoutMs: z.number().int().positive().default(300_000)
  }).strict().default(() => ({ timeoutMs: 300_000 })),
  tasks: z.array(ReplayTaskSchema).min(1).max(100)
}).strict().superRefine((suite, context) => {
  const ids = new Set<string>()
  suite.tasks.forEach((task, index) => {
    if (ids.has(task.id)) {
      context.addIssue({
        code: 'custom',
        path: ['tasks', index, 'id'],
        message: `duplicate replay task id: ${task.id}`
      })
    }
    ids.add(task.id)
  })
})

export type ReplaySuite = z.infer<typeof ReplaySuiteSchema>
export type ReplayTask = z.infer<typeof ReplayTaskSchema>

export type ObservedReplayEvent = {
  event: RuntimeEventValue
  receivedAtMs: number
  elapsedMs: number
}

export type ReplayRunMetrics = PipelineRunTiming & Partial<ReturnType<typeof handoffSummary>> & {
  context?: ReplayContext
  costObserved?: boolean
  usageObserved?: boolean
  cacheObserved?: boolean
  observedTargets?: ReplayTarget[]
  routeConfirmed?: boolean
  routeSwitches?: number
  partitionPairs?: number
  partitionChanges?: number
  ttftMs: number | null
  totalMs: number
  assistantChars: number
  eventCount: number
  errorEvents: number
  toolCalls: number
  toolDurationMs: number | null
  toolSamplesMs?: number[]
  toolDurationP95Ms: number | null
  sseDelayP50Ms: number | null
  sseDelayP95Ms: number | null
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cacheHitTokens: number | null
  cacheMissTokens: number | null
  cacheHitRate: number | null
  cacheableTokenHitRate: number | null
  totalInputTokenHitRate: number | null
  costUsd: number
  peakRssBytes: number | null
  rssBytes?: number
  heapUsedBytes?: number
}

export type ReplayRunResult = {
  id: string
  taskId: string
  iteration: number
  tags: string[]
  /** Effective model used for this run, including task/suite overrides. */
  model?: string
  threadId?: string
  turnId?: string
  status: 'passed' | 'failed' | 'timeout' | 'error'
  failureReasons: string[]
  metrics: ReplayRunMetrics
  quality?: ReplayQualityResult
  error?: string
}

export type ReplayQualityDimension = {
  dimension: 'files' | 'forbidden' | 'outputs' | 'cost'
  score: number
  weight: number
  detail: string
}

export type ReplayQualityResult = {
  outputCoverage?: { missing: number; required: number }
  score: number
  passed: boolean
  violations: string[]
  breakdown: ReplayQualityDimension[]
}

export type ReplayReportSummary = PipelineSummary & {
  runCount: number
  costRunCount?: number
  usageRunCount?: number
  cacheRunCount?: number
  toolSampleCount?: number
  partitionPairs?: number
  partitionChanges?: number
  qualitySampleCount?: number
  qualityScoreMean?: number | null
  passed: number
  failed: number
  timedOut: number
  errors: number
  successRate: number
  ttftP50Ms: number | null
  ttftP95Ms: number | null
  totalP50Ms: number | null
  totalP95Ms: number | null
  toolDurationP95Ms: number | null
  sseDelayP95Ms: number | null
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cacheHitRate: number | null
  cacheableTokenHitRate: number | null
  totalInputTokenHitRate: number | null
  costUsd: number
  peakRssBytes: number | null
}

export type ReplayComparison = ReplaySummaryComparison & {
  baselineGeneratedAt: string
  model?: string
  policy: ReplayComparisonThresholds
  modelComparisons: ReplayModelComparison[]
  taskComparisons?: Array<{ taskId: string; before: ReplayReportSummary; after: ReplayReportSummary }>
}

export type ReplayModelComparison = Omit<ReplaySummaryComparison, 'peakRssBytesDelta'> & {
  model?: string
  baselineModels: string[]
  runCount: number
  policy: ReplayComparisonThresholds
}

export type ReplaySummaryComparison = {
  successRateDelta: number
  ttftP50MsDelta: number | null
  ttftP95MsDelta: number | null
  totalP50MsDelta: number | null
  totalP95MsDelta: number | null
  toolDurationP95MsDelta: number | null
  toolToNextRequestP50MsDelta: number | null
  toolToNextRequestP95MsDelta: number | null
  sseDelayP95MsDelta: number | null
  promptTokensDelta: number | null
  cacheHitRateDelta: number | null
  costUsdDelta: number | null
  peakRssBytesDelta: number | null
  regressions: string[]
}

export const ReplayComparisonThresholdFieldSchemas = {
  maxSuccessRateDrop: z.number().min(0).max(1),
  maxTtftRelativeIncrease: z.number().nonnegative(),
  maxTtftAbsoluteIncreaseMs: z.number().nonnegative(),
  maxTotalRelativeIncrease: z.number().nonnegative(),
  maxTotalAbsoluteIncreaseMs: z.number().nonnegative(),
  maxToolToNextRequestRelativeIncrease: z.number().nonnegative().optional(),
  maxToolToNextRequestAbsoluteIncreaseMs: z.number().nonnegative().optional(),
  maxCacheHitRateDrop: z.number().min(0).max(1),
  maxCostRelativeIncrease: z.number().nonnegative(),
  maxCostAbsoluteIncreaseUsd: z.number().nonnegative().optional(),
  maxPromptTokensRelativeIncrease: z.number().nonnegative().optional(),
  maxPromptTokensAbsoluteIncrease: z.number().int().nonnegative().optional(),
  maxPeakRssRelativeIncrease: z.number().nonnegative().optional(),
  maxPeakRssAbsoluteIncreaseBytes: z.number().int().nonnegative().optional()
}

export const ReplayComparisonThresholdsSchema = z.object({
  ...ReplayComparisonThresholdFieldSchemas,
  maxSuccessRateDrop: ReplayComparisonThresholdFieldSchemas.maxSuccessRateDrop.default(0),
  maxTtftRelativeIncrease: ReplayComparisonThresholdFieldSchemas.maxTtftRelativeIncrease.default(0.2),
  maxTtftAbsoluteIncreaseMs: ReplayComparisonThresholdFieldSchemas.maxTtftAbsoluteIncreaseMs.default(300),
  maxTotalRelativeIncrease: ReplayComparisonThresholdFieldSchemas.maxTotalRelativeIncrease.default(0.2),
  maxTotalAbsoluteIncreaseMs: ReplayComparisonThresholdFieldSchemas.maxTotalAbsoluteIncreaseMs.default(500),
  maxCacheHitRateDrop: ReplayComparisonThresholdFieldSchemas.maxCacheHitRateDrop.default(0.05),
  maxCostRelativeIncrease: ReplayComparisonThresholdFieldSchemas.maxCostRelativeIncrease.default(0.1)
}).strict()

export const ReplayComparisonThresholdOverridesSchema = z
  .object(ReplayComparisonThresholdFieldSchemas)
  .omit({
    maxPeakRssRelativeIncrease: true,
    maxPeakRssAbsoluteIncreaseBytes: true
  })
  .partial()
  .strict()

export const ReplayComparisonPolicySchema = z.object({
  defaults: ReplayComparisonThresholdsSchema.default(() => ReplayComparisonThresholdsSchema.parse({})),
  models: z.record(z.string().min(1), ReplayComparisonThresholdOverridesSchema).default({}),
  strictTaskCoverage: z.boolean().optional(),
  requireModelEvidence: z.boolean().optional(),
  allowModelChange: z.boolean().default(false)
}).strict()

export type ReplayComparisonThresholds = z.infer<typeof ReplayComparisonThresholdsSchema>
export type ReplayComparisonPolicy = z.infer<typeof ReplayComparisonPolicySchema>

export const ReplayBudgetSchema = z.object({
  minSuccessRate: z.number().min(0).max(1).optional(),
  maxTtftP95Ms: z.number().nonnegative().optional(),
  maxTotalP95Ms: z.number().nonnegative().optional(),
  maxToolDurationP95Ms: z.number().nonnegative().optional(),
  maxToolToNextRequestP95Ms: z.number().nonnegative().optional(),
  maxSseDelayP95Ms: z.number().nonnegative().optional(),
  maxPromptTokens: z.number().int().nonnegative().optional(),
  maxTotalTokens: z.number().int().nonnegative().optional(),
  minCacheHitRate: z.number().min(0).max(1).optional(),
  minCacheableTokenHitRate: z.number().min(0).max(1).optional(),
  minTotalInputTokenHitRate: z.number().min(0).max(1).optional(),
  maxCostUsd: z.number().nonnegative().optional(),
  maxPeakRssBytes: z.number().int().nonnegative().optional()
}).strict()

export type ReplayBudget = z.infer<typeof ReplayBudgetSchema>

export type ReplayBudgetViolation = {
  metric: string
  actual: number | null
  limit: number
  message: string
}

export type ReplayBudgetEvaluation = {
  passed: boolean
  violations: ReplayBudgetViolation[]
}

export type ReplayReport = {
  version: 1
  generatedAt: string
  suite: {
    name: string
    taskCount: number
    repeat: number
    concurrency?: number
    keepThreads?: boolean
    sameThread?: boolean
    definitionHash?: string
    tag?: string
  }
  runtime: {
    baseUrl: string
    model?: string
    startedAt: string
    pid?: number
  }
  summary: ReplayReportSummary
  runs: ReplayRunResult[]
  comparison?: ReplayComparison
  budget?: ReplayBudgetEvaluation
}

export type RunReplaySuiteOptions = {
  baseUrl: string
  token?: string
  workspace: string
  repeat?: number
  concurrency?: number
  tag?: string
  keepThreads?: boolean
  fetchImpl?: typeof fetch
  onProgress?: (completed: number, total: number, run: ReplayRunResult) => void
}

export type ReplayHttpClient = {
  getRuntimeInfo(): Promise<RuntimeInfoValue>
  createThread(body: Record<string, unknown>): Promise<{ id: string }>
  startTurn(threadId: string, body: Record<string, unknown>): Promise<{ turnId: string }>
  openEvents(threadId: string, signal: AbortSignal, since?: number): Promise<Response>
  interruptTurn(threadId: string, turnId: string): Promise<void>
  deleteThread(threadId: string): Promise<void>
}

export async function runReplaySuite(
  suiteInput: unknown,
  options: RunReplaySuiteOptions
): Promise<ReplayReport> {
  const suite = ReplaySuiteSchema.parse(suiteInput)
  const repeat = clampInteger(options.repeat ?? 1, 1, 20)
  const concurrency = clampInteger(options.concurrency ?? 1, 1, 8)
  const baseUrl = options.baseUrl.replace(/\/$/, '')
  const client = createReplayHttpClient(baseUrl, options.token, options.fetchImpl ?? fetch)
  const selectedTasks = options.tag
    ? suite.tasks.filter((task) => task.tags.includes(options.tag!))
    : suite.tasks
  if (selectedTasks.length === 0) {
    throw new Error(`replay suite has no tasks tagged "${options.tag}"`)
  }
  if (suite.sameThread) {
    if (concurrency !== 1 || selectedTasks.length !== suite.tasks.length) {
      throw new Error('sameThread requires concurrency 1 and the complete ordered task list')
    }
    const targets = selectedTasks.map(task => JSON.stringify([resolve(options.workspace, task.workspace ?? '.'),
      task.model ?? suite.defaults.model, task.providerId ?? suite.defaults.providerId]))
    if (new Set(targets).size !== 1) throw new Error('sameThread requires one workspace, model and provider')
  }
  const runtime = await client.getRuntimeInfo()
  const iterations = Array.from({ length: repeat }, (_, index) => index + 1)
  const jobs = suite.sameThread
    ? iterations.flatMap(iteration => selectedTasks.map(task => ({ task, iteration })))
    : selectedTasks.flatMap(task => iterations.map(iteration => ({ task, iteration })))
  const runs = new Array<ReplayRunResult>(jobs.length)
  let cursor = 0
  let completed = 0
  const worker = async (): Promise<void> => {
    // A session owns the thread for exactly one ordered pass, even if a
    // callback fails. An ordinary replay still creates one thread per task.
    while (cursor < jobs.length) {
      const session = suite.sameThread ? new ReplaySession() : undefined
      try {
        for (let i = 0; i < (session ? selectedTasks.length : 1); i++) {
          const jobIndex = cursor++
          const { task, iteration } = jobs[jobIndex]!
          const run = session?.failed
            ? errorReplayRun(`${task.id}#${iteration}`, task, iteration, 'prior session step failed')
            : await runReplayTask({ suite, task, iteration, runtime, client, session,
              workspace: options.workspace, keepThread: options.keepThreads === true })
          if (session && run.status !== 'passed') session.failed = true
          runs[jobIndex] = run
          completed += 1
          options.onProgress?.(completed, jobs.length, run)
        }
      } finally {
        if (session?.threadId && !options.keepThreads) await client.deleteThread(session.threadId)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()))
  const report: ReplayReport = {
    version: 1,
    generatedAt: new Date().toISOString(),
    suite: {
      name: suite.name,
      taskCount: selectedTasks.length,
      ...(suite.sameThread ? { sameThread: true } : {}),
      repeat,
      concurrency,
      keepThreads: options.keepThreads === true,
      definitionHash: replaySuiteDefinitionHash(suite, selectedTasks),
      ...(options.tag ? { tag: options.tag } : {})
    },
    runtime: {
      baseUrl,
      ...(runtime.model ? { model: runtime.model } : {}),
      startedAt: runtime.startedAt,
      ...(runtime.pid ? { pid: runtime.pid } : {})
    },
    summary: summarizeReplayRuns(runs),
    runs
  }
  return report
}

export async function runReplayTask(input: {
  suite: ReplaySuite
  task: ReplayTask
  iteration: number
  runtime: RuntimeInfoValue
  client: ReplayHttpClient
  workspace: string
  keepThread: boolean
  session?: ReplaySession
}): Promise<ReplayRunResult> {
  const { suite, task, iteration, runtime, client, session } = input
  const runId = `${task.id}#${iteration}`
  const model = task.model ?? suite.defaults.model ?? runtime.model
  if (!model) return errorReplayRun(runId, task, iteration, 'runtime did not report a default model')
  const workspace = resolve(input.workspace, task.workspace ?? '.')
  let threadId: string | undefined
  let turnId: string | undefined
  let shouldInterrupt = false
  try {
    threadId = session?.threadId ?? (await client.createThread({
      title: `[replay] ${runId}`,
      titleAuto: false,
      workspace,
      model,
      ...(task.providerId ?? suite.defaults.providerId
        ? { providerId: task.providerId ?? suite.defaults.providerId }
        : {}),
      mode: 'agent',
      approvalPolicy: 'auto',
      sandboxMode: 'read-only'
    })).id
    if (session) session.threadId = threadId
    const startedAt = performance.now()
    const turn = await client.startTurn(threadId, {
      prompt: task.prompt,
      clientSurface: 'api',
      reasoningEffort: task.reasoningEffort ?? suite.defaults.reasoningEffort ?? 'off',
      approvalPolicy: 'auto',
      sandboxMode: 'read-only',
      disableUserInput: true
    })
    turnId = turn.turnId
    const timeoutMs = task.timeoutMs ?? suite.defaults.timeoutMs
    const collected = await collectReplayEvents({
      client,
      threadId,
      turnId,
      startedAt,
      since: session?.seq,
      timeoutMs
    })
    shouldInterrupt = collected.timedOut || !hasTerminalTurnEvent(collected.events, turnId)
    session?.rebaseUsage(collected.events)
    const after = await client.getRuntimeInfo().catch(() => undefined)
    if (session && after && after.instanceId !== runtime.instanceId) throw new Error('runtime restarted during session')
    const memory = after?.memoryUsage
    const metrics = summarizeReplayEvents(collected.events, collected.elapsedMs, memory?.peakRssBytes)
    if (memory) {
      metrics.rssBytes = memory.rssBytes
      metrics.heapUsedBytes = memory.heapUsedBytes
    }
    const quality = evaluateReplayQuality(task, metrics, collected.events)
    const failureReasons = [
      ...replayExpectationFailures(task, collected.timedOut, metrics, collected.events),
      ...quality.violations
    ]
    return {
      id: runId,
      taskId: task.id,
      iteration,
      tags: task.tags,
      model,
      threadId,
      turnId,
      status: collected.timedOut ? 'timeout' : failureReasons.length > 0 ? 'failed' : 'passed',
      failureReasons,
      metrics,
      quality
    }
  } catch (error) {
    shouldInterrupt = turnId !== undefined
    return {
      ...errorReplayRun(runId, task, iteration, errorMessage(error), model),
      ...(threadId ? { threadId } : {}),
      ...(turnId ? { turnId } : {})
    }
  } finally {
    if (threadId && turnId && shouldInterrupt) {
      await client.interruptTurn(threadId, turnId).catch(() => undefined)
    }
    if (threadId && !session && !input.keepThread) {
      await client.deleteThread(threadId).catch(() => undefined)
    }
  }
}

export async function collectReplayEvents(input: {
  client: ReplayHttpClient
  threadId: string
  turnId: string
  startedAt: number
  since?: number
  timeoutMs: number
}): Promise<{ events: ObservedReplayEvent[]; elapsedMs: number; timedOut: boolean }> {
  const controller = new AbortController()
  let timedOut = false
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
    // Some custom transports ignore abort. Cancel the outstanding read too.
    void reader?.cancel().catch(() => {})
  }, input.timeoutMs)
  timer.unref?.()
  const observed: ObservedReplayEvent[] = []
  try {
    const response = await input.client.openEvents(input.threadId, controller.signal, input.since)
    if (!response.body) throw new Error('runtime SSE response has no body')
    reader = response.body.getReader()
    controller.signal.throwIfAborted()
    const decoder = new TextDecoder()
    const sse = new SseMessageDecoder()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      for (const message of sse.push(decoder.decode(chunk.value, { stream: true }))) {
        const parsed = parseRuntimeSseMessage(message)
        // A mirrored child turn must not supply the answer, usage, or terminal
        // event of the replayed parent. Keep thread-level usage without turnId.
        if (!parsed || parsed.seq <= (input.since ?? 0) || parsed.child || parsed.threadId !== input.threadId || (parsed.turnId && parsed.turnId !== input.turnId)) continue
        const receivedAtMs = Date.now()
        observed.push({
          event: parsed,
          receivedAtMs,
          elapsedMs: Math.max(0, performance.now() - input.startedAt)
        })
        if (parsed.turnId === input.turnId && isTerminalTurnEvent(parsed.kind)) {
          controller.abort()
          return {
            events: observed,
            elapsedMs: Math.max(0, performance.now() - input.startedAt),
            timedOut: false
          }
        }
      }
    }
    return {
      events: observed,
      elapsedMs: Math.max(0, performance.now() - input.startedAt),
      timedOut
    }
  } catch (error) {
    if (!timedOut && !controller.signal.aborted) throw error
    return {
      events: observed,
      elapsedMs: Math.max(0, performance.now() - input.startedAt),
      timedOut
    }
  } finally {
    clearTimeout(timer)
    controller.abort()
    if (reader) {
      // Custom fetch transports can ignore AbortSignal. Release the read
      // lock without waiting on untrusted upstream cancellation callbacks.
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}

export function summarizeReplayEvents(
  observed: ObservedReplayEvent[],
  elapsedMs: number,
  peakRssBytes?: number
): ReplayRunMetrics {
  // The SSE reader already isolates the parent; in-memory callers may also
  // pass a raw bus snapshot with mirrored child events.
  if (observed.some(record => record.event.child)) observed = observed.filter(record => !record.event.child)
  const firstText = observed.find(({ event }) =>
    (event.kind === 'assistant_text_delta' || event.kind === 'item_created' || event.kind === 'item_completed') &&
    event.item.kind === 'assistant_text' &&
    event.item.text.length > 0
  )
  const assistantTextByItem = new Map<string, string>()
  const toolStarted = new Map<string, number>()
  const toolDurations: number[] = []
  const toolCallIds = new Set<string>()
  const sseDelays: number[] = []
  let errorEvents = 0
  let usage: UsageSnapshot | undefined
  for (const record of observed) {
    const eventTime = Date.parse(record.event.timestamp)
    if (Number.isFinite(eventTime)) sseDelays.push(Math.max(0, record.receivedAtMs - eventTime))
    if (record.event.kind === 'error' || record.event.kind === 'turn_failed') errorEvents += 1
    if (record.event.kind === 'usage') usage = record.event.usage
    if ('item' in record.event && record.event.item.kind === 'assistant_text') {
      const itemId = record.event.item.id
      if (record.event.kind === 'assistant_text_delta') {
        assistantTextByItem.set(itemId, `${assistantTextByItem.get(itemId) ?? ''}${record.event.item.text}`)
      } else {
        assistantTextByItem.set(itemId, record.event.item.text)
      }
    }
    const { event } = record
    if (!('item' in event) || !('callId' in event.item)) continue
    const key = JSON.stringify([event.threadId, event.turnId, event.item.callId])
    // A pending tool declaration is not execution. Native Kun updates the
    // tool item to running, whereas other harnesses send explicit starts.
    if (event.kind === 'tool_call_started' || (event.kind === 'item_updated' &&
        event.item.kind === 'tool_call' && event.item.status === 'running')) {
      if (!toolStarted.has(key) && Number.isFinite(eventTime)) toolStarted.set(key, eventTime)
      toolCallIds.add(key)
    }
    if (isToolFinish(event)) {
      const started = toolStarted.get(key)
      if (started !== undefined && eventTime >= started) toolDurations.push(eventTime - started)
      toolStarted.delete(key)
      toolCallIds.add(key)
    }
  }
  const pipeline = pipelineTiming(observed)
  const assistantChars = [...assistantTextByItem.values()].reduce((total, text) => total + text.length, 0)
  const evidence = replayEvidence(observed)
  const hit = evidence.cacheObserved ? usage?.cacheHitTokens : undefined
  const miss = evidence.cacheObserved ? usage?.cacheMissTokens : undefined
  const cacheRate = hit !== undefined && miss !== undefined && hit + miss > 0 ? hit / (hit + miss) : null
  return {
    ttftMs: firstText ? roundMetric(firstText.elapsedMs) : null,
    totalMs: roundMetric(elapsedMs),
    assistantChars,
    eventCount: observed.length,
    errorEvents,
    toolCalls: toolCallIds.size,
    toolSamplesMs: toolDurations,
    toolDurationMs: toolDurations.length === toolCallIds.size ? toolDurations.reduce(sum, 0) : null,
    toolDurationP95Ms: percentile(toolDurations, 0.95),
    ...pipeline,
    ...evidence,
    context: replayContext(observed),
    ...handoffSummary(pipeline.toolToNextRequestSamplesMs),
    sseDelayP50Ms: percentile(sseDelays, 0.5),
    sseDelayP95Ms: percentile(sseDelays, 0.95),
    promptTokens: usage?.promptTokens ?? 0,
    completionTokens: usage?.completionTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
    cacheHitTokens: hit ?? null,
    cacheMissTokens: miss ?? null,
    cacheHitRate: cacheRate,
    cacheableTokenHitRate: pipeline.modelRounds ? cacheRate : usage?.cacheableTokenHitRate ?? null,
    totalInputTokenHitRate: pipeline.modelRounds
      ? hit !== undefined && usage?.promptTokens ? hit / usage.promptTokens : null
      : usage?.totalInputTokenHitRate ?? null,
    costUsd: usage?.costUsd ?? 0,
    peakRssBytes: peakRssBytes ?? null
  }
}

export function summarizeReplayRuns(runs: ReplayRunResult[]): ReplayReportSummary {
  const ttft = compactNumbers(runs.map((run) => run.metrics.ttftMs))
  const total = runs.filter(run => run.status !== 'error').map(run => run.metrics.totalMs)
  const toolSamples = runs.flatMap(run => run.metrics.toolSamplesMs ?? [])
  const toolP95 = runs.every(run => run.metrics.toolSamplesMs || run.metrics.toolDurationP95Ms == null)
    ? toolSamples : compactNumbers(runs.map(run => run.metrics.toolDurationP95Ms))
  const sseP95 = compactNumbers(runs.map((run) => run.metrics.sseDelayP95Ms))
  const cacheRunCount = runs.filter(run => hasCache(run.metrics)).length
  const completeCache = cacheRunCount === runs.length && cacheRunCount > 0
  const hitTokens = compactNumbers(runs.map((run) => run.metrics.cacheHitTokens)).reduce(sum, 0)
  const missTokens = compactNumbers(runs.map((run) => run.metrics.cacheMissTokens)).reduce(sum, 0)
  const cacheableRates = compactNumbers(runs.map((run) => run.metrics.cacheableTokenHitRate))
  const totalInputRates = compactNumbers(runs.map((run) => run.metrics.totalInputTokenHitRate))
  const scores = compactNumbers(runs.map(qualityScore))
  const passed = runs.filter((run) => run.status === 'passed').length
  return {
    runCount: runs.length,
    toolSampleCount: toolSamples.length,
    cacheRunCount,
    partitionPairs: runs.reduce((count, run) => count + (run.metrics.partitionPairs ?? 0), 0),
    partitionChanges: runs.reduce((count, run) => count + (run.metrics.partitionChanges ?? 0), 0),
    costRunCount: runs.filter(run => run.metrics.costObserved ?? (run.metrics.costUsd > 0)).length,
    usageRunCount: runs.filter(run => hasUsage(run.metrics)).length,
    qualitySampleCount: scores.length,
    qualityScoreMean: average(scores),
    passed,
    failed: runs.filter((run) => run.status === 'failed').length,
    timedOut: runs.filter((run) => run.status === 'timeout').length,
    errors: runs.filter((run) => run.status === 'error').length,
    successRate: runs.length > 0 ? passed / runs.length : 0,
    ttftP50Ms: percentile(ttft, 0.5),
    ttftP95Ms: percentile(ttft, 0.95),
    totalP50Ms: percentile(total, 0.5),
    totalP95Ms: percentile(total, 0.95),
    toolDurationP95Ms: percentile(toolP95, 0.95),
    ...pipelineSummary(runs.map(run => run.metrics)),
    sseDelayP95Ms: percentile(sseP95, 0.95),
    promptTokens: runs.reduce((totalValue, run) => totalValue + run.metrics.promptTokens, 0),
    completionTokens: runs.reduce((totalValue, run) => totalValue + run.metrics.completionTokens, 0),
    totalTokens: runs.reduce((totalValue, run) => totalValue + run.metrics.totalTokens, 0),
    cacheHitRate: completeCache && hitTokens + missTokens > 0 ? hitTokens / (hitTokens + missTokens) : null,
    cacheableTokenHitRate: completeCache && cacheableRates.length === runs.length ? average(cacheableRates) : null,
    totalInputTokenHitRate: completeCache && totalInputRates.length === runs.length ? average(totalInputRates) : null,
    costUsd: runs.reduce((totalValue, run) => totalValue + run.metrics.costUsd, 0),
    peakRssBytes: maxNullable(compactNumbers(runs.map((run) => run.metrics.peakRssBytes)))
  }
}
