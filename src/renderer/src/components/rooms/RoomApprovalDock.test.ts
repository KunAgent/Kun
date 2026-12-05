// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Room, RoomTask, WorkbenchLinkEntry } from '@shared/rooms-api'
import type { RoomApprovalView } from '@shared/room-approval-presentation'
import i18n from '../../i18n'
import { RoomApprovalDock } from './RoomApprovalDock'

const mocks = vi.hoisted(() => ({
  roomsClient: { task: vi.fn() },
  workbenchClient: { list: vi.fn() },
  subscribe: vi.fn(),
  openLink: vi.fn(),
  openTarget: vi.fn()
}))

vi.mock('./rooms-client', () => ({ roomsClient: mocks.roomsClient }))
vi.mock('./workbench-client', () => ({ workbenchClient: mocks.workbenchClient }))
vi.mock('./useRoomEvents', () => ({ subscribeRoomEvents: (listener: unknown) => mocks.subscribe(listener) }))
vi.mock('./workbench-navigation', () => ({
  openWorkbenchLinkTarget: mocks.openLink,
  workbenchOpenTarget: mocks.openTarget
}))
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

const link = (overrides: Partial<WorkbenchLinkEntry> = {}): WorkbenchLinkEntry => ({
  schemaVersion: 1, id: 'link-1', roomId: 'room-1', participantAgentId: 'agent-1', memberId: 'm1',
  kind: 'code_task', surface: 'code', status: 'needs_attention', threadId: 'thread-code', messageId: 'msg-1',
  origin: { kind: 'tool', runId: 'run-1', toolCallId: 'call-1', turnId: 'turn-1', fresh: true },
  request: { title: 'Fix API retry', goal: 'Fix retry', workspaceRoot: '/work/app', mode: 'agent', isolation: 'inherit', report: 'final' },
  attention: { kind: 'approval', summary: 'Run vitest' },
  createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', revision: 0,
  ...overrides
} as WorkbenchLinkEntry)

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  mocks.roomsClient.task.mockReset()
  mocks.workbenchClient.list.mockReset().mockResolvedValue({ links: [] })
  mocks.subscribe.mockReset().mockReturnValue(() => undefined)
  mocks.openLink.mockReset().mockResolvedValue(undefined)
  mocks.openTarget.mockReset().mockReturnValue('code')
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
        onUpdated: vi.fn(async () => {}), onJumpMessage: vi.fn()
      }))
    })
    expect(host.querySelector('.room-approval-dock')).toBeNull()
  })

  it('aggregates direct approvals + non-snoozed workbench items, hides snoozed ones, and supports collapse', async () => {
    const future = new Date(Date.now() + 60 * 60_000).toISOString()
    mocks.workbenchClient.list.mockResolvedValue({
      links: [
        link({ id: 'live-attn', status: 'needs_attention', request: { ...link().request, title: 'Live Task' } }),
        link({ id: 'confirm-card', status: 'awaiting_confirmation', threadId: undefined, messageId: 'msg-card', request: { ...link().request, title: 'Confirm Me' } }),
        link({ id: 'snoozed-card', status: 'awaiting_confirmation', snoozedUntil: future, request: { ...link().request, title: 'Snoozed Item' } })
      ]
    })
    const onJumpMessage = vi.fn()
    await act(async () => {
      root.render(createElement(RoomApprovalDock, {
        room, privateChat: true,
        directApprovals: [approval('app-1', 'Write config file')],
        tasks: [], onUpdated: vi.fn(async () => {}), onJumpMessage
      }))
      await Promise.resolve()
    })
    expect(host.textContent).toContain('Write config file')
    expect(host.textContent).toContain('Live Task')
    expect(host.textContent).toContain('Confirm Me')
    expect(host.textContent).not.toContain('Snoozed Item')

    const jumpButtons = host.querySelectorAll<HTMLButtonElement>('.room-approval-dock-jump')
    expect(jumpButtons).toHaveLength(2)
    await act(async () => { jumpButtons[0].click() })
    expect(mocks.openLink).toHaveBeenCalledTimes(1)
    await act(async () => { jumpButtons[1].click() })
    expect(onJumpMessage).toHaveBeenCalledWith('msg-card')

    // Collapse hides the body while retaining the sticky header.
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
        onUpdated: vi.fn(async () => {}), onJumpMessage: vi.fn()
      }))
      await Promise.resolve()
    })
    expect(mocks.roomsClient.task).toHaveBeenCalledWith('room-1', 'task-1', expect.any(AbortSignal))
    expect(host.textContent).toContain('DevBot · Migrate DB')
    expect(host.textContent).toContain('Run migration SQL')
  })
})
