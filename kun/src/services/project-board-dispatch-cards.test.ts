import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileProjectBoardStore } from '../adapters/file/file-project-board-store.js'
import type { DispatchRecord, QuestionRecord } from '../contracts/ade.js'
import type { AgentDispatchIntent } from '../contracts/agent-dispatch-intents.js'
import type { TaskWorkspaceRecord } from '../contracts/task-workspace.js'
import type { ThreadSummary } from '../contracts/threads.js'
import {
  ensureWorkspaceDispatchSeq,
  projectDispatchBoardCards
} from './project-board-dispatch-cards.js'

const NOW = '2026-10-01T12:00:00.000Z'
let tempDir: string | undefined

beforeEach(() => {
  delete process.env.KUN_MANAGER_BASE_URL
})

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

function makeIntent(overrides: Partial<AgentDispatchIntent> & { intentId: string }): AgentDispatchIntent {
  return {
    version: 1,
    kind: 'worker',
    state: 'running',
    source: {
      threadId: 'thr_topic',
      turnId: 'turn_1',
      toolCallId: `call_${overrides.intentId}`
    },
    recommendation: {
      title: `Task ${overrides.intentId}`,
      task: 'Implement feature cleanly',
      workspace: '/repo',
      workspaceIsolation: 'worktree',
      permissionMode: 'full-access',
      effectivePermissionMode: 'full-access',
      agentSelection: 'auto',
      agentId: 'codex',
      agentName: 'Codex'
    },
    payload: {},
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  } as AgentDispatchIntent
}

describe('project-board-dispatch-cards', () => {
  it('allocates monotonic #seq numbers idempotently per dispatchIntentId', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-board-seq-'))
    const store = new FileProjectBoardStore({ dataDir: tempDir, nowIso: () => NOW })

    const first = await ensureWorkspaceDispatchSeq(store, '/repo', 'adi_a')
    expect(first).toBe(1)

    const repeat = await ensureWorkspaceDispatchSeq(store, '/repo', 'adi_a')
    expect(repeat).toBe(1)

    const second = await ensureWorkspaceDispatchSeq(store, '/repo', 'adi_b')
    expect(second).toBe(2)

    const read = await store.read('/repo')
    expect(read.document.nextTaskSeq).toBe(3)
    expect(read.document.dispatchSeqs).toEqual({ adi_a: 1, adi_b: 2 })
  })

  it('maps dispatch intents across all 4 Kanban phases and waitingOnYou states', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-board-cards-'))
    const store = new FileProjectBoardStore({ dataDir: tempDir, nowIso: () => NOW })
    const ids = [
      'adi_queued',
      'adi_countdown',
      'adi_confirm',
      'adi_running',
      'adi_question',
      'adi_unmerged',
      'adi_partial_batch',
      'adi_merged',
      'adi_failed'
    ]
    for (const id of ids) {
      await ensureWorkspaceDispatchSeq(store, '/repo', id)
    }
    const read = await store.read('/repo')

    const intents: AgentDispatchIntent[] = [
      makeIntent({ intentId: 'adi_queued', state: 'queued' }),
      makeIntent({ intentId: 'adi_countdown', state: 'countdown' }),
      makeIntent({ intentId: 'adi_confirm', state: 'pending_confirmation' }),
      makeIntent({ intentId: 'adi_running', state: 'running', target: { workerIds: ['wrk_run'] } }),
      makeIntent({ intentId: 'adi_question', state: 'running', target: { workerIds: ['wrk_q'] } }),
      makeIntent({ intentId: 'adi_unmerged', state: 'completed', target: { workerIds: ['wrk_unmerged'], dispatchIds: ['dsp_u'] } }),
      makeIntent({
        intentId: 'adi_partial_batch',
        state: 'completed',
        target: { workerIds: ['wrk_merged', 'wrk_unmerged'], dispatchIds: ['dsp_m', 'dsp_u'] }
      }),
      makeIntent({ intentId: 'adi_merged', state: 'completed', target: { workerIds: ['wrk_merged'], dispatchIds: ['dsp_m'] } }),
      makeIntent({ intentId: 'adi_failed', state: 'failed', error: 'Build exited with code 1' })
    ]

    const cards = await projectDispatchBoardCards({
      workspaceRoot: '/repo',
      threads: [{ id: 'thr_topic', title: 'Wishing well topic' } as never],
      dispatchSeqs: read.document.dispatchSeqs ?? {},
      sources: {
        dispatchIntents: { list: async () => intents },
        dispatches: {
          list: async () => [
            {
              dispatchId: 'dsp_u',
              teamId: 'thr_topic',
              workerId: 'wrk_unmerged',
              parentTurnId: 'turn_1',
              title: 'Unmerged work',
              task: 't',
              mode: 'queue',
              state: 'completed',
              outcome: 'completed',
              createdAt: NOW,
              updatedAt: NOW
            } as DispatchRecord,
            {
              dispatchId: 'dsp_m',
              teamId: 'thr_topic',
              workerId: 'wrk_merged',
              parentTurnId: 'turn_1',
              title: 'Merged work',
              task: 't',
              mode: 'queue',
              state: 'completed',
              outcome: 'completed',
              createdAt: NOW,
              updatedAt: NOW
            } as DispatchRecord
          ]
        },
        questions: {
          listOpen: async () => [{
            questionId: 'q_1',
            dispatchId: 'dsp_q',
            workerId: 'wrk_q',
            question: 'Use Redis or SQLite?',
            state: 'open',
            deadline: NOW,
            createdAt: NOW,
            updatedAt: NOW
          } as QuestionRecord]
        },
        taskWorkspaces: {
          list: () => [
            {
              workspaceId: 'tws_u',
              ownerThreadId: 'thr_topic',
              unitId: 'wrk_unmerged',
              isolation: 'worktree',
              sourceRoot: '/repo',
              repositoryRoot: '/repo',
              path: '/repo/.wt/u',
              state: 'ready',
              changedFiles: ['src/u.ts'],
              createdAt: NOW,
              updatedAt: NOW
            } as TaskWorkspaceRecord,
            {
              workspaceId: 'tws_m',
              ownerThreadId: 'thr_topic',
              unitId: 'wrk_merged',
              isolation: 'worktree',
              sourceRoot: '/repo',
              repositoryRoot: '/repo',
              path: '/repo/.wt/m',
              state: 'integrated',
              changedFiles: ['src/m.ts'],
              createdAt: NOW,
              updatedAt: NOW
            } as TaskWorkspaceRecord
          ]
        }
      }
    })

    const byIntent = new Map(cards.map((c) => [c.source.dispatchIntentId, c]))
    expect(byIntent.get('adi_queued')).toMatchObject({
      phase: 'pending',
      status: 'pending',
      source: { seq: 1, waitingOnYou: false }
    })
    expect(byIntent.get('adi_countdown')).toMatchObject({
      phase: 'pending',
      status: 'pending',
      source: { seq: 2, waitingOnYou: false }
    })
    expect(byIntent.get('adi_confirm')).toMatchObject({
      phase: 'needs_confirmation',
      source: { seq: 3, waitingOnYou: true, gateReason: 'approval' }
    })
    expect(byIntent.get('adi_running')).toMatchObject({
      phase: 'in_progress',
      status: 'in_progress',
      source: { seq: 4, waitingOnYou: false }
    })
    expect(byIntent.get('adi_question')).toMatchObject({
      phase: 'needs_confirmation',
      source: { seq: 5, waitingOnYou: true, gateReason: 'question' }
    })
    expect(byIntent.get('adi_unmerged')).toMatchObject({
      phase: 'needs_confirmation',
      source: { seq: 6, waitingOnYou: true, gateReason: 'unmerged' }
    })
    expect(byIntent.get('adi_unmerged')?.source.integrated).toBeUndefined()
    expect(byIntent.get('adi_partial_batch')).toMatchObject({
      phase: 'needs_confirmation',
      source: { seq: 7, waitingOnYou: true, gateReason: 'unmerged' }
    })
    expect(byIntent.get('adi_partial_batch')?.source.integrated).toBeUndefined()
    expect(byIntent.get('adi_merged')).toMatchObject({
      phase: 'completed',
      status: 'completed',
      source: { seq: 8, waitingOnYou: false, integrated: true }
    })
    expect(byIntent.get('adi_failed')).toMatchObject({
      phase: 'needs_confirmation',
      source: { seq: 9, waitingOnYou: true, gateReason: 'failed' }
    })
  })

  it('bounds team reads and skips only records that cannot match a card', async () => {
    const intents = Array.from({ length: 20 }, (_, index) => {
      const intent = makeIntent({ intentId: 'intent_' + index })
      intent.source.threadId = 'owner_' + index
      if (index === 1) intent.target = { dispatchIds: ['dispatch_1'] }
      if (index > 1) intent.target = { workerIds: ['worker_' + index] }
      return intent
    })
    let active = 0
    let peak = 0
    const dispatchReads: string[] = []
    const questionReads: string[] = []
    const workspaceReads: string[] = []
    const cards = await projectDispatchBoardCards({
      workspaceRoot: '/repo',
      threads: intents.map(intent => ({ id: intent.source.threadId } as ThreadSummary)),
      dispatchSeqs: {},
      sources: {
        dispatchIntents: { list: async () => intents },
        dispatches: { list: async id => {
          dispatchReads.push(id)
          peak = Math.max(peak, ++active)
          await Promise.resolve()
          active--
          return id === 'owner_1'
            ? [{ dispatchId: 'dispatch_1', taskKind: 'research' } as DispatchRecord]
            : []
        } },
        questions: { listOpen: async id => { questionReads.push(id); return [] } },
        taskWorkspaces: { list: filter => { workspaceReads.push(filter!.ownerThreadId!); return [] } }
      }
    })
    expect(cards.map(card => card.source.dispatchIntentId)).toEqual(intents.map(intent => intent.intentId))
    expect(cards[1].source.taskKind).toBe('research')
    expect(peak).toBeLessThanOrEqual(8)
    const owners = intents.map(intent => intent.source.threadId)
    expect(dispatchReads.sort()).toEqual(owners.slice(1).sort())
    expect(questionReads.sort()).toEqual(owners.slice(2).sort())
    expect(workspaceReads.sort()).toEqual(owners.slice(2).sort())
  })

  it('marks dispatch cards archived when a board overlay says so', async () => {
    const intents: AgentDispatchIntent[] = [
      makeIntent({ intentId: 'adi_stale', state: 'pending_confirmation' }),
      makeIntent({ intentId: 'adi_live', state: 'pending_confirmation' })
    ]
    const cards = await projectDispatchBoardCards({
      workspaceRoot: '/repo',
      threads: [{ id: 'thr_topic', title: 'Wishing well topic' } as never],
      dispatchSeqs: { adi_stale: 1, adi_live: 2 },
      dispatchOverlays: { adi_stale: { archived: true } },
      sources: { dispatchIntents: { list: async () => intents } }
    })
    const byIntent = new Map(cards.map((card) => [card.source.dispatchIntentId, card]))
    expect(byIntent.get('adi_stale')?.archived).toBe(true)
    expect(byIntent.get('adi_live')?.archived).toBe(false)
  })

  it('projects research cards into completed without unmerged gate and tracks parentSeq for implement cards', async () => {
    const intents: AgentDispatchIntent[] = [
      makeIntent({
        intentId: 'adi_research_done',
        state: 'completed',
        recommendation: {
          title: '移动端分享到话题方案调研',
          task: '调研移动端分享接入方案',
          workspace: '/repo',
          taskKind: 'research',
          artifactPath: '.kun/research/2516-mobile-share.md',
          permissionMode: 'full-access',
          effectivePermissionMode: 'full-access',
          agentSelection: 'auto',
          agentId: 'kun',
          agentName: 'Kun'
        } as AgentDispatchIntent['recommendation'],
        target: { workerIds: ['wrk_res_ok'], dispatchIds: ['dsp_res_ok'] }
      }),
      makeIntent({
        intentId: 'adi_research_dirty',
        state: 'completed',
        recommendation: {
          title: '违规改码调研单',
          task: '调研',
          workspace: '/repo',
          taskKind: 'research',
          artifactPath: '.kun/research/dirty.md',
          permissionMode: 'full-access',
          effectivePermissionMode: 'full-access',
          agentSelection: 'auto',
          agentId: 'kun',
          agentName: 'Kun'
        } as AgentDispatchIntent['recommendation'],
        target: { workerIds: ['wrk_res_dirty'], dispatchIds: ['dsp_res_dirty'] }
      }),
      makeIntent({
        intentId: 'adi_impl_followup',
        state: 'running',
        recommendation: {
          title: '实现移动端分享到话题',
          task: '按确认方案实现',
          workspace: '/repo',
          taskKind: 'implement',
          parentTaskSeq: 2516,
          permissionMode: 'full-access',
          effectivePermissionMode: 'full-access',
          agentSelection: 'auto',
          agentId: 'codex',
          agentName: 'Codex'
        } as AgentDispatchIntent['recommendation'],
        target: { workerIds: ['wrk_impl'], dispatchIds: ['dsp_impl'] }
      })
    ]

    const cards = await projectDispatchBoardCards({
      workspaceRoot: '/repo',
      threads: [{ id: 'thr_topic', title: 'Mobile share' } as never],
      dispatchSeqs: {
        adi_research_done: 2516,
        adi_research_dirty: 2517,
        adi_impl_followup: 2518
      },
      sources: {
        dispatchIntents: { list: async () => intents },
        dispatches: {
          list: async () => [
            {
              dispatchId: 'dsp_res_ok',
              teamId: 'thr_topic',
              workerId: 'wrk_res_ok',
              parentTurnId: 'turn_1',
              title: '移动端分享到话题方案调研',
              task: '调研',
              taskKind: 'research',
              artifactPath: '.kun/research/2516-mobile-share.md',
              mode: 'queue',
              state: 'completed',
              verdict: { status: 'passed', checks: [{ name: 'research-artifact-synced', status: 'passed', source: 'host' }] },
              createdAt: NOW,
              updatedAt: NOW
            } as DispatchRecord,
            {
              dispatchId: 'dsp_res_dirty',
              teamId: 'thr_topic',
              workerId: 'wrk_res_dirty',
              parentTurnId: 'turn_1',
              title: '违规改码调研单',
              task: '调研',
              taskKind: 'research',
              mode: 'queue',
              state: 'completed',
              verdict: { status: 'passed', checks: [{ name: 'research-source-clean', status: 'failed', source: 'host' }] },
              createdAt: NOW,
              updatedAt: NOW
            } as DispatchRecord
          ]
        },
        questions: { listOpen: async () => [] },
        taskWorkspaces: {
          list: () => [
            {
              workspaceId: 'tws_res_ok',
              ownerThreadId: 'thr_topic',
              unitId: 'wrk_res_ok',
              isolation: 'worktree',
              sourceRoot: '/repo',
              repositoryRoot: '/repo',
              path: '/repo/.wt/res_ok',
              state: 'ready',
              changedFiles: ['.kun/research/2516-mobile-share.md'],
              createdAt: NOW,
              updatedAt: NOW
            } as TaskWorkspaceRecord
          ]
        }
      }
    })

    const byIntent = new Map(cards.map((c) => [c.source.dispatchIntentId, c]))
    expect(byIntent.get('adi_research_done')).toMatchObject({
      category: 'research',
      phase: 'completed',
      status: 'completed',
      source: {
        seq: 2516,
        taskKind: 'research',
        artifactPath: '.kun/research/2516-mobile-share.md',
        waitingOnYou: false
      }
    })
    expect(byIntent.get('adi_research_dirty')).toMatchObject({
      category: 'research',
      phase: 'needs_confirmation',
      source: { seq: 2517, waitingOnYou: true, gateReason: 'review' }
    })
    expect(byIntent.get('adi_impl_followup')).toMatchObject({
      category: 'feature',
      phase: 'in_progress',
      source: { seq: 2518, taskKind: 'implement', parentSeq: 2516 }
    })
  })
})
