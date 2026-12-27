import { it, expect } from 'vitest'
import type { AgentDispatchIntentView } from '@shared/agent-dispatch'
import type { AdeTeamOverview } from '@shared/ade-teams'
import { ultraWorkerSummary } from './ultra-worker-status'

const intent = { state: 'running', recommendation: { title: 'UI / API' },
  target: { workerIds: ['a','b'], dispatchIds: ['1','2'] } } as AgentDispatchIntentView
const t = (key: string, count: number) => `${key}:${count}`
it('does not infer worker execution from an intent', () => {
  expect(ultraWorkerSummary(intent, null, {}, t)).toContain('ultraAwaitEvidence:2')
  expect(ultraWorkerSummary({ ...intent, state: 'pending_confirmation' }, null, {}, t)).toContain('status.pending_confirmation:2')
})
it('distinguishes integrated work from another task awaiting review on the same batch', () => {
  const overview = { integratedDispatchIds: ['1'], dispatches: [
    { dispatchId: '1', workerId: 'a', state: 'completed', verdict: {status: 'passed'} },
    { dispatchId: '2', workerId: 'b', state: 'completed' },
    { dispatchId: '3', workerId: 'b', state: 'failed' }
  ] } as AdeTeamOverview
  const summary = ultraWorkerSummary(intent, overview, {}, t)
  expect(summary).toContain('ultraIntegrated:1')
  expect(summary).toContain('ultraAwaitReview:1')
  expect(summary).not.toContain('failed')
})
