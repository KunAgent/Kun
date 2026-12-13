// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Room, RoomMessage, WorkbenchLinkEntry } from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomWorkbenchTaskCard } from './RoomWorkbenchTaskCard'
import { RoomDirectHeader, RoomDirectProgress } from './RoomDirectChat'
import { AgentMemoryPanel } from './AgentMemoryPanel'

const mocks = vi.hoisted(() => ({
  workbenchClient: { get: vi.fn(), list: vi.fn(), confirm: vi.fn(), dismiss: vi.fn(), cancel: vi.fn(), runNow: vi.fn(), snooze: vi.fn() },
  subscribe: vi.fn(),
  open: vi.fn(),
  openTarget: vi.fn(),
  dispatch: { get: vi.fn(), act: vi.fn(), publish: vi.fn() },
  roomsRequest: vi.fn(),
  resource: vi.fn()
}))

vi.mock('./workbench-client', () => ({ workbenchClient: mocks.workbenchClient }))
vi.mock('./useRoomEvents', () => ({ subscribeRoomEvents: (listener: unknown) => mocks.subscribe(listener) }))
vi.mock('./workbench-navigation', () => ({
  openWorkbenchLinkTarget: mocks.open,
  workbenchOpenTarget: mocks.openTarget
}))
vi.mock('../../agent/agent-dispatch-client', () => ({
  agentDispatchClient: mocks.dispatch,
  publishAgentDispatchIntent: mocks.dispatch.publish
}))
vi.mock('../chat/AgentDispatchIntentControls', () => ({
  AgentDispatchIntentControls: () => createElement('aside', null, 'dispatch')
}))
vi.mock('./rooms-client', () => ({
  roomsRequest: mocks.roomsRequest,
  roomRequestId: () => 'req-fixed-1'
}))
vi.mock('./agent-client', () => ({
  agentPath: (id: string) => `/v1/agents/${id}`,
  useAgentResource: (path: string, active: boolean) => mocks.resource(path, active)
}))
vi.mock('./RoomMessageBody', () => ({
  RoomMessageBody: ({ body }: { body: string }) => createElement('p', null, body)
}))
vi.mock('../memory/MemoryEvidence', () => ({
  MemoryEvidence: () => createElement('span', null, 'evidence')
}))

let host: HTMLDivElement
let root: Root

const room = {
  id: 'room-1', name: '小 Kun', conversationKind: 'user_agent', defaultMemberId: 'm1',
  members: [{ id: 'm1', displayName: '小 Kun', participantAgentId: 'agent-1', enabled: true, presetId: 'general', role: 'developer', revision: 0, allowedRepositoryIds: [] }]
} as unknown as Room

const cardMessage = {
  id: 'card-1', roomId: 'room-1', presentationKind: 'workbench_task', workbenchLinkId: 'link-1', body: 'Fix SSE',
  authorKind: 'member', authorLabelSnapshot: 'Bot', bodyRevision: 0, mentionMemberIds: [], attachmentIds: [],
  messageSeq: 1, createdAt: '2026-12-01T00:00:00.000Z'
} as RoomMessage

const link = (overrides: Partial<WorkbenchLinkEntry> = {}): WorkbenchLinkEntry => ({
  schemaVersion: 1, id: 'link-1', roomId: 'room-1', participantAgentId: 'agent-1', memberId: 'm1',
  kind: 'code_task', surface: 'code', status: 'waiting', threadId: 'thread-1',
  origin: { kind: 'tool', runId: 'run-1', toolCallId: 'call-1', turnId: 'turn-1', fresh: true },
  request: { title: 'Fix SSE reconnect', goal: 'Reconnect cleanly', workspaceRoot: '/work/app', mode: 'agent', isolation: 'inherit', report: 'final' },
  waitReason: 'rate_limit', waitUntil: new Date(Date.now() + 20 * 60_000).toISOString(),
  waitDetail: 'HTTP 429 rate limit exceeded',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', revision: 2,
  ...overrides
} as WorkbenchLinkEntry)

const findButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(label))

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  Object.values(mocks.workbenchClient).forEach((fn) => fn.mockReset())
  mocks.workbenchClient.list.mockResolvedValue({ links: [] })
  mocks.subscribe.mockReset().mockReturnValue(() => undefined)
  mocks.open.mockReset().mockResolvedValue(undefined)
  mocks.openTarget.mockReset().mockReturnValue('code')
  mocks.roomsRequest.mockReset()
  mocks.resource.mockReset().mockImplementation((path: string | null) => {
    if (!path) return { data: null, error: '', refresh: vi.fn() }
    if (path.includes('/memory-candidates')) {
      return {
        data: {
          candidates: [
            {
              revision: 1,
              candidate: {
                id: 'c-1', phase: 'candidate', participantAgentId: 'agent-1', roomId: 'room-1', rootRequestId: 'r1',
                status: 'pending', action: 'supersede', targetId: 'm-1', reason: 'decision_protected',
                runId: 'run-1', sourceMessageIds: [],
                candidate: { content: 'Use English reports', type: 'decision', confidence: 0.9, importance: 0.8, observedAt: '2026-12-01T00:00:00.000Z', tags: [], sources: [] }
              },
              target: { content: 'Always use Chinese reports', fingerprint: 'fp-1', disabled: false }
            },
            {
              revision: 1,
              candidate: {
                id: 'c-2', phase: 'candidate', participantAgentId: 'agent-1', roomId: 'room-1', rootRequestId: 'r2',
                status: 'pending', action: 'supersede', targetId: 'm-2', reason: 'tidy_up: Merged duplicate preferences',
                runId: 'run-2', sourceMessageIds: [],
                candidate: { content: 'Consolidated reporting rule', type: 'preference', confidence: 0.9, importance: 0.8, observedAt: '2026-12-01T00:00:00.000Z', tags: [], sources: [] }
              },
              target: { content: 'Old preference', fingerprint: 'fp-2', disabled: false }
            }
          ]
        },
        error: '', refresh: vi.fn()
      }
    }
    if (path.includes('/memory-work')) return { data: { jobs: [] }, error: '', refresh: vi.fn() }
    return { data: { memories: [], available: true }, error: '', refresh: vi.fn() }
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('Workbench waiting/snooze, direct Look Around / Mail Hold, and Memory Tidy-Up', () => {
  it('distinguishes connection loss from provider limits and keeps retry and stop available', async () => {
    mocks.workbenchClient.get.mockResolvedValue(link({ waitReason: 'disconnect', waitDetail: undefined }))
    await act(async () => { root.render(createElement(RoomWorkbenchTaskCard, { room, message: cardMessage })) })
    expect(host.textContent).toContain('Waiting to reconnect')
    expect(host.textContent).toContain('Retrying in the same session at')
    expect(host.textContent).not.toContain('Usage limit reached')
    expect(findButton('Resume now')).toBeTruthy()
    expect(findButton('Stop')).toBeTruthy()
  })

  it('renders waiting status with Resume now and Snooze/Unsnooze controls on RoomWorkbenchTaskCard', async () => {
    const waitingLink = link()
    mocks.workbenchClient.get.mockResolvedValue(waitingLink)
    mocks.workbenchClient.runNow.mockResolvedValue(link({ status: 'queued', waitReason: undefined, waitUntil: undefined, revision: 3 }))
    mocks.workbenchClient.snooze.mockImplementation(async (_entry: WorkbenchLinkEntry, until: string | null) =>
      link({ status: 'awaiting_confirmation', snoozedUntil: until ?? undefined, revision: 4 }))

    await act(async () => {
      root.render(createElement(RoomWorkbenchTaskCard, { room, message: cardMessage }))
      await Promise.resolve()
    })
    expect(host.textContent).toContain('HTTP 429 rate limit exceeded')
    const resumeBtn = findButton('Resume now')!
    expect(resumeBtn).toBeTruthy()
    await act(async () => { resumeBtn.click(); await Promise.resolve() })
    expect(mocks.workbenchClient.runNow).toHaveBeenCalledWith(waitingLink)

    // Snooze popover on awaiting_confirmation + Unsnooze.
    const awaiting = link({ id: 'link-2', status: 'awaiting_confirmation', waitReason: undefined, waitUntil: undefined })
    mocks.workbenchClient.get.mockResolvedValue(awaiting)
    mocks.workbenchClient.snooze.mockImplementation(async (_entry: WorkbenchLinkEntry, until: string | null) =>
      link({ id: 'link-2', status: 'awaiting_confirmation', snoozedUntil: until ?? undefined, revision: 4 }))
    await act(async () => {
      root.render(createElement(RoomWorkbenchTaskCard, { room, message: { ...cardMessage, id: 'card-2', workbenchLinkId: 'link-2' } }))
      await Promise.resolve()
    })
    await act(async () => { findButton('Snooze')!.click() })
    await act(async () => { findButton('2 hours')!.click(); await Promise.resolve() })
    expect(mocks.workbenchClient.snooze).toHaveBeenCalledWith(awaiting, expect.any(String))
    expect(host.textContent).toContain('Unsnooze')
    await act(async () => { findButton('Unsnooze')!.click(); await Promise.resolve() })
    expect(mocks.workbenchClient.snooze).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'link-2' }), null)
  })

  it('triggers Look Around from RoomDirectHeader and displays rateLimitHold banner with Resume now in RoomDirectProgress', async () => {
    const onLookAround = vi.fn()
    const resumeHold = vi.fn(async () => {})
    const state = {
      data: {
        active: null, requests: [], pendingCount: 0, workspace: '', approvals: [], userInputs: [],
        rateLimitHold: { until: new Date(Date.now() + 15 * 60_000).toISOString(), reason: 'HTTP 429', waitReason: 'rate_limit' as const, heldCount: 2 }
      },
      busy: false, error: '', refresh: vi.fn(), stop: vi.fn(), retry: vi.fn(), workspace: vi.fn(),
      reset: vi.fn(), lookAround: vi.fn(), resumeHold, clearError: vi.fn()
    } as unknown as Parameters<typeof RoomDirectProgress>[0]['state']
    await act(async () => {
      root.render(createElement('div', null,
        createElement(RoomDirectHeader, {
          room, models: null, onSidebar: vi.fn(), onSearch: vi.fn(), onProfile: vi.fn(), onModels: vi.fn(),
          onFiles: vi.fn(), onReminders: vi.fn(), onReset: vi.fn(), onConnect: vi.fn(), onTasks: vi.fn(),
          onLookAround, onSession: vi.fn(), sessionOpen: false, sessionDisabled: false
        }),
        createElement(RoomDirectProgress, { room, state, onRun: vi.fn(), onModels: vi.fn() })
      ))
    })
    // Open More actions menu and click Look around (read-only).
    const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
    await act(async () => { moreBtn.click() })
    const patrolBtn = [...document.querySelectorAll<HTMLButtonElement>('.rooms-menu-list button')]
      .find((b) => b.dataset.conversationAction === 'look_around')!
    expect(patrolBtn).toBeTruthy()
    await act(async () => { patrolBtn.click() })
    expect(onLookAround).toHaveBeenCalledTimes(1)

    // Mail Hold banner renders held count and Resume now button.
    expect(host.textContent).toContain('2')
    const resumeHoldBtn = findButton('Resume now')!
    await act(async () => { resumeHoldBtn.click(); await Promise.resolve() })
    expect(resumeHold).toHaveBeenCalledTimes(1)
  })

  it('runs Memory Tidy-Up from AgentMemoryPanel, switches to pending tab, and localizes decision_protected & tidy_up reasons', async () => {
    mocks.roomsRequest.mockResolvedValue({ reviewedCount: 4, proposalsCreated: 2, candidateIds: ['c-1', 'c-2'] })
    await act(async () => {
      root.render(createElement(AgentMemoryPanel, { agentId: 'agent-1', active: true, onSource: vi.fn() }))
    })
    const tidyBtn = findButton('Tidy up')!
    expect(tidyBtn).toBeTruthy()
    await act(async () => { tidyBtn.click(); await Promise.resolve() })
    expect(mocks.roomsRequest).toHaveBeenCalledWith('/v1/agents/agent-1/memories/tidy-up', 'POST', {
      clientRequestId: 'req-fixed-1'
    })
    // Switched to pending tab and rendered localized candidate explanations.
    expect(host.textContent).toContain('Protected user decision')
    expect(host.textContent).toContain('Memory tidy-up suggestion')
    expect(host.textContent).toContain('Merged duplicate preferences')
  })
})
