// @vitest-environment jsdom
import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useConversationBoard } from '../../project-board/conversation-board-store'
import { projectBoardApi } from '../../project-board/project-board-api'
import type { ProjectBoardSnapshot } from '../../project-board/project-board-types'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import { OPEN_PROJECT_BOARD_PANEL_EVENT } from '../../topic-brief/topic-brief-types'
import { mountTracker } from '../workers/worker-test-fixtures'
import { TopicBriefCapsule } from './TopicBriefCapsule'

const { render, unmountAll } = mountTracker()
afterEach(async () => {
  await unmountAll(); vi.restoreAllMocks()
  useConversationBoard.setState(useConversationBoard.getInitialState())
  useTopicBriefStore.setState(useTopicBriefStore.getInitialState())
  useChatStore.setState({ runtimeConnection: useChatStore.getInitialState().runtimeConnection })
})

it('reads only the conversation snapshot, toggles the board and keeps the brief when no board cards exist', async () => {
  const snapshot: ProjectBoardSnapshot = { workspaceRoot: '/ws', revision: 1, truncated: false,
    counts: { pending: 1, total: 1, completed: 0, archived: 0, inProgress: 0 },
    cards: [{ id: 'card', kind: 'manual', workspaceRoot: '/ws', title: '', description: '', status: 'pending',
      category: 'other', priority: null, archived: false, updatedAt: '', source: { threadId: 'a', label: 'Manual' } }] }
  const load = vi.spyOn(projectBoardApi, 'snapshot').mockResolvedValueOnce(snapshot).mockResolvedValue({ ...snapshot, cards: [] })
  useChatStore.setState({ runtimeConnection: 'ready' })
  useTopicBriefStore.setState({ briefByThreadId: { b: { threadId: 'b', version: 1, revision: 1, autopilot: false,
    goal: 'My goal', progress: '', next: '', waitingOnYou: [], recentCompleted: [], compactionCount: 0, createdAt: '', updatedAt: '' } } })
  const view = (activeThreadId: string) => createElement(TopicBriefCapsule, { activeThreadId, workspaceRoot: '/ws', route: 'chat' })
  const renderer = await render(view('a'))
  const board = () => renderer.root.findByProps({ 'data-topic-board-pill': true })
  expect(board().findByType('span').children).toEqual(['1'])
  const onRequest = vi.fn()
  window.addEventListener(OPEN_PROJECT_BOARD_PANEL_EVENT, onRequest, { once: true })
  board().props.onClick()
  expect(onRequest.mock.calls[0][0].detail).toEqual({ threadId: 'a', toggle: true })
  await act(async () => renderer.update(view('b')))
  expect(board().findByType('span').children).toEqual(['0'])
  await act(async () => renderer.root.findByProps({ 'data-topic-brief-pill': true }).props.onClick())
  expect(renderer.root.findByType('p').children).toEqual(['My goal'])
  await act(async () => renderer.update(view('c')))
  expect(renderer.toJSON()).toBeNull()
  expect(load.mock.calls).toEqual(['a', 'b', 'c'].map(threadId => ['/ws', { threadId }]))
})
