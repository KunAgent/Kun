import { canonicalMemoryHash } from './memory-record-normalizer.js'
import { bindGmailThreadDataProtection } from '../gmail/thread-data-state.js'
import { createHash } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { UserMessageSource } from '../contracts/items.js'
import type { ThreadRecord } from '../contracts/threads.js'
import { emptyUsageSnapshot } from '../contracts/usage.js'
import type { ModelClient, ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import { UsageService } from '../services/usage-service.js'
import {
  MEMORY_DISTILLATION_MAX_INPUT_CHARS,
  MEMORY_DISTILLATION_MAX_OUTPUT_TOKENS,
  MemoryDistillationCoordinator,
  sanitizeMemoryDistillationDiagnostic
} from './memory-distillation-coordinator.js'
import { MemoryDistillationPendingStore } from './memory-distillation-pending-store.js'
import { FileMemoryStore } from './memory-store.js'

const now = '2026-09-03T01:00:00.000Z'
const workspace = join(tmpdir(), 'kun-memory-distillation-workspace')
const normalizedWorkspace = process.platform === 'win32'
  ? resolve(workspace).toLowerCase()
  : resolve(workspace)

describe('MemoryDistillationCoordinator', () => {
  it('does not queue or memorize Gmail-derived conversation content', async () => {
    const harness = await createHarness({ prompt: 'Summarize a private email', assistant: 'Private email summary' })
    bindGmailThreadDataProtection(harness.threads, {
      captureModelSharingFence: () => () => undefined,
      hasGoogleData: async (id) => id === 'thread:thread_1', markGoogleData: async () => {},
      status: async () => ({ configured: true, connected: true, reconnectRequired: false, scopes: [], allowModelSharing: true })
    })
    expect(await harness.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(harness.requests).toEqual([])
    expect(await harness.pending.list()).toEqual([])
    expect(await harness.memory.list({ all: true })).toEqual([])
  })
  it('uses the configured memory Agent rather than the Code turn, still requiring review', async () => {
    const target = { kind: 'harness', harnessId: 'claude-code', model: 'claude-sonnet',
      accountId: 'writing', reasoningEffort: 'medium' } as const
    const requests: ModelRequest[] = []
    const harnessClient = vi.fn(async (): Promise<ModelClient> => ({
      provider: target.harnessId, model: target.model,
      async *stream(request) {
        requests.push(request)
        yield { kind: 'assistant_text_delta', text: extraction({}) }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }))
    const harness = await createHarness({ extraction: { memoryExtraction: {
      settings: () => ({ mode: 'custom', primary: target }), harnessClient, assertProviderRevision: vi.fn()
    } } })
    const pending = await harness.coordinator.distill('thread_1', 'turn_1')
    expect(harness.requests).toEqual([])
    expect(harnessClient).toHaveBeenCalledWith(target, expect.any(AbortSignal))
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ providerId: 'harness:claude-code', model: target.model,
      accountId: 'writing', reasoningEffort: 'medium', tools: [], privateModelUtility: true })
    expect(pending).toHaveLength(1)
    expect(await harness.memory.list({ all: true })).toEqual([])
  })
  it('extracts after a completed non-empty turn without writing before approval', async () => {
    const harness = await createHarness()
    const pending = await harness.coordinator.distill('thread_1', 'turn_1')

    expect(pending).toHaveLength(1)
    expect(await harness.memory.list({ all: true })).toHaveLength(0)
    expect(harness.requests).toHaveLength(1)
    expect(harness.requests[0]).toMatchObject({
      model: 'turn-model',
      providerId: 'provider-a',
      accountId: 'account-a',
      tools: [],
      stream: false,
      maxTokens: MEMORY_DISTILLATION_MAX_OUTPUT_TOKENS,
      temperature: 0,
      topP: 1,
      responseFormat: 'json_object',
      reasoningEffort: 'off'
    })
    expect(harness.requests[0]!.history[0]?.kind).toBe('user_message')
    expect((harness.requests[0]!.history[0] as { text: string }).text.length)
      .toBeLessThanOrEqual(MEMORY_DISTILLATION_MAX_INPUT_CHARS)
    expect(pending[0]).toMatchObject({
      target: { scope: 'workspace', workspace },
      proposedAction: { action: 'create' },
      status: 'pending'
    })
    const sourceTrust = pending[0]!.candidate.sources.map((source) => source.trust)
    expect(sourceTrust).toHaveLength(2)
    expect(sourceTrust).toEqual(expect.arrayContaining(['inferred', 'explicit-user']))
  })

  it('keeps extracted candidates when post-turn usage persistence is fenced', async () => {
    const usage = new UsageService()
    const events = {
      record: vi.fn(async () => {
        throw Object.assign(new Error('turn mutation fence is stale'), {
          code: 'stale_turn_fence'
        })
      })
    } as unknown as RuntimeEventRecorder
    const harness = await createHarness({ includeUsage: true, usage, events })

    const pending = await harness.coordinator.distill('thread_1', 'turn_1')

    expect(pending).toHaveLength(1)
    expect(usage.forThread('thread_1').totalTokens).toBe(100)
    expect(events.record).toHaveBeenCalledOnce()
    expect(harness.diagnostics).toEqual([
      'memory distillation usage persistence failed: turn mutation fence is stale'
    ])
  })

  it('writes an authority-reference Memory only after allow and replays idempotently', async () => {
    const harness = await createHarness()
    const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
    const allowed = await harness.coordinator.decide(
      pending!.id,
      { decision: 'allow' },
      workspace
    )
    expect(allowed.status).toBe('allowed')
    const records = await harness.memory.list({ all: true })
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: `mem_distilled_${pending!.fingerprint.slice(0, 20)}`,
      scope: 'workspace',
      workspace: normalizedWorkspace,
      authority: 'reference',
      sourceThreadId: 'thread_1',
      sourceTurnId: 'turn_1'
    })
    expect(records[0]!.sources).toHaveLength(2)

    expect(await harness.coordinator.distill('thread_1', 'turn_1')).toHaveLength(1)
    expect(harness.requests).toHaveLength(1)
    await expect(harness.coordinator.decide(
      pending!.id,
      { decision: 'allow' },
      workspace
    )).rejects.toThrow(/already allowed/u)
    expect(await harness.memory.list({ all: true })).toHaveLength(1)
  })

  it('keeps deny, timeout, and withdrawal terminal with zero writes', async () => {
    for (const terminal of ['deny', 'withdraw'] as const) {
      const harness = await createHarness()
      const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
      const result = await harness.coordinator.decide(
        pending!.id,
        { decision: terminal },
        workspace
      )
      expect(result.status).toBe(terminal === 'deny' ? 'denied' : 'withdrawn')
      expect(await harness.memory.list({ all: true })).toHaveLength(0)
    }
    const timed = await createHarness()
    const [pending] = await timed.coordinator.distill('thread_1', 'turn_1')
    expect((await timed.coordinator.markTimedOut(pending!.id)).status).toBe('timed-out')
    expect(await timed.memory.list({ all: true })).toHaveLength(0)
  })

  it('does not extract failed, aborted, empty, opted-out, or deleted turns', async () => {
    for (const input of [
      { status: 'failed' as const },
      { status: 'aborted' as const },
      { status: 'completed' as const, prompt: '' },
      { status: 'completed' as const, assistant: '' }
    ]) {
      const harness = await createHarness(input)
      expect(await harness.coordinator.distill('thread_1', 'turn_1')).toEqual([])
      expect(harness.requests).toHaveLength(0)
    }
    const disabled = await createHarness({ enabled: false })
    disabled.coordinator.schedule({ threadId: 'thread_1', turnId: 'turn_1', status: 'completed' })
    await vi.waitFor(() => expect(disabled.requests).toHaveLength(0))

    const deleted = await createHarness({ missingThread: true })
    expect(await deleted.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(deleted.requests).toHaveLength(0)
  })

  it.each([
    'background_shell',
    'background_subagent',
    'graph_runtime',
    'subagent_resume',
    'design_continuation'
  ] satisfies UserMessageSource[])('does not extract internal %s turns', async (messageSource) => {
    const harness = await createHarness({ messageSource })
    expect(await harness.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(harness.requests).toHaveLength(0)
    expect(await harness.pending.list({ workspace })).toEqual([])
  })

  it('keeps identical evidence independently auditable across turns', async () => {
    const first = await createHarness({ turnId: 'turn_1' })
    const second = await createHarness({ turnId: 'turn_2' })
    const [firstCandidate] = await first.coordinator.distill('thread_1', 'turn_1')
    const [secondCandidate] = await second.coordinator.distill('thread_1', 'turn_2')

    expect(firstCandidate!.candidate.sources.map((source) => source.contentHash))
      .toEqual(secondCandidate!.candidate.sources.map((source) => source.contentHash))
    expect(firstCandidate!.candidate.sources.map((source) => source.id))
      .not.toEqual(secondCandidate!.candidate.sources.map((source) => source.id))
  })

  it('schedules only completed turns and never propagates background failures', async () => {
    const harness = await createHarness({ output: '{invalid' })
    expect(harness.coordinator.schedule({
      threadId: 'thread_1',
      turnId: 'turn_1',
      status: 'failed'
    })).toBeUndefined()
    expect(harness.coordinator.schedule({
      threadId: 'thread_1',
      turnId: 'turn_1',
      status: 'aborted'
    })).toBeUndefined()
    expect(harness.coordinator.schedule({
      threadId: 'thread_1',
      turnId: 'turn_1',
      status: 'completed'
    })).toBeUndefined()
    await vi.waitFor(() => expect(harness.requests).toHaveLength(1))
    await vi.waitFor(() => expect(harness.diagnostics).toHaveLength(1))
  })

  it('aborts tracked extraction and accepts no new work during shutdown', async () => {
    const harness = await createHarness({ timeout: true, timeoutMs: 60_000 })
    harness.coordinator.schedule({
      threadId: 'thread_1',
      turnId: 'turn_1',
      status: 'completed'
    })
    await vi.waitFor(() => expect(harness.requests).toHaveLength(1))

    await harness.coordinator.shutdown()
    expect(harness.requests[0]?.abortSignal.aborted).toBe(true)
    expect(harness.diagnostics[0]).toContain('shutting down')

    harness.coordinator.schedule({
      threadId: 'thread_1',
      turnId: 'turn_1',
      status: 'completed'
    })
    expect(harness.requests).toHaveLength(1)
  })

  it('bounds extractor time and records a sanitized terminal failure', async () => {
    const harness = await createHarness({ timeout: true })
    expect(await harness.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(harness.diagnostics[0]).toContain('timed out')
    expect(await harness.memory.list({ all: true })).toHaveLength(0)
  })

  it('routes a candidate whose only defect is an invalid comparison relation to pending review', async () => {
    const harness = await createHarness({
      output: extraction({ comparisons: [{ memoryId: 'existing', relation: 'related' }] })
    })
    await harness.memory.createWithId('existing', {
      content: 'The user prefers long release notes.',
      scope: 'workspace',
      workspace
    })
    const pending = await harness.coordinator.distill('thread_1', 'turn_1')
    // The salvaged candidate waits for review as a plain create; its
    // quarantined comparison never takes effect on the existing memory.
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ proposedAction: { action: 'create' }, status: 'pending' })
    const records = await harness.memory.list({ all: true })
    expect(records).toHaveLength(1)
    expect(records[0]?.content).toBe('The user prefers long release notes.')
    expect(harness.diagnostics.some((message) =>
      message.includes('salvaged 1 extraction candidate(s)') && message.includes('invalid comparison'))).toBe(true)
  })

  it('does not claim a low-confidence salvaged candidate reached pending review', async () => {
    const harness = await createHarness({
      output: extraction({ confidence: '1%', comparisons: [{ memoryId: 'existing', relation: 'related' }] })
    })
    expect(await harness.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(await harness.memory.list({ all: true })).toHaveLength(0)
    expect(harness.diagnostics.some((message) =>
      message.includes('salvaged 1 extraction candidate(s)') &&
      message.includes('decision checks still apply'))).toBe(true)
    expect(harness.diagnostics.some((message) => message.includes('routed'))).toBe(false)
  })

  it('keeps invalid comparison text out of pending records and diagnostics', async () => {
    const secret = 'example-secret'
    const harness = await createHarness({
      output: extraction({ comparisons: [{ memoryId: 'existing', relation: `password=${secret}` }] })
    })
    const pending = await harness.coordinator.distill('thread_1', 'turn_1')
    expect(pending).toHaveLength(1)
    expect(harness.diagnostics.some((message) => message.includes('invalid comparison'))).toBe(true)
    expect(JSON.stringify([pending, harness.diagnostics])).not.toContain(secret)
  })

  it('rejects invalid output and cross-scope comparison targets without writes', async () => {
    const invalid = await createHarness({ output: '{not-json' })
    expect(await invalid.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(await invalid.memory.list({ all: true })).toHaveLength(0)

    const forgedCandidate = JSON.parse(extraction()) as {
      candidates: Array<Record<string, unknown>>
    }
    forgedCandidate.candidates[0]!.observedAt = now
    const forged = await createHarness({ output: JSON.stringify(forgedCandidate) })
    expect(await forged.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(await forged.memory.list({ all: true })).toHaveLength(0)

    const unknownSource = await createHarness({
      output: extraction({ sourceIds: ['src_unknown'] })
    })
    expect(await unknownSource.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(await unknownSource.memory.list({ all: true })).toHaveLength(0)

    const crossScope = await createHarness({
      output: extraction({ comparisons: [{ memoryId: 'outside', relation: 'update' }] })
    })
    await crossScope.memory.createWithId('outside', {
      content: 'The user prefers concise release notes.',
      scope: 'user'
    })
    expect(await crossScope.coordinator.distill('thread_1', 'turn_1')).toEqual([])
    expect(await crossScope.memory.list({ all: true })).toHaveLength(1)
  })

  it('never opens an approval for transient or low-confidence extraction', async () => {
    for (const candidate of [
      { durability: 'transient', confidence: 0.9 },
      { durability: 'durable', confidence: 0.2 }
    ] as const) {
      const harness = await createHarness({
        output: extraction({
          durability: candidate.durability,
          confidence: candidate.confidence
        })
      })
      expect(await harness.coordinator.distill('thread_1', 'turn_1')).toEqual([])
      expect(await harness.memory.list({ all: true })).toHaveLength(0)
    }
  })

  it('binds approval versions to canonical records when retrieval truncates content', async () => {
    const harness = await createHarness({
      output: extraction({ comparisons: [{ memoryId: 'existing', relation: 'update' }] })
    })
    const original = await harness.memory.createWithId('existing', {
      content: 'The user prefers long release notes with detailed background and migration instructions.',
      scope: 'workspace', workspace
    })
    const retrieve = harness.memory.retrieve.bind(harness.memory)
    vi.spyOn(harness.memory, 'retrieve').mockImplementation(async (input) =>
      (await retrieve(input)).map((record) => ({ ...record, content: record.content.slice(0, 25) }))
    )
    const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
    expect(pending?.proposedAction).toMatchObject({
      action: 'update', targetFingerprint: canonicalMemoryHash(original)
    })
    await expect(harness.coordinator.decide(pending!.id, { decision: 'allow' }, workspace))
      .resolves.toMatchObject({ status: 'allowed' })
  })

  it('applies update and supersede actions while preserving candidate sources', async () => {
    for (const action of ['update', 'supersede'] as const) {
      const harness = await createHarness({
        output: extraction({ comparisons: [{ memoryId: 'existing', relation: action }] })
      })
      await harness.memory.createWithId('existing', {
        content: 'The user prefers long release notes.',
        scope: 'workspace',
        workspace,
        sources: [{
          id: 'old-source',
          kind: 'user',
          excerpt: 'Long notes.',
          trust: 'explicit-user'
        }]
      })
      const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
      expect(pending?.proposedAction.action).toBe(action)
      await harness.coordinator.decide(pending!.id, { decision: 'allow' }, workspace)
      const records = await harness.memory.list({ all: true })
      const current = action === 'update'
        ? records.find((record) => record.id === 'existing')
        : records.find((record) => record.supersedes === 'existing')
      expect(current?.content).toBe('The user prefers concise release notes.')
      if (action === 'update') {
        expect(current?.sources.map((source) => source.id)).toContain('old-source')
      }
      expect(current?.sources.map((source) => source.trust))
        .toEqual(expect.arrayContaining(['explicit-user', 'inferred']))
      expect(current?.authority).toBe('reference')
    }
  })

  it('fails closed when an approved target changed after extraction', async () => {
    let clock = '2026-09-03T01:00:00.000Z'
    const harness = await createHarness({
      nowIso: () => clock,
      output: extraction({ comparisons: [{ memoryId: 'existing', relation: 'update' }] })
    })
    await harness.memory.createWithId('existing', {
      content: 'The user prefers long release notes.',
      scope: 'workspace',
      workspace
    })
    const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
    clock = '2026-09-03T02:00:00.000Z'
    await harness.memory.update('existing', { tags: ['changed-elsewhere'] }, { workspace })

    await expect(harness.coordinator.decide(
      pending!.id,
      { decision: 'allow' },
      workspace
    )).rejects.toThrow(/changed after extraction/u)
    expect((await harness.pending.get(pending!.id))?.status).toBe('conflicted')
    expect((await harness.memory.list({ workspace }))[0]?.content)
      .toBe('The user prefers long release notes.')
  })

  it('fails closed when an equivalent Memory appears before approval', async () => {
    const harness = await createHarness()
    const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
    await harness.memory.createWithId('created-elsewhere', {
      content: 'The user prefers concise release notes.',
      scope: 'workspace',
      workspace
    })

    await expect(harness.coordinator.decide(
      pending!.id,
      { decision: 'allow' },
      workspace
    )).rejects.toThrow(/equivalent active Memory/u)
    expect((await harness.pending.get(pending!.id))?.status).toBe('conflicted')
    expect(await harness.memory.list({ workspace })).toHaveLength(1)
  })

  it('reconciles a Memory write that completed before the apply receipt was committed', async () => {
    const harness = await createHarness()
    const [pending] = await harness.coordinator.distill('thread_1', 'turn_1')
    const commitDistillation = harness.memory.commitDistillation.bind(harness.memory)
    let failAfterWrite = true
    harness.memory.commitDistillation = async (candidate) => {
      const record = await commitDistillation(candidate)
      if (failAfterWrite) {
        failAfterWrite = false
        throw new Error('simulated crash after canonical write')
      }
      return record
    }

    await expect(harness.coordinator.decide(
      pending!.id,
      { decision: 'allow' },
      workspace
    )).rejects.toThrow(/simulated crash/u)
    expect((await harness.pending.get(pending!.id))?.status).toBe('applying')
    expect(await harness.memory.list({ workspace })).toHaveLength(1)

    await harness.coordinator.ready()
    expect((await harness.pending.get(pending!.id))?.status).toBe('allowed')
    expect(await harness.memory.list({ workspace })).toHaveLength(1)
  })

  it('sanitizes paths and credentials while retaining useful ABI context', () => {
    expect(sanitizeMemoryDistillationDiagnostic(
      'failed C:\\Users\\Alice\\memory.db token=supersecret Node ABI 148 on win32 x64'
    )).toBe('failed [path] token=[redacted] Node ABI 148 on win32 x64')
    expect(sanitizeMemoryDistillationDiagnostic(
      'failed /home/alice/memory.db and file:///Users/alice/db'
    )).toBe('failed [path] and [path]')
  })
})

async function createHarness(options: {
  extraction?: import('./memory-extraction-model.js').MemoryModelDependencies
  status?: 'completed' | 'failed' | 'aborted'
  prompt?: string
  assistant?: string
  output?: string
  enabled?: boolean
  timeout?: boolean
  timeoutMs?: number
  messageSource?: UserMessageSource
  turnId?: string
  nowIso?: () => string
  includeUsage?: boolean
  usage?: UsageService
  events?: RuntimeEventRecorder
  missingThread?: boolean
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'kun-memory-distillation-'))
  const nowIso = options.nowIso ?? (() => now)
  const memory = new FileMemoryStore({
    rootDir: join(dataDir, 'memory'),
    config: {
      enabled: true,
      scopes: ['user', 'workspace', 'project'],
      maxInjectedRecords: 8,
      distillation: { enabled: false },
      directives: { enabled: true, maxRecords: 20, maxCharacters: 4_000 },
    },
    nowIso
  })
  const requests: ModelRequest[] = []
  const model: ModelClient = {
    provider: 'test',
    model: 'test',
    async *stream(request) {
      requests.push(request)
      if (options.timeout) {
        await new Promise<void>((resolve, reject) => {
          request.abortSignal.addEventListener('abort', () => reject(request.abortSignal.reason), {
            once: true
          })
        })
      }
      yield {
        kind: 'assistant_text_delta',
        text: options.output ?? extraction({ turnId: options.turnId })
      } satisfies ModelStreamChunk
      if (options.includeUsage) {
        yield {
          kind: 'usage',
          usage: {
            ...emptyUsageSnapshot(),
            promptTokens: 80,
            completionTokens: 20,
            totalTokens: 100,
            turns: 1
          }
        } satisfies ModelStreamChunk
      }
      yield { kind: 'completed', stopReason: 'stop' } satisfies ModelStreamChunk
    }
  }
  const thread = makeThread(options)
  const threads = {
    get: async () => options.missingThread ? null : thread
  } as unknown as ThreadStore
  const pending = new MemoryDistillationPendingStore({ dataDir, nowIso })
  const diagnostics: string[] = []
  const coordinator = new MemoryDistillationCoordinator({
    extraction: options.extraction,
    threads,
    model,
    pending,
    memoryStore: () => memory,
    enabled: () => options.enabled !== false,
    nowIso,
    ...(options.usage ? { usage: options.usage } : {}),
    ...(options.events ? { events: options.events } : {}),
    ...(options.timeout ? { timeoutMs: options.timeoutMs ?? 5 } : {}),
    onDiagnostic: ({ message }) => diagnostics.push(message)
  })
  return { coordinator, memory, pending, requests, diagnostics, threads }
}

function makeThread(options: {
  status?: 'completed' | 'failed' | 'aborted'
  prompt?: string
  assistant?: string
  messageSource?: UserMessageSource
  turnId?: string
}): ThreadRecord {
  const turnId = options.turnId ?? 'turn_1'
  return {
    id: 'thread_1',
    title: 'Test',
    workspace,
    model: 'thread-fallback',
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    turns: [{
      id: turnId,
      threadId: 'thread_1',
      status: options.status ?? 'completed',
      ...(options.messageSource ? { messageSource: options.messageSource } : {}),
      prompt: options.prompt ?? 'I prefer concise release notes.',
      model: 'old-model',
      actingModelRoute: {
        model: 'turn-model',
        providerId: 'provider-a',
        accountId: 'account-a'
      },
      createdAt: now,
      finishedAt: now,
      steering: [],
      activeSkillIds: [],
      injectedMemoryIds: [],
      injectedMemorySummaries: [],
      injectedDirectiveIds: [],
      injectedDirectiveSummaries: [],
      injectedInstructionSources: [],
      orchestration: 'direct',
      attachmentIds: [],
      items: [{
        id: 'assistant_1',
        threadId: 'thread_1',
        turnId,
        role: 'assistant',
        status: 'completed',
        kind: 'assistant_text',
        text: options.assistant ?? 'Understood. I will keep release notes concise.',
        createdAt: now,
        finishedAt: now
      }]
    }]
  } as unknown as ThreadRecord
}

function extraction(overrides: {
  comparisons?: Array<{ memoryId: string; relation: string }>
  durability?: 'durable' | 'transient'
  confidence?: number | string
  sourceIds?: string[]
  turnId?: string
} = {}): string {
  return JSON.stringify({
    candidates: [{
      content: 'The user prefers concise release notes.',
      type: 'preference',
      confidence: overrides.confidence ?? 0.9,
      importance: 0.7,
      tags: ['release'],
      sourceIds: overrides.sourceIds ?? [
        sourceId('user', 'I prefer concise release notes.', 'thread_1', overrides.turnId),
        sourceId(
          'inference',
          'Understood. I will keep release notes concise.',
          'thread_1',
          overrides.turnId
        )
      ],
      durability: overrides.durability ?? 'durable',
      comparisons: overrides.comparisons ?? []
    }]
  })
}

function sourceId(
  kind: 'user' | 'inference',
  text: string,
  threadId = 'thread_1',
  turnId = 'turn_1'
): string {
  const contentHash = createHash('sha256').update(text, 'utf8').digest('hex')
  const identityHash = createHash('sha256')
    .update([threadId, turnId, kind, contentHash].join('\0'), 'utf8')
    .digest('hex')
  return `src_${identityHash.slice(0, 24)}`
}
