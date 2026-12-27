import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileTopicBriefStore } from '../adapters/file/file-topic-brief-store.js'
import { InMemoryThreadStore } from '../adapters/in-memory-thread-store.js'
import { executeTopicBriefUpdateTool } from '../ade/autopilot-guidance.js'
import { createAdeManagerContext } from '../ade/manager-context.js'
import { FileDispatchStore } from '../ade/dispatch-store.js'
import { FileQuestionStore } from '../ade/question-store.js'
import { FileTeamStore } from '../ade/team-store.js'
import { createThreadRecord } from '../domain/thread.js'
import { AutopilotPhaseCompactor } from './autopilot-phase-compactor.js'
import { TopicBriefService } from './topic-brief-service.js'

const NOW = '2026-10-01T00:00:00.000Z'
let tempDir: string | undefined
let seq = 0
const ids = { next: (prefix: string) => `${prefix}_${++seq}` }

beforeEach(() => {
  delete process.env.KUN_MANAGER_BASE_URL
})

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('TopicBriefService, Chief role context, and AutopilotPhaseCompactor', () => {
  it('persists TopicBrief outside transcript, blocks model from mutating autopilot, and injects Chief guidance', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-topic-brief-'))
    const threads = new InMemoryThreadStore()
    const thread = createThreadRecord({
      id: 'thr_auto',
      title: 'Autopilot topic',
      workspace: '/repo',
      model: 'deepseek-chat',
      collaboration: { enabled: true }
    })
    await threads.upsert(thread)

    const service = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      ids,
      nowIso: () => NOW
    })

    await service.patch('thr_auto', {
      autopilot: true,
      goal: 'Ship 3-phase wishing well',
      upsertWaiting: [{
        id: 'w_1',
        title: 'Choose merge strategy',
        detail: 'Apply patch or merge branch?'
      }]
    })

    // Model tool cannot toggle user-owned autopilot flag even if passed maliciously.
    await executeTopicBriefUpdateTool(service, 'thr_auto', {
      progress: 'Phase 1 & 2 complete',
      next: 'Verify Phase 3',
      autopilot: false
    } as never)

    const reloaded = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      ids,
      nowIso: () => NOW
    })
    const brief = await reloaded.get('thr_auto')
    expect(brief.autopilot).toBe(true)
    expect(brief.goal).toBe('Ship 3-phase wishing well')
    expect(brief.progress).toBe('Phase 1 & 2 complete')
    expect(brief.waitingOnYou).toHaveLength(1)

    const teams = new FileTeamStore(tempDir, () => NOW)
    const dispatches = new FileDispatchStore(tempDir, () => NOW)
    const questions = new FileQuestionStore(tempDir, () => NOW)
    const buildContext = createAdeManagerContext({
      teams: { byManager: (id) => teams.get(id) },
      dispatches,
      questions,
      harnessSummary: async () => undefined,
      topicBriefs: reloaded
    })
    const { content: systemContext } = await buildContext({ threadId: 'thr_auto' })
    expect(systemContext).toContain('You are the Chief orchestrator of this Autopilot')
    expect(systemContext).toContain('<topic_brief>')
    expect(systemContext).toContain('Ship 3-phase wishing well')

    const answered = await reloaded.answerWaiting('thr_auto', [
      { id: 'w_1', answer: 'Use apply-patch (Option B)', handled: false }
    ])
    expect(answered.resolvedItems).toHaveLength(1)
    expect(answered.brief.waitingOnYou[0]?.answeredAt).toBeTruthy()
  })

  it('auto-compacts idle Autopilot Kun threads above occupancy threshold without erasing TopicBrief', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-autopilot-compact-'))
    const threads = new InMemoryThreadStore()
    const thread = createThreadRecord({
      id: 'thr_compact',
      title: 'Long wishing well',
      workspace: '/repo',
      model: 'deepseek-chat',
      collaboration: { enabled: false }
    })
    thread.turns.push({
      id: 'turn_done',
      threadId: 'thr_compact',
      status: 'completed',
      orchestration: 'direct',
      prompt: 'Build feature',
      steering: [],
      createdAt: NOW,
      items: [],
      attachmentIds: [],
      activeSkillIds: [],
      injectedMemoryIds: [],
      injectedMemorySummaries: [],
      injectedDirectiveIds: [],
      injectedDirectiveSummaries: [],
      injectedInstructionSources: []
    })
    await threads.upsert(thread)

    const threadUpdateSpy = vi.fn(async (threadId: string, patch: { collaboration?: { enabled: boolean } }) => {
      const current = await threads.get(threadId)
      if (current && patch.collaboration) {
        await threads.upsert({ ...current, collaboration: patch.collaboration })
      }
      return current!
    })

    const topicBriefs = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      threadService: { update: threadUpdateSpy as never },
      ids,
      nowIso: () => NOW
    })
    // Simulate Autopilot having been saved while thread was running (before collaboration was enabled)
    await new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }).mutate('thr_compact', (doc) => {
      doc.autopilot = true
      doc.goal = 'Persistent goal across compaction'
      return doc
    })

    const compactSpy = vi.fn(async () => ({
      threadId: 'thr_compact',
      compactionId: 'cmp_1',
      summary: 'Compacted phase 1',
      replacedTokens: 48_000,
      compactedItems: 12
    }))

    const largeText = 'x'.repeat(220_000)
    const compactor = new AutopilotPhaseCompactor({
      topicBriefs,
      threads,
      sessionStore: {
        loadItems: async () => [
          {
            id: 'item_1',
            threadId: 'thr_compact',
            turnId: 'turn_done',
            kind: 'user_message',
            text: largeText,
            createdAt: NOW
          } as never
        ]
      },
      turns: { compact: compactSpy as never },
      contextWindowForModel: () => 80_000,
      minTokens: 40_000,
      occupancyRatio: 0.55
    })

    const compacted = await compactor.handleSettlement('thr_compact', 'turn_done', 'turn_completed')
    expect(compacted).toBe(true)
    expect(compactSpy).toHaveBeenCalledWith({
      threadId: 'thr_compact',
      request: { reason: 'autopilot-phase-wrap' },
      auto: true
    })

    const updatedThread = await threads.get('thr_compact')
    expect(updatedThread?.collaboration?.enabled).toBe(true)

    const briefAfter = await topicBriefs.get('thr_compact')
    expect(briefAfter.goal).toBe('Persistent goal across compaction')
    expect(briefAfter.compactionCount).toBe(1)
    expect(briefAfter.lastAutoCompactedTurnId).toBe('turn_done')

    // Re-running settlement for the same turnId is a no-op.
    const repeat = await compactor.handleSettlement('thr_compact', 'turn_done', 'turn_completed')
    expect(repeat).toBe(false)
    expect(compactSpy).toHaveBeenCalledTimes(1)
  })

  it('auto-stamps sourceTurnId/groupId, preserves question order, and resolves single/multi structured selections', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-topic-brief-decisions-'))
    const threads = new InMemoryThreadStore()
    await threads.upsert(createThreadRecord({
      id: 'thr_dec',
      title: 'Research decision thread',
      workspace: '/repo',
      model: 'deepseek-chat',
      collaboration: { enabled: true }
    }))

    const service = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      ids,
      nowIso: () => NOW
    })

    const toolResult = await executeTopicBriefUpdateTool(service, 'thr_dec', {
      upsertWaiting: [
        {
          id: 'q1',
          title: 'Target destination when sharing?',
          sourceTurnId: 'forged_turn',
          inputKind: 'single_select',
          taskSeq: 2516,
          options: [
            { id: 'current_topic', label: 'Share into active topic', recommended: true },
            { id: 'picker', label: 'Open topic picker every time' }
          ]
        },
        {
          id: 'q2',
          title: 'Supported content types?',
          inputKind: 'multi_select',
          taskSeq: 2516,
          options: [
            { id: 'text', label: 'Plain text & links', recommended: true },
            { id: 'image', label: 'Images', recommended: true },
            { id: 'video', label: 'Videos' }
          ]
        }
      ]
    }, { turnId: 'turn_research_summary', toolCallId: 'call_tb_1' })

    expect(toolResult.ok).toBe(true)
    const brief = await service.get('thr_dec')
    // Order preserved (q1 before q2), forged sourceTurnId overwritten by host turnId, shared groupId assigned.
    expect(brief.waitingOnYou.map((item) => item.id)).toEqual(['q1', 'q2'])
    expect(brief.waitingOnYou[0]?.sourceTurnId).toBe('turn_research_summary')
    expect(brief.waitingOnYou[0]?.groupId).toBe('grp_call_tb_1')
    expect(brief.waitingOnYou[1]?.groupId).toBe('grp_call_tb_1')

    const answered = await service.answerWaiting('thr_dec', [
      { id: 'q1', selectedOptionIds: ['current_topic', 'picker'], answer: 'Fallback to picker if none open', handled: false },
      { id: 'q2', selectedOptionIds: ['text', 'image', 'unknown_id'], handled: false }
    ])
    expect(answered.resolvedItems).toHaveLength(2)
    // single_select clamps to 1 valid option id; multi_select filters unknown option ids.
    expect(answered.resolvedItems[0]?.selectedOptionIds).toEqual(['current_topic'])
    expect(answered.resolvedItems[0]?.answer).toBe('Share into active topic — Fallback to picker if none open')
    expect(answered.resolvedItems[1]?.selectedOptionIds).toEqual(['text', 'image'])
    expect(answered.resolvedItems[1]?.answer).toBe('Plain text & links; Images')
  })

  it('resolves waiting items that match an integrated workspace', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-topic-brief-integrate-'))
    const threads = new InMemoryThreadStore()
    await threads.upsert(createThreadRecord({
      id: 'thr_ws',
      title: 'Integrate',
      workspace: '/repo',
      model: 'deepseek-chat'
    }))
    const service = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      ids,
      nowIso: () => NOW
    })
    await service.patch('thr_ws', {
      upsertWaiting: [{
        title: '主提示词与工具指导',
        detail: '请在任务工作区中审核 tws_prompt1',
        workspaceId: 'tws_prompt1'
      }]
    })
    const resolved = await service.resolveWaitingForWorkspace('thr_ws', {
      workspaceId: 'tws_prompt1',
      label: '主提示词与工具指导'
    }, 'Integrated 主提示词与工具指导')
    expect(resolved.resolvedItems).toHaveLength(1)
    expect(resolved.brief.waitingOnYou[0]?.answeredAt).toBe(NOW)
  })
})
