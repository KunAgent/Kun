import { describe, expect, it } from 'vitest'

import type { RuntimeEvent } from '../src/contracts/events.js'
import { emptyUsageSnapshot } from '../src/contracts/usage.js'
import { replayRuntimeEvents } from '../src/domain/runtime-event-reducer.js'

const timestamp = '2026-06-03T10:00:00.000Z'

function baseEvent(overrides: Partial<RuntimeEvent> & Pick<RuntimeEvent, 'kind'>): RuntimeEvent {
  return {
    seq: overrides.seq ?? 1,
    timestamp: overrides.timestamp ?? timestamp,
    threadId: overrides.threadId ?? 'thread-1',
    ...overrides
  } as RuntimeEvent
}

describe('runtime event reducer', () => {
  it('replays thread, turn, and streaming text item state', () => {
    const events: RuntimeEvent[] = [
      baseEvent({
        kind: 'thread_created',
        seq: 1,
        title: 'Session'
      }),
      baseEvent({
        kind: 'turn_started',
        seq: 2,
        turnId: 'turn-1',
        approvalPolicy: 'on-request',
        sandboxMode: 'workspace-write',
        approvalReviewer: 'agent'
      }),
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 3,
        turnId: 'turn-1',
        itemId: 'item-1',
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'running',
          createdAt: timestamp,
          kind: 'assistant_text',
          text: 'Hel'
        }
      }),
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 4,
        turnId: 'turn-1',
        itemId: 'item-1',
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'completed',
          createdAt: timestamp,
          finishedAt: timestamp,
          kind: 'assistant_text',
          text: 'lo'
        }
      }),
      baseEvent({
        kind: 'turn_completed',
        seq: 5,
        turnId: 'turn-1'
      })
    ]

    const projection = replayRuntimeEvents(events)

    expect(projection.title).toBe('Session')
    expect(projection.lastSeq).toBe(5)
    expect(projection.turns).toEqual([
      expect.objectContaining({
        id: 'turn-1',
        status: 'completed',
        approvalPolicy: 'on-request',
        sandboxMode: 'workspace-write',
        approvalReviewer: 'agent',
        itemIds: ['item-1']
      })
    ])
    expect(projection.items).toEqual([
      expect.objectContaining({
        id: 'item-1',
        kind: 'assistant_text',
        text: 'Hello',
        status: 'completed'
      })
    ])
  })

  it('projects compactions and accumulates cache savings from usage events', () => {
    const usage = emptyUsageSnapshot()
    usage.promptTokens = 10
    usage.completionTokens = 2
    usage.totalTokens = 12
    usage.cacheSavingsUsd = 0.01
    usage.cacheSavingsCny = 0.07
    usage.tokenEconomySavingsTokens = 2048
    usage.tokenEconomySavingsUsd = 0.0009
    usage.tokenEconomySavingsCny = 0.0063

    const projection = replayRuntimeEvents([
      baseEvent({
        kind: 'usage',
        seq: 1,
        usage
      }),
      baseEvent({
        kind: 'compaction_completed',
        seq: 2,
        turnId: 'turn-1',
        itemId: 'compact-1',
        summary: 'Kept the core instructions.',
        replacedTokens: 200,
        pinnedConstraints: ['Active Skill: test']
      })
    ])

    expect(projection.usage.totalTokens).toBe(12)
    expect(projection.usage.cacheSavingsUsd).toBeCloseTo(0.01)
    expect(projection.usage.cacheSavingsCny).toBeCloseTo(0.07)
    expect(projection.usage.tokenEconomySavingsTokens).toBe(2048)
    expect(projection.usage.tokenEconomySavingsUsd).toBeCloseTo(0.0009)
    expect(projection.usage.tokenEconomySavingsCny).toBeCloseTo(0.0063)
    expect(projection.compactions).toEqual([
      expect.objectContaining({
        itemId: 'compact-1',
        replacedTokens: 200,
        pinnedConstraints: ['Active Skill: test']
      })
    ])
    expect(projection.items).toEqual([
      expect.objectContaining({
        id: 'compact-1',
        kind: 'compaction',
        summary: 'Kept the core instructions.',
        replacedTokens: 200
      })
    ])
  })

  it('keeps child run lifecycle separate from the parent turn', () => {
    const projection = replayRuntimeEvents([
      baseEvent({
        kind: 'turn_started',
        seq: 1,
        turnId: 'parent-turn'
      }),
      baseEvent({
        kind: 'turn_started',
        seq: 2,
        turnId: 'child-turn',
        child: {
          parentThreadId: 'thread-1',
          parentTurnId: 'parent-turn',
          childId: 'child-1',
          childLabel: 'analysis',
          childStatus: 'running',
          childSeq: 1
        }
      }),
      baseEvent({
        kind: 'turn_completed',
        seq: 3,
        turnId: 'child-turn',
        child: {
          parentThreadId: 'thread-1',
          parentTurnId: 'parent-turn',
          childId: 'child-1',
          childLabel: 'analysis',
          childStatus: 'completed',
          childSeq: 2
        }
      })
    ])

    expect(projection.turns).toEqual([
      expect.objectContaining({
        id: 'parent-turn',
        status: 'running'
      })
    ])
    expect(projection.childRuns).toEqual([
      expect.objectContaining({
        childId: 'child-1',
        label: 'analysis',
        status: 'completed',
        seq: 2
      })
    ])
  })

  it('records tool catalog drift and error items', () => {
    const projection = replayRuntimeEvents([
      baseEvent({
        kind: 'tool_catalog_changed',
        seq: 1,
        fingerprint: 'fp-2',
        toolCount: 2,
        toolNames: ['read', 'edit'],
        message: 'Catalog changed'
      }),
      baseEvent({
        kind: 'error',
        seq: 2,
        turnId: 'turn-1',
        itemId: 'error-1',
        message: 'Budget limit reached',
        code: 'budget_limited',
        details: { spent: 2, budget: 1 },
        severity: 'error'
      })
    ])

    expect(projection.toolCatalog).toEqual({
      fingerprint: 'fp-2',
      toolCount: 2,
      toolNames: ['read', 'edit'],
      message: 'Catalog changed'
    })
    expect(projection.errors).toEqual([
      expect.objectContaining({
        seq: 2,
        turnId: 'turn-1',
        itemId: 'error-1',
        message: 'Budget limit reached',
        code: 'budget_limited',
        details: { spent: 2, budget: 1 },
        severity: 'error'
      })
    ])
    expect(projection.items).toEqual([
      expect.objectContaining({
        id: 'error-1',
        kind: 'error',
        status: 'failed',
        message: 'Budget limit reached',
        code: 'budget_limited',
        details: { spent: 2, budget: 1 },
        severity: 'error'
      })
    ])
  })

  it('replays automatic review lifecycle as non-actionable audit state', () => {
    const action = {
      version: 1 as const,
      kind: 'command' as const,
      toolName: 'bash',
      providerKind: 'built-in' as const,
      toolKind: 'command_execution' as const,
      effects: {
        network: false,
        externalWrite: false,
        processExecution: true,
        guiAutomation: false
      },
      arguments: { command: 'npm test' },
      workspace: '/workspace',
      cwd: '/workspace',
      targets: [{ kind: 'command' as const, value: 'npm test' }],
      reason: 'workspace command requires approval'
    }
    const projection = replayRuntimeEvents([
      baseEvent({
        kind: 'approval_review_started',
        seq: 1,
        turnId: 'turn-1',
        reviewId: 'review-1',
        approvalId: 'approval-1',
        toolName: 'bash',
        reviewer: 'agent',
        status: 'in-progress',
        summary: 'Review command action bash',
        action
      }),
      baseEvent({
        kind: 'approval_review_completed',
        seq: 2,
        timestamp: '2026-06-03T10:00:01.000Z',
        turnId: 'turn-1',
        reviewId: 'review-1',
        approvalId: 'approval-1',
        toolName: 'bash',
        reviewer: 'agent',
        status: 'denied',
        summary: 'Review command action bash',
        decision: 'deny',
        riskLevel: 'high',
        rationale: 'The command is broader than the request.'
      }),
      baseEvent({
        kind: 'approval_resolved',
        seq: 3,
        timestamp: '2026-06-03T10:00:01.001Z',
        turnId: 'turn-1',
        approvalId: 'approval-1',
        toolName: 'bash',
        status: 'denied',
        approvalReviewer: 'agent',
        decisionSource: 'agent',
        summary: 'Review command action bash',
        reason: 'The command is broader than the request.',
        action
      })
    ])

    expect(projection.approvalReviews).toEqual([{
      reviewId: 'review-1',
      approvalId: 'approval-1',
      turnId: 'turn-1',
      toolName: 'bash',
      reviewer: 'agent',
      status: 'denied',
      summary: 'Review command action bash',
      action,
      decision: 'deny',
      riskLevel: 'high',
      rationale: 'The command is broader than the request.',
      startedAt: timestamp,
      finishedAt: '2026-06-03T10:00:01.000Z'
    }])
    expect(projection.items).toEqual([
      expect.objectContaining({
        kind: 'approval',
        approvalId: 'approval-1',
        status: 'denied',
        approvalReviewer: 'agent',
        decisionSource: 'agent',
        reason: 'The command is broader than the request.'
      })
    ])
  })

  it('does not concatenate full-text delta redelivery into Answer×N', () => {
    const answer = '任务完成总结：已写入报告。'
    const events: RuntimeEvent[] = [
      baseEvent({
        kind: 'turn_started',
        seq: 1,
        turnId: 'turn-1',
        approvalPolicy: 'on-request',
        sandboxMode: 'workspace-write',
        approvalReviewer: 'agent'
      }),
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 2,
        turnId: 'turn-1',
        itemId: 'item-1',
        deltaOffset: 0,
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'running',
          createdAt: timestamp,
          kind: 'assistant_text',
          text: answer
        }
      }),
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 3,
        turnId: 'turn-1',
        itemId: 'item-1',
        deltaOffset: answer.length,
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'running',
          createdAt: timestamp,
          kind: 'assistant_text',
          text: answer
        }
      }),
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 4,
        turnId: 'turn-1',
        itemId: 'item-1',
        deltaOffset: answer.length,
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'completed',
          createdAt: timestamp,
          finishedAt: timestamp,
          kind: 'assistant_text',
          text: answer
        }
      })
    ]

    const projection = replayRuntimeEvents(events)
    expect(projection.items).toEqual([
      expect.objectContaining({
        id: 'item-1',
        kind: 'assistant_text',
        text: answer
      })
    ])
  })

  it('extends cumulative assistant snapshots instead of appending the full body', () => {
    const events: RuntimeEvent[] = [
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 1,
        turnId: 'turn-1',
        itemId: 'item-1',
        deltaOffset: 0,
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'running',
          createdAt: timestamp,
          kind: 'assistant_text',
          text: 'Hello'
        }
      }),
      baseEvent({
        kind: 'assistant_text_delta',
        seq: 2,
        turnId: 'turn-1',
        itemId: 'item-1',
        deltaOffset: 5,
        item: {
          id: 'item-1',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'running',
          createdAt: timestamp,
          kind: 'assistant_text',
          text: 'Hello world'
        }
      })
    ]

    const projection = replayRuntimeEvents(events)
    expect(projection.items).toEqual([
      expect.objectContaining({
        id: 'item-1',
        text: 'Hello world'
      })
    ])
  })

  it('preserves incremental offset-bearing tokens that repeat an earlier prefix', () => {
    const chunks = ['#', '#', '#', ' Summary\n', '- ', 'First\n', '- ', 'Second']
    let offset = 0
    const events: RuntimeEvent[] = chunks.map((text, index) => {
      const event = baseEvent({
        kind: 'assistant_text_delta',
        seq: index + 1,
        turnId: 'turn-1',
        itemId: 'item-md',
        deltaOffset: offset,
        item: {
          id: 'item-md',
          turnId: 'turn-1',
          threadId: 'thread-1',
          role: 'assistant',
          status: 'running',
          createdAt: timestamp,
          kind: 'assistant_text',
          text
        }
      })
      offset += text.length
      return event
    })

    const projection = replayRuntimeEvents(events)
    expect(projection.items).toEqual([
      expect.objectContaining({
        id: 'item-md',
        text: '### Summary\n- First\n- Second'
      })
    ])
  })
})
