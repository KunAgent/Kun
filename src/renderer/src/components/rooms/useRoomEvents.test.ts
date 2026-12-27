import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useRoomAttentionCount, useRoomEvents } from './useRoomEvents'
import {
  integrationRoomNotice,
  taskRoomNotice,
  type RoomIntegrationSnapshot
} from './room-notifications'
import type { RoomTaskDetail } from './rooms-client'
import type { RoomNotificationPreference } from '@shared/rooms-api'

const harness = vi.hoisted(() => ({
  event: null as null | ((payload: unknown) => void),
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
  task: vi.fn(),
  request: vi.fn(),
  notify: vi.fn(async () => ({ ok: true })),
  state: { route: 'chat' },
  focus: vi.fn(() => false),
  routeListeners: new Set<(state: { route: string }, previous: { route: string }) => void>()
}))
vi.mock('../../agent/runtime-client', () => ({
  rendererRuntimeClient: {
    startSse: harness.start,
    stopSse: harness.stop,
    onSseEvent: (listener: (payload: unknown) => void) => {
      harness.event = listener
      return () => {
        harness.event = null
      }
    },
    onSseOpen: () => () => undefined,
    onSseError: () => () => undefined,
    onSseEnd: () => () => undefined
  }
}))
vi.mock('../../store/chat-store', () => ({
  useChatStore: {
    getState: () => harness.state,
    subscribe: (
      listener: (state: { route: string }, previous: { route: string }) => void
    ) => {
      harness.routeListeners.add(listener)
      return () => {
        harness.routeListeners.delete(listener)
      }
    }
  }
}))
vi.mock('./rooms-client', async (original) => ({
  ...(await original<typeof import('./rooms-client')>()),
  roomsRequest: harness.request,
  roomsClient: { task: harness.task }
}))

const detail: RoomTaskDetail = {
  task: {
    id: 'task',
    roomId: 'room',
    title: 'Task',
    status: 'awaiting_acceptance',
    latestDeliveryId: 'delivery',
    latestProgress: 'Ready',
    executionThreadId: 'developer',
    requestId: 'request',
    sourceMessageId: 'message',
    ownerMemberId: 'developer',
    memberSnapshot: {
      id: 'developer',
      displayName: 'Developer',
      presetId: 'developer',
      role: 'developer',
      roleNotes: '',
      enabled: true,
      allowedRepositoryIds: ['repo'],
      revision: 0
    },
    repositoryId: 'repo',
    workspaceId: 'workspace',
    stage: 'review',
    requirementRevision: 0,
    revision: 1,
    verificationStatus: 'not_run',
    applicationStatus: 'not_applied',
    updatedAt: '2026-09-12T00:00:00Z'
  },
  reviews: []
}
const integration: RoomIntegrationSnapshot = {
  id: 'integration',
  roomId: 'room',
  taskId: 'task',
  status: 'validating' as const,
  threadId: 'integration-thread',
  turnId: 'integration-turn',
  candidateSha: 'candidate',
  sourceSha: 'source',
  deliveryId: 'delivery',
  targetSha: 'target',
  path: '/tmp/integration',
  branch: 'integration',
  conflicts: [],
  diff: '',
  validation: [],
  createdAt: '2026-09-12T00:00:00Z',
  approvals: [{ id: 'approval-1', toolName: 'bash', summary: 'Run check' }],
  userInputs: []
}

describe('Room integration notifications', () => {
  let renderer: ReactTestRenderer
  const storage = new Map<string, string>()
  let rows: unknown[]
  let preference: RoomNotificationPreference
  beforeEach(async () => {
    await i18n.changeLanguage('en')
    vi.useFakeTimers()
    storage.clear()
    harness.start.mockClear()
    harness.stop.mockClear()
    harness.notify.mockClear()
    harness.state.route = 'chat'
    harness.routeListeners.clear()
    harness.focus.mockReturnValue(false)
    harness.task.mockReset().mockResolvedValue(detail)
    rows = [integration]
    preference = { roomId: 'room', mode: 'all', updatedAt: new Date(0).toISOString() }
    harness.request
      .mockReset()
      .mockImplementation(async (path: string) =>
        path.endsWith('/preferences') ? { preference, revision: 0 } : path.includes('/integrations')
          ? { integrations: rows, integration: rows[0] }
          : path.includes('latest=true')
            ? { cursor: 1 }
            : { attentionCount: 0 }
      )
    const events = new EventTarget()
    vi.stubGlobal('window', {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value)
      },
      kunGui: {
        startSse: harness.start,
        showTurnCompleteNotification: harness.notify
      }
    })
    vi.stubGlobal('document', { hasFocus: harness.focus })
  })
  afterEach(() => {
    if (renderer) act(() => renderer.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const mount = async () => {
    function Harness() {
      useRoomEvents()
      return null
    }
    await act(async () => {
      renderer = create(createElement(Harness))
    })
  }
  const event = async (seq: number, roomId = 'room', createdAt = new Date().toISOString()) => {
    await act(async () =>
      harness.event?.({
        streamId: (harness.start.mock.calls[0] as unknown[])[2],
        events: [
          {
            seq,
            roomId,
            createdAt,
            kind: 'integration.updated',
            payload: { id: 'integration', taskId: 'task' }
          }
        ]
      })
    )
  }

  it('checks mute at delivery and never replays expired queued events after unmute', async () => {
    vi.setSystemTime('2026-09-13T00:00:00Z')
    preference = { roomId: 'room', mode: 'muted', updatedAt: new Date().toISOString() }
    await mount()
    await event(2)
    expect(harness.notify).not.toHaveBeenCalled()
    preference = { roomId: 'room', mode: 'all', updatedAt: '2026-09-13T01:00:00Z', silencedThrough: '2026-09-13T01:00:00Z' }
    rows = [{ ...integration, approvals: [{ id: 'approval-2', toolName: 'bash', summary: 'A new check' }] }]
    vi.setSystemTime('2026-09-13T02:00:00Z')
    await event(3, 'room', '2026-09-13T00:30:00Z')
    expect(harness.notify).not.toHaveBeenCalled()
    await event(4)
    expect(harness.notify).toHaveBeenCalledTimes(1)
  })
  it('notifies the actual integration approval and deduplicates repeated updates by gate identity', async () => {
    await mount()
    await event(2)
    expect(harness.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: 'room',
        threadId: 'integration-thread',
        body: 'Task: Code integration · Needs approval'
      })
    )
    await event(3)
    expect(harness.notify).toHaveBeenCalledTimes(1)
    rows = [
      {
        ...integration,
        approvals: [
          { id: 'approval-2', toolName: 'bash', summary: 'Next check' }
        ]
      }
    ]
    await event(4)
    expect(harness.notify).toHaveBeenCalledTimes(2)
  })
  it('suppresses an already visible room gate but not a background room gate', async () => {
    await mount()
    harness.state.route = 'agent-chat'
    harness.focus.mockReturnValue(true)
    storage.set('kun.agentChats.selected', 'room')
    await event(2)
    expect(harness.notify).not.toHaveBeenCalled()
    harness.focus.mockReturnValue(false)
    await event(3)
    expect(harness.notify).not.toHaveBeenCalled()
    rows = [{ ...integration, approvals: [], userInputs: [{ id: 'input-2' }] }]
    await event(4)
    expect(harness.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Task: Code integration · Needs your input'
      })
    )
    rows = [{ ...integration, approvals: [{ id: 'approval-3' }] }]
    harness.focus.mockReturnValue(true)
    storage.set('kun.agentChats.selected', 'another-room')
    await event(5)
    expect(harness.notify).toHaveBeenCalledTimes(2)
  })
  it('does not notify ordinary integration progress, then notifies readiness once', async () => {
    rows = [{ ...integration, approvals: [] }]
    await mount()
    await event(2)
    expect(harness.notify).not.toHaveBeenCalled()
    rows = [{ ...integration, status: 'ready', approvals: [] }]
    await event(3)
    await event(4)
    expect(harness.notify).toHaveBeenCalledTimes(1)
    expect(harness.notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Task: Code integration · Ready' })
    )
  })
  it('suppresses an Agent DM notification while that private chat has focus', async () => {
    await mount()
    harness.state.route = 'agent-chat'
    harness.focus.mockReturnValue(true)
    storage.set('kun.agentChats.selected', 'room')
    await event(2)
    expect(harness.notify).not.toHaveBeenCalled()
    rows = [{ ...integration, approvals: [{ id: 'next-private-approval' }] }]
    harness.focus.mockReturnValue(false)
    await event(3)
    expect(harness.notify).toHaveBeenCalledTimes(1)
  })
  it('uses changed gate IDs for new task approvals rather than suppressing every approval in a delivery', () => {
    const first = taskRoomNotice({
      ...detail,
      task: { ...detail.task, status: 'needs_approval' },
      approvals: [{ id: 'a', toolName: 'write', summary: '' }]
    })
    const second = taskRoomNotice({
      ...detail,
      task: { ...detail.task, status: 'needs_approval' },
      approvals: [{ id: 'b', toolName: 'write', summary: '' }]
    })
    expect(first?.key).not.toBe(second?.key)
    expect(
      integrationRoomNotice(
        detail,
        { ...integration, approvals: [], status: 'applied' },
        (key) => key
      )
    ).toBeNull()
  })
  it('clears the conversation badge after the user opens a Code conversation', async () => {
    harness.request.mockImplementation(async (path: string) =>
      path.endsWith('/preferences') ? { preference, revision: 0 } : path.includes('/integrations')
        ? { integrations: rows, integration: rows[0] }
        : path.includes('latest=true')
          ? { cursor: 1 }
          : path.endsWith('/attention')
            ? { attentionCount: 3, items: ['one', 'two', 'three'] }
            : { attentionCount: 0 }
    )
    function Badge() {
      useRoomEvents()
      return createElement('span', { 'data-count': useRoomAttentionCount() })
    }
    await act(async () => {
      renderer = create(createElement(Badge))
    })
    expect(renderer.root.findByProps({ 'data-count': 3 })).toBeTruthy()
    const previous = { ...harness.state }
    harness.state = { route: 'agent-chat' }
    await act(async () => {
      harness.routeListeners.forEach((listener) => listener(harness.state, previous))
    })
    expect(renderer.root.findByProps({ 'data-count': 0 })).toBeTruthy()
    harness.state = { route: 'chat' }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(renderer.root.findByProps({ 'data-count': 0 })).toBeTruthy()
  })
})
