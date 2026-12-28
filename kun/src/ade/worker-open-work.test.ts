import { describe, expect, it } from 'vitest'
import { hasManagerWork, hasOpenWorkerWork } from './worker-open-work.js'
import type { DispatchRecord, QuestionRecord, TeamRecord } from '../contracts/ade.js'

function team(workerIds: string[]): TeamRecord {
  return {
    version: 1,
    teamId: 'team-1',
    managerThreadId: 'manager-1',
    status: 'active',
    limits: { softWorkers: 4, hardWorkers: 8 },
    workers: workerIds.map((workerId) => ({
      workerId,
      label: workerId,
      route: { harnessId: 'kun', providerId: 'kun', model: 'm', credentialMode: 'kun-gateway' },
      permissionMode: 'supervised',
      lifecycle: 'persistent' as const,
      securitySnapshot: { sandboxRoot: '/ws', memoryEnabled: false },
      control: 'manager' as const,
      state: 'active' as const,
      createdAt: '2026-09-01T12:00:00.000Z'
    })),
    createdAt: '2026-09-01T12:00:00.000Z',
    updatedAt: '2026-09-01T12:00:00.000Z'
  }
}

function dispatch(state: DispatchRecord['state']): DispatchRecord {
  return {
    dispatchId: `dsp-${state}`,
    teamId: 'team-1',
    workerId: 'w1',
    parentTurnId: 'turn-1',
    title: 'task',
    task: 'task',
    mode: 'queue',
    state,
    createdAt: '2026-09-01T12:00:00.000Z',
    updatedAt: '2026-09-01T12:00:00.000Z'
  }
}

function question(state: QuestionRecord['state']): QuestionRecord {
  return {
    questionId: `q-${state}`,
    dispatchId: 'dsp-1',
    workerId: 'w1',
    question: 'q?',
    state,
    deadline: '2026-09-02T12:00:00.000Z',
    createdAt: '2026-09-01T12:00:00.000Z',
    updatedAt: '2026-09-01T12:00:00.000Z'
  }
}

function stores(input: {
  workerIds?: string[]
  dispatches?: DispatchRecord[]
  questions?: QuestionRecord[]
}) {
  return {
    teams: { list: () => Promise.resolve(input.workerIds ? [team(input.workerIds)] : []) },
    dispatches: {
      listByWorker: () => Promise.resolve(input.dispatches ?? [])
    },
    questions: {
      listByWorker: () => Promise.resolve(input.questions ?? [])
    }
  }
}

describe('hasManagerWork', () => {
  const idle = {
    teams: { get: async () => team(['w1']) }, dispatches: { list: async () => [] },
    questions: { listOpen: async () => [] }, notices: { pending: async () => [] }
  }
  const check = (sources: Parameters<typeof hasManagerWork>[0], cards: Parameters<typeof hasManagerWork>[1] = { list: async () => [] }) =>
    hasManagerWork(sources, cards, 'manager-1', 'turn-1')

  it('checks pending cards even before a team exists, without blocking idle teams or settled cards', async () => {
    const noTeam = { ...idle, teams: { get: async () => null } }
    expect(await check(noTeam)).toBe(false)
    expect(await check(noTeam, { list: async () => [{ kind: 'worker', state: 'countdown' }] })).toBe(true)
    expect(await check(idle, { list: async () => [{ kind: 'worker', state: 'completed' }] })).toBe(false)
  })

  it('distinguishes a wake-up from an already handled notice without relaxing ownership', async () => {
    const result = { ...dispatch('completed'), teamId: 'manager-1', completionHandledAt: 'today' }
    const notice = { noticeId: 'n', teamId: result.teamId, workerId: result.workerId, dispatchId: result.dispatchId,
      kind: 'dispatch_completed' as const, title: 'done', attempts: 0, createdAt: 'today' }
    const sources = { ...idle, dispatches: { list: async () => [result] }, notices: { pending: async () => [notice] } }
    expect(await check(sources)).toBe(true)
    expect(await hasManagerWork(sources, undefined, 'manager-1', 'turn-1', 'continuation')).toBe(false)
    notice.workerId = 'other'
    expect(await hasManagerWork(sources, undefined, 'manager-1', 'turn-1', 'continuation')).toBe(true)
  })

  it('does not race dispatches, questions, pending wake-ups or reviews for the same turn', async () => {
    const checkDispatch = (d: DispatchRecord) => check({ ...idle, dispatches: { list: async () => [d] } })
    for (const state of ['pending', 'delivering', 'uncertain', 'accepted'] as const) {
      expect(await checkDispatch(dispatch(state))).toBe(true)
    }
    expect(await check({ ...idle, questions: { listOpen: async () => [question('escalated')] } })).toBe(true)
    expect(await check({ ...idle, notices: { pending: async () => [{ noticeId: 'n', teamId: 'manager-1',
      workerId: 'w1', kind: 'dispatch_completed', title: 'done', attempts: 0, createdAt: 'today' }] } })).toBe(true)
    const report = { ...dispatch('completed'), workerReport: { summary: 'done', outcome: 'succeeded' as const, submittedAt: 'today' } }
    expect(await checkDispatch(report)).toBe(true)
    expect(await checkDispatch({ ...report, verdict: { status: 'passed', checks: [] } })).toBe(false)
    expect(await checkDispatch({ ...report, parentTurnId: 'older' })).toBe(false)
  })
})

describe('hasOpenWorkerWork', () => {
  it('is false for a worker on no team', async () => {
    expect(await hasOpenWorkerWork(stores({}), 'w1')).toBe(false)
  })

  it('is false when every dispatch is finished and no question is open', async () => {
    const s = stores({
      workerIds: ['w1'],
      dispatches: [dispatch('completed'), dispatch('failed'), dispatch('cancelled')],
      questions: [question('answered'), question('timeout'), question('cancelled')]
    })
    expect(await hasOpenWorkerWork(s, 'w1')).toBe(false)
  })

  it.each(['pending', 'delivering', 'uncertain', 'accepted'] as const)(
    'is true while a dispatch is %s',
    async (state) => {
      const s = stores({ workerIds: ['w1'], dispatches: [dispatch(state)] })
      expect(await hasOpenWorkerWork(s, 'w1')).toBe(true)
    }
  )

  it.each(['open', 'escalated'] as const)(
    'is true while a question is %s',
    async (state) => {
      const s = stores({ workerIds: ['w1'], questions: [question(state)] })
      expect(await hasOpenWorkerWork(s, 'w1')).toBe(true)
    }
  )
})
