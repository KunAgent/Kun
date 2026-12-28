import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KUN_DEFAULT_AGENT_ID, type Room } from '@shared/rooms-api'
import i18n from '../../i18n'
import { ProjectChoiceDiscussion, RoomProjectHandoff, projectHandoffDrafts } from './RoomProjectActions'
import { projectCreationGoal, projectRows, projectSurface, type ProjectGroup } from './room-project-inbox'

const request = vi.hoisted(() => vi.fn())
vi.mock('./rooms-client', async original => ({ ...await original<typeof import('./rooms-client')>(), roomsRequest: request }))
vi.mock('./RoomModal', () => ({ RoomModal: ({ children }: { children: unknown }) => createElement('div', {}, children as never) }))

const groups: ProjectGroup[] = [
  { name: '小 Kun', roomId: 'assistant', revision: 1, links: [], direct: 0 },
  { name: '官网运营', roomId: 'website', revision: 3, links: [], priority: 1, direct: 0 },
  { name: '竞品研究', roomId: 'research', revision: 7, links: [], priority: 2, direct: 0 }
]
const goal = '请让官网运营校对首页。再帮我跟进竞品研究的定价差异'

describe('project conversation actions', () => {
  let ui: ReactTestRenderer | undefined
  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    await i18n.changeLanguage('en')
    request.mockReset()
  })
  afterEach(() => { if (ui) act(() => ui?.unmount()); ui = undefined })

  it('does not infer a portfolio from Code, external, group or archived conversations', () => {
    const room = { conversationKind: 'user_agent', members: [{ participantAgentId: KUN_DEFAULT_AGENT_ID }] } as Room
    expect(projectSurface('agent-chat', false, room, false)).toBe('kun')
    expect(projectSurface('agent-chat', true, room, false)).toBeUndefined()
    expect(projectSurface('agent-chat', false, room, true)).toBeUndefined()
    expect(projectSurface('agent-chat', false, { ...room, archivedAt: 'then' }, false)).toBeUndefined()
    expect(projectSurface('agent-chat', false, { ...room, conversationKind: 'group' }, false)).toBeUndefined()
    expect(projectSurface('chat', false, room, false)).toBeUndefined()
    expect(projectCreationGoal('帮我创建一个项目：整理竞品材料')).toBe('整理竞品材料')
    expect(projectCreationGoal('如何创建项目')).toBeUndefined()
  })

  it('counts direct decisions, deferred tasks, failed work and accepted results separately', () => {
    const links = (['needs_attention', 'failed', 'running', 'completed', 'cancelled'] as const).map((status, index) => ({
      id: String(index), status, revision: 1, messageId: 'message', title: status, updatedAt: 'now',
      snoozedUntil: index === 0 ? '2026-03-03T01:00:00Z' : undefined, acceptedAt: index === 3 ? 'then' : undefined
    }))
    const { counts, sections } = projectRows([{ ...groups[1], direct: 2, links }], Date.parse('2026-03-02T12:00:00Z'))
    expect(counts).toEqual({ all: 6, needs: 3, running: 1, results: 1, planned: 1 })
    expect(sections[0].rows.map(row => row.category)).toEqual(['needs', 'needs', 'running', 'planned', 'results'])
  })

  it('suggests only unambiguous project drafts and never makes a request from the matcher', () => {
    expect(projectHandoffDrafts(goal, groups).map(draft => draft.roomId)).toEqual(['website', 'research'])
    expect(projectHandoffDrafts('请让官网运营与竞品研究一起评审', groups)).toEqual([])
    expect(projectHandoffDrafts('请让官网运营校对首页？', groups)).toEqual([])
    expect(projectHandoffDrafts('请让官网运营校对首页', [...groups, { ...groups[1], roomId: 'duplicate' }])).toEqual([])
    expect(projectHandoffDrafts(goal, [groups[1], { ...groups[2], paused: true }])).toEqual([])
    expect(projectHandoffDrafts('想聊聊官网运营', groups)).toEqual([])
    expect(request).not.toHaveBeenCalled()
  })

  it('sends only the edited item, locks double clicks and restores unsent text on cancel', async () => {
    const drafts = projectHandoffDrafts(goal, groups)
    const props = { sourceId: 'assistant', drafts, groups, onClose: vi.fn(), onOpen: vi.fn(), onUpdated: vi.fn(async () => {}) }
    request.mockResolvedValue({ messageId: 'sent' })
    await act(async () => { ui = create(createElement(RoomProjectHandoff, props)) })
    const buttons = () => ui!.root.findAllByType('button')
    act(() => ui!.root.findAllByType('textarea')[0].props.onChange({ target: { value: 'Only proofread the title' } }))
    expect(request).not.toHaveBeenCalled()
    const confirm = buttons()[0].props.onClick
    await act(async () => { confirm(); confirm() })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('/v1/rooms/assistant/project-inbox/website/handoff', 'POST', {
      clientRequestId: expect.any(String), expectedRevision: 3, body: 'Only proofread the title'
    })
    await act(async () => ui!.update(createElement(RoomProjectHandoff, { ...props, groups: groups.slice(0, 2) })))
    expect(buttons()[0].props.disabled).toBe(true)
    act(() => buttons().at(-1)!.props.onClick())
    expect(props.onClose).toHaveBeenCalledWith(drafts[1].body)
  })

  it('sends the question to a scoped explanation, never to user-inputs', async () => {
    request.mockResolvedValue({ answer: 'Manual retries avoid duplicates.' })
    await act(async () => { ui = create(createElement(ProjectChoiceDiscussion, {
      sourceId: 'assistant', selection: { roomId: 'website', linkId: 'link' }, inputId: 'pending'
    })) })
    act(() => ui!.root.findByType('textarea').props.onChange({ target: { value: ' Why? ' } }))
    await act(async () => ui!.root.findByType('button').props.onClick())
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('/v1/rooms/assistant/project-inbox/website/explain', 'POST', {
      inputId: 'pending', linkId: 'link', question: 'Why?'
    }, expect.any(AbortSignal))
    expect(JSON.stringify(ui!.toJSON())).toContain('Manual retries avoid duplicates.')
  })
})
