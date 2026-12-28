import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Room } from '@shared/rooms-api'
import i18n from '../../i18n'
import { RoomProjectPanel, RoomProjectTray } from './RoomProjectPanel'
import { projectRows, type ProjectGroup } from './room-project-inbox'

const request = vi.hoisted(() => vi.fn())
vi.mock('./rooms-client', async original => ({ ...await original<typeof import('./rooms-client')>(), roomsRequest: request }))
vi.mock('./useRoomEvents', () => ({ roomEventsLive: () => true, subscribeRoomEvents: () => () => {} }))
vi.mock('../chat/AssistantMarkdown', () => ({ AssistantMarkdown: ({ text }: { text: string }) => createElement('p', {}, text) }))

const now = '2026-12-01T08:00:00Z'
const room = { id: 'assistant', name: 'Kun' } as Room
const assistant: ProjectGroup = { name: 'Kun', roomId: room.id, revision: 1, links: [], direct: 0 }
const project: ProjectGroup = { name: 'Site', roomId: 'site', revision: 2, priority: 1, direct: 0, links: [] }
const result = { id: 'report', title: 'Proofread launch copy', revision: 7, status: 'completed' as const,
  messageId: 'original', updatedAt: now }
const detail = { room: { id: 'site', name: 'Site' }, approvals: [], userInputs: [], link: {
  ...result, roomId: 'site', kind: 'work_task', surface: 'work', createdAt: now, origin: { kind: 'tool' },
  request: { title: result.title, goal: 'Check the new page', acceptance: 'Review all headings', workspaceRoot: '/work/site' },
  result: { summary: 'Checked five headings.', finalExcerpt: '', changedFiles: ['docs/intro.md'], commands: [], finishedAt: now }
} }
const inbox = (groups: ProjectGroup[]) => ({ groups, ...projectRows(groups, Date.now()), error: '', refresh: vi.fn(async () => {}) })
const panel = (groups: ProjectGroup[]) => ({ room, inbox: inbox(groups), onDelegate: vi.fn(), onJump: vi.fn(),
  onProfile: vi.fn(), onWorkspace: vi.fn(), onUpdated: vi.fn(async () => {}), onCreate: vi.fn() })

describe('Conversation project drawer', () => {
  let ui: ReactTestRenderer
  const button = (label: string) => ui.root.findAllByType('button').find(b => b.children.includes(label))
  const selectResult = async () => {
    act(() => button('Results')!.props.onClick())
    await act(async () => ui.root.findByProps({ 'data-category': 'results' }).props.onClick())
  }
  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await i18n.changeLanguage('en')
    request.mockReset()
  })
  afterEach(() => { act(() => ui?.unmount()) })

  it('keeps Kun chat quiet for empty shared projects but allows explicit delegation in the drawer', async () => {
    const props = panel([assistant, project])
    await act(async () => { ui = create(createElement(RoomProjectTray, { room, inbox: props.inbox, expanded: false, onOpen: vi.fn() })) })
    expect(ui.toJSON()).toBeNull()
    act(() => ui.update(createElement(RoomProjectPanel, props)))
    act(() => button('Delegate to Lead')!.props.onClick())
    expect(props.onDelegate).toHaveBeenCalledWith({ roomId: 'site', name: 'Site', revision: 2, body: '' })
    expect(request).not.toHaveBeenCalled()
    expect(props.onJump).not.toHaveBeenCalled()
  })

  it('opens a single scoped delivery record, accepts its revision once and stays in chat', async () => {
    const props = panel([assistant, { ...project, links: [result] }])
    const accepted = { ...detail.link, acceptedAt: now, revision: 8 }
    request.mockResolvedValueOnce(detail).mockResolvedValueOnce({ link: accepted }).mockResolvedValueOnce({ ...detail, link: accepted })
    await act(async () => { ui = create(createElement(RoomProjectPanel, props)) })
    await selectResult()
    expect(request).toHaveBeenCalledExactlyOnceWith('/v1/rooms/assistant/project-inbox/site?linkId=report')
    const view = JSON.stringify(ui.toJSON())
    expect(view.match(/Checked five headings/g)).toHaveLength(1)
    expect(view.match(/Review all headings/g)).toHaveLength(1)
    const accept = button('Accept result')!.props.onClick
    await act(async () => { accept(); accept() })
    expect(request.mock.calls.filter(([, verb]) => verb === 'POST')).toEqual([[
      '/v1/rooms/site/workbench-links/report/accept', 'POST', { clientRequestId: expect.any(String), expectedRevision: 7 }
    ]])
    expect(props.inbox.refresh).toHaveBeenCalledTimes(1)
    expect(props.onJump).not.toHaveBeenCalled()
    expect(button('Accept result')).toBeUndefined()
    expect(JSON.stringify(ui.toJSON())).toContain('Accepted')
    act(() => button('View in chat')!.props.onClick())
    expect(props.onJump).toHaveBeenCalledWith('site', 'original')
  })

  it('drops open details when the project leaves the authorized groups', async () => {
    const props = panel([assistant, { ...project, links: [result] }])
    request.mockResolvedValue(detail)
    await act(async () => { ui = create(createElement(RoomProjectPanel, props)) })
    await selectResult()
    expect(button('Accept result')).toBeDefined()
    act(() => ui.update(createElement(RoomProjectPanel, { ...props, inbox: inbox([assistant]) })))
    expect(JSON.stringify(ui.toJSON())).not.toContain('Checked five headings')
    expect(button('Accept result')).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(1)
  })
})
