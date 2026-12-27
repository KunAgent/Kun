import { describe, expect, it } from 'vitest'
import type { AdeDispatchRecord, AdeQuestionRecord } from '@shared/ade-teams'
import { AgentDispatchIntentPublicSchema } from '@shared/agent-dispatch'
import { dispatchGroupEvents } from './agent-group-events'

const time = (ms: number) => new Date(ms).toISOString()
const intent = AgentDispatchIntentPublicSchema.parse({
  intentId: 'intent', kind: 'worker', state: 'running', revision: 2,
  source: { threadId: 'parent', turnId: 'turn', toolCallId: 'call', applicationSessionId: 'app' },
  policySnapshot: { approvalPolicy: 'never', sandboxMode: 'danger-full-access', approvalReviewer: 'user' },
  recommendation: { title: 'A / B', task: 'Private instructions', agentId: 'kun', model: 'deepseek-flash',
    permissionMode: 'full-access', agentSelection: 'auto' },
  target: { workerIds: ['w1', 'w2'], dispatchIds: ['d1', 'd2'] },
  startRequestId: 'intent:start', createdAt: time(1), updatedAt: time(99)
})
const dispatch: AdeDispatchRecord = { workerId: 'w2', dispatchId: 'd2', teamId: 'parent',
  title: ' B ', state: 'accepted', createdAt: time(1), updatedAt: time(90) }
const question: AdeQuestionRecord = { workerId: 'w2', dispatchId: 'd2', questionId: 'q', question: 'Which?',
  state: 'answered', answeredBy: 'manager', answer: 'This', createdAt: time(2), updatedAt: time(3) }

describe('dispatchGroupEvents', () => {
  it('binds both dispatches and questions to the original pair and preserves the card index and IDs', () => {
    const other = [{ ...dispatch, dispatchId: 'later' }, { ...dispatch, workerId: 'w1' }]
    const unrelated = [{ ...question, dispatchId: 'later' }, { ...question, workerId: 'w1' }]
    expect(dispatchGroupEvents(intent, other, [question])).toEqual([])
    const events = dispatchGroupEvents(intent, [...other, dispatch], [...unrelated, question])
    expect(events).toEqual(dispatchGroupEvents(intent, [dispatch], [question]))
    expect(events.map(e => e.memberIndex)).toEqual([1, 1, 1])
    expect(new Set(events.map(e => e.id)).size).toBe(3)
    expect(dispatchGroupEvents({ ...intent, target: undefined }, [dispatch], [question])).toEqual([])
  })

  it.each(['refused', 'skipped'] as const)('omits %s workers including their questions', prelaunchDisposition => {
    expect(dispatchGroupEvents(intent, [{ ...dispatch, prelaunchDisposition }], [question])).toEqual([])
  })

  it.each(['pending', 'delivering', 'uncertain', 'cancelled', 'failed'] as const)(
    'omits unconfirmed or never started deliveries (%s)', state => {
      expect(dispatchGroupEvents(intent, [{ ...dispatch, state, failureReason: 'not delivered' }], [question])).toEqual([])
    })

  it('orders real report, user and manager exchanges by event time, not record update time', () => {
    const events = dispatchGroupEvents(intent, [{ ...dispatch, state: 'completed', resultExcerpt: 'duplicate',
      workerReport: { summary: ' Done ', outcome: 'succeeded', submittedAt: time(6) } }], [
      question, { ...question, questionId: 'next', question: 'OK?', answer: 'Yes', answeredBy: 'user',
        createdAt: time(4), updatedAt: time(5) }
    ])
    expect(events.map(e => [e.kind, e.text, e.at])).toEqual([
      ['report', 'Done', 6], ['userReply', 'Yes', 5], ['question', 'OK?', 4],
      ['reply', 'This', 3], ['question', 'Which?', 2], ['assignment', 'B', 1]
    ])
  })

  it('never substitutes plans, unattributed answers, timeout values or blank text', () => {
    const events = dispatchGroupEvents(intent, [{ ...dispatch, title: ' ', resultExcerpt: ' ' }], [
      { ...question, answeredBy: undefined }, { ...question, questionId: 'timeout', state: 'timeout', question: ' ' },
      { ...question, questionId: 'empty', answer: ' ', question: '' }
    ])
    expect(events.map(e => e.text)).toEqual(['Which?'])
  })

  it('prefers later stages when all timestamps are missing or invalid', () => {
    const events = dispatchGroupEvents(intent, [{ ...dispatch, createdAt: '', state: 'completed', resultExcerpt: 'Result' }],
      [{ ...question, createdAt: '', updatedAt: 'invalid' }])
    expect(events.map(e => [e.kind, e.at])).toEqual([['report', 0], ['reply', 0], ['question', 0], ['assignment', 0]])
  })

  it('shows the actual failure after execution began', () => {
    const events = dispatchGroupEvents(intent, [{ ...dispatch, state: 'failed', startedAt: time(2),
      finishedAt: time(7), failureReason: 'Build failed' }], [])
    expect(events[0]).toMatchObject({ kind: 'failure', text: 'Build failed', at: 7 })
  })
})
