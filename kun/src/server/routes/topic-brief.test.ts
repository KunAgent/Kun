import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileTopicBriefStore } from '../../adapters/file/file-topic-brief-store.js'
import { InMemoryThreadStore } from '../../adapters/in-memory-thread-store.js'
import { createThreadRecord } from '../../domain/thread.js'
import { TopicBriefService } from '../../services/topic-brief-service.js'
import type { ServerRuntime } from './server-runtime.js'
import {
  answerThreadTopicBrief,
  getThreadTopicBrief,
  patchThreadTopicBrief
} from './topic-brief.js'

const NOW = '2026-10-02T00:00:00.000Z'
let tempDir: string | undefined

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('/v1/threads/:id/topic-brief routes', () => {
  it('returns 404 from metadata alone for a missing thread', async () => {
    const threadService = {
      getMetadata: vi.fn(async () => null),
      get: vi.fn(async () => { throw new Error('unexpected history read') })
    }
    const topicBriefService = { get: vi.fn(), patch: vi.fn(), answerWaiting: vi.fn() }
    const runtime = { threadService, topicBriefService } as unknown as ServerRuntime
    const url = 'http://localhost/v1/threads/thr_missing/topic-brief'
    await expect(getThreadTopicBrief(runtime, 'thr_missing')).resolves.toMatchObject({ status: 404 })
    await expect(patchThreadTopicBrief(runtime, 'thr_missing', new Request(url, { method: 'PATCH' })))
      .resolves.toMatchObject({ status: 404 })
    await expect(answerThreadTopicBrief(runtime, 'thr_missing', new Request(url, { method: 'POST' })))
      .resolves.toMatchObject({ status: 404 })
    expect(threadService.getMetadata).toHaveBeenCalledTimes(3)
    expect(threadService.get).not.toHaveBeenCalled()
    expect(topicBriefService.get).not.toHaveBeenCalled()
    expect(topicBriefService.patch).not.toHaveBeenCalled()
    expect(topicBriefService.answerWaiting).not.toHaveBeenCalled()
  })

  it('supports GET, PATCH (with 409 conflict detection), and POST answer forwarding + Chief wake-up', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-route-topic-brief-'))
    const threads = new InMemoryThreadStore()
    const thread = createThreadRecord({
      id: 'thr_1',
      title: 'Wishing well',
      workspace: '/repo',
      model: 'deepseek-chat'
    })
    await threads.upsert(thread)

    let seq = 0
    const topicBriefService = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      ids: { next: (prefix) => `${prefix}_${++seq}` },
      nowIso: () => NOW
    })

    const answerQuestion = vi.fn(async ({ questionId }: { questionId: string }) =>
      questionId === 'q_live'
        ? ({ questionId: 'q_live', state: 'answered' } as never)
        : null
    )
    const runTurn = vi.fn()
    const startTurn = vi.fn(async (
      _input: unknown,
      hooks?: { onAdmitted?: (info: { threadId: string; turnId: string }) => void }
    ) => {
      hooks?.onAdmitted?.({ threadId: 'thr_1', turnId: 'turn_wake_1' })
      return { threadId: 'thr_1', turnId: 'turn_wake_1' }
    })

    const loadHistory = vi.fn((id: string) => threads.get(id))
    const runtime = {
      topicBriefService,
      threadService: { get: loadHistory, getMetadata: (id: string) => threads.get(id) },
      turnService: { startTurn },
      runTurn,
      ade: { workerCallbacks: { answerQuestion } }
    } as unknown as ServerRuntime

    const getRes = await getThreadTopicBrief(runtime, 'thr_1')
    expect(getRes.status).toBe(200)
    expect(JSON.parse(getRes.body).brief.autopilot).toBe(false)

    const patchRes = await patchThreadTopicBrief(
      runtime,
      'thr_1',
      new Request('http://localhost/v1/threads/thr_1/topic-brief', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          autopilot: true,
          goal: 'Implement wishing well',
          upsertWaiting: [
            {
              id: 'q:q_live',
              title: 'Live worker question (#3)',
              detail: 'Use SQLite?',
              taskSeq: 3,
              questionId: 'q_live'
            },
            {
              id: 'chief_1',
              title: 'Chief decision',
              detail: 'Keep legacy API?'
            }
          ]
        })
      })
    )
    expect(patchRes.status).toBe(200)
    expect(JSON.parse(patchRes.body).brief).toMatchObject({
      autopilot: true,
      goal: 'Implement wishing well',
      revision: 1
    })

    const stalePatch = await patchThreadTopicBrief(
      runtime,
      'thr_1',
      new Request('http://localhost/v1/threads/thr_1/topic-brief', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision: 0, progress: 'stale' })
      })
    )
    expect(stalePatch.status).toBe(409)

    // Answering a live worker question resumes the worker directly without prematurely waking Chief.
    const liveWorkerRes = await answerThreadTopicBrief(
      runtime,
      'thr_1',
      new Request('http://localhost/v1/threads/thr_1/topic-brief', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          answers: [{ id: 'q:q_live', answer: 'Yes, use SQLite' }],
          wakeAgent: true
        })
      })
    )
    expect(liveWorkerRes.status).toBe(200)
    expect(JSON.parse(liveWorkerRes.body).wokeTurnId).toBeUndefined()
    expect(answerQuestion).toHaveBeenCalledWith({
      teamId: 'thr_1',
      questionId: 'q_live',
      answer: 'Yes, use SQLite',
      answeredBy: 'user'
    })
    expect(startTurn).not.toHaveBeenCalled()

    // Answering a Chief-level blocker wakes Chief immediately.
    const chiefAnswerRes = await answerThreadTopicBrief(
      runtime,
      'thr_1',
      new Request('http://localhost/v1/threads/thr_1/topic-brief', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          answers: [{ id: 'chief_1', answer: 'Drop legacy API' }],
          wakeAgent: true
        })
      })
    )
    expect(chiefAnswerRes.status).toBe(200)
    expect(JSON.parse(chiefAnswerRes.body).wokeTurnId).toBe('turn_wake_1')
    expect(startTurn).toHaveBeenCalledTimes(1)
    expect(runTurn).toHaveBeenCalledWith('thr_1', 'turn_wake_1')
    expect(loadHistory).not.toHaveBeenCalled()
  })

  it('accepts batched selectedOptionIds answers and wakes Chief once with structured decisions', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'kun-route-topic-brief-batch-'))
    const threads = new InMemoryThreadStore()
    await threads.upsert(createThreadRecord({
      id: 'thr_2',
      title: 'Decision card topic',
      workspace: '/repo',
      model: 'deepseek-chat'
    }))

    let seq = 0
    const topicBriefService = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: tempDir, nowIso: () => NOW }),
      threadStore: threads,
      ids: { next: (prefix) => `${prefix}_${++seq}` },
      nowIso: () => NOW
    })

    await topicBriefService.patch('thr_2', {
      autopilot: true,
      upsertWaiting: [
        {
          id: 'd1',
          title: 'Storage directory',
          detail: '',
          groupId: 'grp_1',
          sourceTurnId: 'turn_1',
          inputKind: 'single_select',
          taskSeq: 12,
          options: [
            { id: 'kun_dir', label: '.kun/research/', recommended: true },
            { id: 'docs_dir', label: 'docs/research/' }
          ]
        },
        {
          id: 'd2',
          title: 'Submit behavior',
          detail: '',
          groupId: 'grp_1',
          sourceTurnId: 'turn_1',
          inputKind: 'single_select',
          taskSeq: 12,
          options: [
            { id: 'explicit', label: 'Explicit Confirm button', recommended: true },
            { id: 'auto', label: 'Auto-submit on last click' }
          ]
        }
      ]
    })

    const capturedPrompts: string[] = []
    const runTurn = vi.fn()
    const startTurn = vi.fn(async (
      input: { request: { prompt: string } },
      hooks?: { onAdmitted?: (info: { threadId: string; turnId: string }) => void }
    ) => {
      capturedPrompts.push(input.request.prompt)
      hooks?.onAdmitted?.({ threadId: 'thr_2', turnId: 'turn_wake_batch' })
      return { threadId: 'thr_2', turnId: 'turn_wake_batch' }
    })

    const runtime = {
      topicBriefService,
      threadService: { get: (id: string) => threads.get(id) },
      turnService: { startTurn },
      runTurn
    } as unknown as ServerRuntime

    const res = await answerThreadTopicBrief(
      runtime,
      'thr_2',
      new Request('http://localhost/v1/threads/thr_2/topic-brief', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          answers: [
            { id: 'd1', selectedOptionIds: ['kun_dir'] },
            { id: 'd2', selectedOptionIds: ['explicit'], answer: 'Keep clear confirmation' }
          ],
          wakeAgent: true
        })
      })
    )

    expect(res.status).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.wokeTurnId).toBe('turn_wake_batch')
    expect(body.brief.waitingOnYou[0]?.selectedOptionIds).toEqual(['kun_dir'])
    expect(body.brief.waitingOnYou[1]?.selectedOptionIds).toEqual(['explicit'])
    expect(startTurn).toHaveBeenCalledTimes(1)
    expect(capturedPrompts[0]).toContain('#12 Storage directory')
    expect(capturedPrompts[0]).toContain('.kun/research/')
    expect(capturedPrompts[0]).toContain('Explicit Confirm button — Keep clear confirmation')
  })
})
