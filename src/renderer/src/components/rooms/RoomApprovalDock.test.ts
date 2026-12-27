// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Room, RoomTask } from '@shared/rooms-api'
import type { RoomApprovalView } from '@shared/room-approval-presentation'
import i18n from '../../i18n'
import { RoomApprovalDock } from './RoomApprovalDock'

const mocks = vi.hoisted(() => ({
  roomsClient: { task: vi.fn() },
  subscribe: vi.fn()
}))

vi.mock('./rooms-client', () => ({ roomsClient: mocks.roomsClient }))
vi.mock('./useRoomEvents', () => ({ subscribeRoomEvents: (listener: unknown) => mocks.subscribe(listener) }))
vi.mock('./RoomApprovalCard', () => ({
  RoomApprovalCard: ({ approval }: { approval: RoomApprovalView }) =>
    createElement('div', { 'data-approval-card': approval.id }, approval.summary)
}))

let host: HTMLDivElement
let root: Root

const room = { id: 'room-1', members: [] } as unknown as Room
const approval = (id: string, summary: string): RoomApprovalView => ({
  id, threadId: 'thread-1', turnId: 'turn-1', toolName: 'bash', summary, status: 'pending',
  createdAt: '2026-12-01T10:00:00.000Z'
} as unknown as RoomApprovalView)

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  mocks.roomsClient.task.mockReset()
  mocks.subscribe.mockReset().mockReturnValue(() => undefined)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('RoomApprovalDock', () => {
  it('stays hidden when nothing requires approval or confirmation', async () => {
    await act(async () => {
      root.render(createElement(RoomApprovalDock, {
        room, privateChat: true, directApprovals: [], tasks: [],
        onUpdated: vi.fn(async () => {})
      }))
    })
    expect(host.querySelector('.room-approval-dock')).toBeNull()
  })

  it('shows direct approvals and supports collapse', async () => {
    await act(async () => {
      root.render(createElement(RoomApprovalDock, {
        room, privateChat: true, directApprovals: [approval('app-1', 'Write config file')], tasks: [], onUpdated: vi.fn(async () => {})
      }))
    })
    expect(host.textContent).toContain('Write config file')
    const toggle = host.querySelector<HTMLButtonElement>('.room-approval-dock-header')!
    await act(async () => { toggle.click() })
    expect(host.querySelector('.room-approval-dock-body')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('loads pending group task approvals when in a group room', async () => {
    mocks.roomsClient.task.mockResolvedValue({
      task: { id: 'task-1', title: 'Migrate DB', memberSnapshot: { displayName: 'DevBot' } },
      approvals: [approval('group-app-1', 'Run migration SQL')]
    })
    const tasks = [{ id: 'task-1', status: 'needs_approval' }] as unknown as RoomTask[]
    await act(async () => {
      root.render(createElement(RoomApprovalDock, {
        room, privateChat: false, directApprovals: [], tasks,
        onUpdated: vi.fn(async () => {})
      }))
      await Promise.resolve()
    })
    expect(mocks.roomsClient.task).toHaveBeenCalledWith('room-1', 'task-1', expect.any(AbortSignal))
    expect(host.textContent).toContain('DevBot · Migrate DB')
    expect(host.textContent).toContain('Run migration SQL')
  })
})
