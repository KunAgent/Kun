import { describe, expect, it, vi } from 'vitest'
import {
  ProjectBoardBulkConflictError,
  ProjectBoardNotFoundError,
  ProjectBoardReadUnavailableError,
  type ProjectBoardService
} from '../../services/project-board-service.js'
import { ExecutionTaskError } from '../../services/execution-task-service.js'
import type { ThreadService } from '../../services/thread-service.js'
import { getProjectBoardCard, getProjectBoardSnapshot, patchProjectBoardCard, patchProjectBoardCardStatuses, patchThreadTodoStatus } from './project-boards.js'

function request(body: unknown): Request {
  return new Request('http://localhost/v1/project-boards/cards/status', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
}

const validBody = {
  workspace: '/project',
  expectedRevision: 1,
  cardIds: ['manual:one'],
  fromStatus: 'pending',
  status: 'completed'
}

describe('legacy todo status route execution-task errors', () => {
  it.each([
    ['execution_active', 400], ['invalid_transition', 400], ['conflict', 409], ['forbidden', 403], ['not_found', 404]
  ] as const)('maps %s to HTTP %i instead of an internal error', async (code, status) => {
    const patchTodoStatus = vi.fn().mockRejectedValue(new ExecutionTaskError(code, 'Task update rejected.'))
    const response = await patchThreadTodoStatus({ patchTodoStatus } as unknown as ThreadService,
      undefined, 'thread', 'task', request({ status: 'completed' }))
    expect(response.status).toBe(status)
    expect(JSON.parse((response as { body: string }).body)).toMatchObject({ code })
  })
})

describe('conversation board snapshot route', () => {
  it('passes a read-only scope and rejects an empty scope without a project fallback', async () => {
    const snapshot = vi.fn().mockResolvedValue({ workspaceRoot: '/p', revision: 0, cards: [], truncated: false,
      counts: { pending: 0, inProgress: 0, completed: 0, archived: 0, total: 0 } })
    const service = { snapshot } as unknown as ProjectBoardService
    const url = 'http://localhost/v1/project-boards/snapshot?workspace=%2Fp&threadId='
    expect((await getProjectBoardSnapshot(service, new Request(url + 'thread-a'))).status).toBe(200)
    expect(snapshot).toHaveBeenCalledWith({ workspace: '/p', threadId: 'thread-a', readOnly: true, includeArchived: false })
    expect((await getProjectBoardSnapshot(service, new Request(url))).status).toBe(400)
    expect(snapshot).toHaveBeenCalledTimes(1)
  })
})

describe('exact project board card route', () => {
  it('returns one full projected identity and passes the exact prefixed ID to the service', async () => {
    const result = { workspaceRoot: '/project', revision: 7, card: { id: 'manual:card-1000', kind: 'manual', workspaceRoot: '/project',
      title: 'Deep card', description: '', status: 'pending', category: 'other', priority: null, archived: true,
      updatedAt: '2026-09-15T00:00:00Z', source: { label: 'Manual' } } }
    const card = vi.fn().mockResolvedValue(result)
    const response = await getProjectBoardCard({ card } as unknown as ProjectBoardService, 'manual:card-1000',
      new Request('http://localhost/v1/project-boards/cards/manual%3Acard-1000?workspace=%2Fproject'))
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual(result)
    expect(card).toHaveBeenCalledWith({ workspace: '/project', cardId: 'manual:card-1000' })
  })
  it('uses 404 only for actual absence and preserves unavailable data as 503', async () => {
    const card = vi.fn().mockRejectedValue(new ProjectBoardNotFoundError('missing'))
    const request = new Request('http://localhost/v1/project-boards/cards/manual%3Aone?workspace=%2Fproject')
    expect((await getProjectBoardCard({ card } as unknown as ProjectBoardService, 'manual:one', request)).status).toBe(404)
    card.mockRejectedValue(new ProjectBoardReadUnavailableError('corrupt data'))
    expect((await getProjectBoardCard({ card } as unknown as ProjectBoardService, 'manual:one', request)).status).toBe(503)
    expect((await getProjectBoardCard({ card } as unknown as ProjectBoardService, 'manual:one', new Request('http://localhost/cards/manual%3Aone'))).status).toBe(400)
  })
})

describe('project board dispatch card route', () => {
  it('routes dispatch card patches to the dispatch overlay and keeps manual routing intact', async () => {
    const patchDispatchCard = vi.fn().mockResolvedValue({
      workspaceRoot: '/project', revision: 3, truncated: false,
      counts: { pending: 0, inProgress: 0, completed: 0, archived: 1, total: 0 },
      cards: []
    })
    const patchManualCard = vi.fn()
    const service = { patchDispatchCard, patchManualCard } as unknown as ProjectBoardService
    const response = await patchProjectBoardCard(service, 'dispatch:adi_stale', request({
      workspace: '/project', expectedRevision: 2, archived: true
    }))
    expect(response.status).toBe(200)
    expect(patchDispatchCard).toHaveBeenCalledWith('adi_stale', {
      workspace: '/project', expectedRevision: 2, archived: true
    })
    expect(patchManualCard).not.toHaveBeenCalled()
  })
})

describe('project board bulk status route', () => {
  it('returns 207 when the service reports partial failures', async () => {
    const patchCardStatuses = vi.fn(async () => ({
      workspaceRoot: '/project',
      revision: 2,
      counts: { pending: 1, inProgress: 0, completed: 1, archived: 0, total: 2 },
      updatedCards: [{
        id: 'manual:one', status: 'completed' as const, updatedAt: '2026-09-01T00:00:00.000Z'
      }],
      failures: [{
        cardId: 'manual:two', code: 'write_failed' as const, message: 'disk error'
      }]
    }))
    const response = await patchProjectBoardCardStatuses(
      { patchCardStatuses } as unknown as ProjectBoardService,
      request({ ...validBody, cardIds: ['manual:one', 'manual:two'] })
    )
    expect(response.status).toBe(207)
    expect(JSON.parse((response as { body: string }).body))
      .toMatchObject({ failures: [{ cardId: 'manual:two' }] })
  })

  it('rejects duplicate ids before invoking the service', async () => {
    const patchCardStatuses = vi.fn()
    const response = await patchProjectBoardCardStatuses(
      { patchCardStatuses } as unknown as ProjectBoardService,
      request({ ...validBody, cardIds: ['manual:one', 'manual:one'] })
    )
    expect(response.status).toBe(400)
    expect(patchCardStatuses).not.toHaveBeenCalled()
  })

  it('returns a typed 409 for an in-progress selection conflict', async () => {
    const patchCardStatuses = vi.fn(async () => {
      throw new ProjectBoardBulkConflictError('in_progress_conflict', 'same thread')
    })
    const response = await patchProjectBoardCardStatuses(
      { patchCardStatuses } as unknown as ProjectBoardService,
      request(validBody)
    )
    expect(response.status).toBe(409)
    expect(JSON.parse((response as { body: string }).body))
      .toMatchObject({ code: 'in_progress_conflict' })
  })
})
