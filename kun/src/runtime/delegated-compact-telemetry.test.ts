import { describe, expect, it, vi } from 'vitest'
import type { RuntimeEventDraft } from '../services/runtime-event-recorder.js'
import type { HarnessTurnSink } from '../session/harness-session.js'
import { CodexEventMapper } from './codex/codex-event-mapper.js'
import { CODEX_NOTIFICATIONS } from './codex/codex-protocol.js'
import { CodexSession } from './codex/codex-session.js'
import { PiEventMapper } from './pi/pi-event-mapper.js'
import { PI_EVENTS } from './pi/pi-protocol.js'
import { PiSession } from './pi/pi-session.js'
import { SdkEventMapper } from './agent-sdk/sdk-event-mapper.js'
import { composeSdkTurnText } from './agent-sdk/sdk-context-assembler.js'

function collectSink() {
  const drafts: RuntimeEventDraft[] = []
  const sink: HarnessTurnSink = {
    emit: async (items) => { drafts.push(...items) },
    requestApproval: async () => ({ decision: 'cancel' }),
    requestUserInput: async () => ({ answers: {} }),
    diagnostic: () => {}
  }
  return { drafts, sink }
}

const baseTurnInput = (userText: string) => ({
  instructionBlocks: [],
  userText,
  images: [],
  attachmentPaths: [],
  fileReferences: [],
  workspacePath: '/tmp/w',
  model: 'test-model',
  kunPermissionMode: 'ask-for-approval' as const,
  approvalPolicy: 'auto'
})

describe('Codex, Pi, and Claude Code native compact, commands, and telemetry', () => {
  it('maps Codex thread/compacted and runs threadCompactStart on resumed /compact', async () => {
    const mapper = new CodexEventMapper({ threadId: 't1', turnId: 'turn_1', codexThreadId: 'cx_1', model: 'gpt-5' })
    expect(mapper.mapNotification(CODEX_NOTIFICATIONS.threadCompacted, { threadId: 'cx_1', summary: 'Folded history' })).toEqual([
      { kind: 'compaction_completed', threadId: 't1', turnId: 'turn_1', auto: true, summary: 'Folded history' }
    ])

    const handlers = new Map<string, Set<(method: string, params: unknown) => void>>()
    const client = {
      process: { exit: new Promise(() => {}) },
      onNotification: (method: string, fn: (m: string, p: unknown) => void) => {
        const set = handlers.get(method) ?? new Set()
        set.add(fn)
        handlers.set(method, set)
        return () => set.delete(fn)
      },
      turnStart: vi.fn(),
      threadCompactStart: vi.fn(async (threadId: string) => {
        for (const fn of handlers.get(CODEX_NOTIFICATIONS.threadTokenUsageUpdated) ?? []) {
          fn(CODEX_NOTIFICATIONS.threadTokenUsageUpdated, {
            threadId,
            tokenUsage: { last: { inputTokens: 12_000, outputTokens: 200, totalTokens: 12_200 }, modelContextWindow: 256_000 }
          })
        }
        for (const fn of handlers.get(CODEX_NOTIFICATIONS.threadCompacted) ?? []) {
          fn(CODEX_NOTIFICATIONS.threadCompacted, { threadId })
        }
      })
    }
    const session = new CodexSession(
      client as never,
      'cx_1',
      { threadId: 't1', turnId: 'turn_2', workspacePath: '/tmp/w', harnessId: 'codex', items: [], preparation: { resumed: true } as never, signal: new AbortController().signal },
      { register: () => () => {} }
    )
    const { drafts, sink } = collectSink()
    const result = await session.runTurn(baseTurnInput('/compact'), sink, new AbortController().signal)
    expect(result).toEqual({ status: 'completed' })
    expect(client.threadCompactStart).toHaveBeenCalledWith('cx_1')
    expect(client.turnStart).not.toHaveBeenCalled()
    expect(drafts.map((d) => d.kind)).toEqual(['compaction_started', 'context_snapshot', 'compaction_completed'])
  })

  it('maps Pi compaction events, runs client.compact() on /compact, and emits context_snapshot via getSessionStats', async () => {
    const mapper = new PiEventMapper({ threadId: 't1', turnId: 'turn_1', model: 'pi-model' })
    expect(mapper.mapEvent({ type: PI_EVENTS.autoCompactionStart, reason: 'threshold' })).toEqual([
      { kind: 'compaction_started', threadId: 't1', turnId: 'turn_1', auto: true, summary: 'threshold' }
    ])
    expect(mapper.mapEvent({ type: PI_EVENTS.autoCompactionEnd, result: { summary: 'Done', tokensBefore: 180_000, tokensAfter: 40_000 } })).toEqual([
      { kind: 'compaction_completed', threadId: 't1', turnId: 'turn_1', auto: true, summary: 'Done', replacedTokens: 140_000, contextEstimate: 40_000 }
    ])

    const handlers = new Map<string, Set<(e: Record<string, unknown>) => void>>()
    const client = {
      process: { exit: new Promise(() => {}) },
      onEvent: (type: string, fn: (e: Record<string, unknown>) => void) => {
        const set = handlers.get(type) ?? new Set()
        set.add(fn)
        handlers.set(type, set)
        return () => set.delete(fn)
      },
      prompt: vi.fn(async () => {
        queueMicrotask(() => { for (const fn of handlers.get(PI_EVENTS.agentSettled) ?? []) fn({ type: PI_EVENTS.agentSettled }) })
        return 'started'
      }),
      compact: vi.fn(async () => {}),
      getSessionStats: vi.fn(async () => ({ contextUsage: { tokens: 32_000, contextWindow: 200_000, percent: 16 } }))
    }
    const session = new PiSession(
      client as never,
      'pi_1',
      { threadId: 't1', turnId: 'turn_2', workspacePath: '/tmp/w', harnessId: 'pi', items: [], preparation: { resumed: true } as never, signal: new AbortController().signal }
    )
    const compactSink = collectSink()
    expect(await session.runTurn(baseTurnInput('/compact'), compactSink.sink, new AbortController().signal)).toEqual({ status: 'completed' })
    expect(client.compact).toHaveBeenCalledOnce()
    expect(client.prompt).not.toHaveBeenCalled()
    expect(compactSink.drafts.map((d) => d.kind)).toEqual(['compaction_started', 'compaction_completed', 'context_snapshot'])

    const normalSink = collectSink()
    expect(await session.runTurn(baseTurnInput('hello'), normalSink.sink, new AbortController().signal)).toEqual({ status: 'completed' })
    expect(normalSink.drafts).toEqual([expect.objectContaining({ kind: 'context_snapshot', estimatedInputTokens: 32_000, contextWindowTokens: 200_000 })])
  })

  it('maps Claude Agent SDK slash_commands and compact_boundary and preserves instructionDigest on exact slash prompts', () => {
    const mapper = new SdkEventMapper({ threadId: 't1', turnId: 'turn_1', nextId: (p) => `${p}_1` })
    const initDrafts = mapper.map({ type: 'system', subtype: 'init', session_id: 's1', slash_commands: ['compact', 'context'] })
    expect(initDrafts).toEqual([{
      kind: 'harness_session_state',
      threadId: 't1',
      turnId: 'turn_1',
      harnessId: 'claude-code',
      commands: [{ name: 'compact' }, { name: 'context' }]
    }])
    const compactDrafts = mapper.map({
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'manual', pre_tokens: 150_000, post_tokens: 25_000 }
    })
    expect(compactDrafts).toEqual([{
      kind: 'compaction_completed',
      threadId: 't1',
      turnId: 'turn_1',
      auto: false,
      replacedTokens: 125_000,
      contextEstimate: 25_000
    }])

    const prep = { synchronizedInstructionDigest: 'digest-v1', instructionDigest: undefined as string | undefined }
    const text = composeSdkTurnText({
      userText: '/compact',
      preserveExactUserPrompt: true,
      contextInstructions: ['Updated instruction'],
      sessionPreparation: prep as never
    }, true)
    expect(text).toBe('/compact')
    expect(prep.instructionDigest).toBe('digest-v1')
  })
})
