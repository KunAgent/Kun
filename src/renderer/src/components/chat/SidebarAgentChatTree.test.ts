// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoomSidebarWorkbenchTask } from '@shared/rooms-api'
import i18n from '../../i18n'
import { SidebarAgentChatTree } from './SidebarAgentChatTree'

const mocks = vi.hoisted(() => ({
  openRoom: vi.fn(),
  openThread: vi.fn()
}))

vi.mock('../rooms/agent-chat-navigation', () => ({
  openAgentConversationRoom: mocks.openRoom
}))
vi.mock('../rooms/workbench-navigation', () => ({
  openWorkbenchThread: mocks.openThread
}))

let host: HTMLDivElement
let root: Root

const task = (overrides: Partial<RoomSidebarWorkbenchTask> = {}): RoomSidebarWorkbenchTask => ({
  id: 'link-1',
  title: 'Fix SSE reconnect',
  kind: 'code_task',
  surface: 'code',
  status: 'running',
  threadId: 'thread-1',
  messageId: 'msg-1',
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...overrides
})

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  mocks.openRoom.mockReset()
  mocks.openThread.mockReset().mockResolvedValue(true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('SidebarAgentChatTree', () => {
  it('renders nothing when no derived tasks exist', async () => {
    await act(async () => {
      root.render(createElement(SidebarAgentChatTree, {
        roomId: 'room-1', tasks: [], parentSelected: true, disabled: false
      }))
    })
    expect(host.querySelector('.sidebar-agent-chat-tree')).toBeNull()
  })

  it('auto-expands on non-snoozed attention, supports collapsing, and renders waiting/snoozed badges', async () => {
    const future = new Date(Date.now() + 2 * 60 * 60_000).toISOString()
    const tasks: RoomSidebarWorkbenchTask[] = [
      task({ id: 't-attn', title: 'Approve deploy', status: 'needs_attention', attentionSummary: 'Run deploy script' }),
      task({ id: 't-wait', title: 'Quota paused', status: 'waiting', waitUntil: future }),
      task({ id: 't-snooze', title: 'Later review', status: 'awaiting_confirmation', snoozedUntil: future, threadId: undefined })
    ]
    await act(async () => {
      root.render(createElement(SidebarAgentChatTree, {
        roomId: 'room-1', tasks, parentSelected: false, disabled: false
      }))
    })
    const rows = host.querySelectorAll<HTMLButtonElement>('.sidebar-agent-chat-tree-row')
    expect(rows).toHaveLength(3)
    expect(rows[0].dataset.tone).toBe('attention')
    expect(rows[1].dataset.tone).toBe('waiting')
    expect(rows[2].dataset.tone).toBe('snoozed')

    // Toggle collapses the tree.
    const toggle = host.querySelector<HTMLButtonElement>('.sidebar-agent-chat-tree-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { toggle.click() })
    expect(host.querySelectorAll('.sidebar-agent-chat-tree-row')).toHaveLength(0)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('opens live Code tasks in their thread and falls back to room message for unconfirmed tasks', async () => {
    const tasks: RoomSidebarWorkbenchTask[] = [
      task({ id: 't-live', title: 'Live Code', status: 'running', threadId: 'thread-live', messageId: 'msg-live' }),
      task({ id: 't-confirm', title: 'Pending Confirm', status: 'awaiting_confirmation', threadId: undefined, messageId: 'msg-confirm' })
    ]
    await act(async () => {
      root.render(createElement(SidebarAgentChatTree, {
        roomId: 'room-1', tasks, parentSelected: true, disabled: false
      }))
    })
    const rows = host.querySelectorAll<HTMLButtonElement>('.sidebar-agent-chat-tree-row')
    await act(async () => { rows[0].click(); await Promise.resolve() })
    expect(mocks.openThread).toHaveBeenCalledWith('thread-live')
    expect(mocks.openRoom).not.toHaveBeenCalled()

    await act(async () => { rows[1].click() })
    expect(mocks.openRoom).toHaveBeenCalledWith('room-1', { messageId: 'msg-confirm' })
  })
})
