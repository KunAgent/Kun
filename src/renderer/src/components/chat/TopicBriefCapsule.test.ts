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
import { ConversationBoardOpenContext } from '../../project-board/ConversationBoardOpenContext'
import { useTopicBriefCapsule } from './TopicBriefCapsule'
import { FloatingComposer } from './FloatingComposer'

function TopicTools({ activeThreadId }: { activeThreadId: string }) {
  const topic = useTopicBriefCapsule({ activeThreadId, workspaceRoot: '/ws', route: 'chat' })
  return topic ? createElement('div', null, topic.sheet, topic.controls) : null
}

const { render, unmountAll } = mountTracker()
afterEach(async () => {
  await unmountAll(); vi.restoreAllMocks()
  useConversationBoard.setState(useConversationBoard.getInitialState())
  useTopicBriefStore.setState(useTopicBriefStore.getInitialState())
  useChatStore.setState({ runtimeConnection: useChatStore.getInitialState().runtimeConnection })
})

it('keeps topic actions after permissions and opens the sheet outside the toolbar', async () => {
  vi.stubGlobal('kunGui', { getSettings: async () => ({}) })
  const route = useChatStore.getState().route
  useChatStore.setState({ route: 'chat' })
  useTopicBriefStore.setState({ loadBrief: async () => null, briefByThreadId: {
    a: { threadId: 'a', version: 1, revision: 1, autopilot: false, goal: 'Review', progress: '',
      next: '', waitingOnYou: [], recentCompleted: [], compactionCount: 0, createdAt: '', updatedAt: '' }
  } })
  try {
    const renderer = await render(createElement(FloatingComposer, {
      activeThreadIdOverride: 'a', input: '', setInput: vi.fn(), mode: 'agent', setMode: vi.fn(),
      busy: false, runtimeReady: true, hasActiveThread: true, composerModel: '', composerPickList: [],
      onComposerModelChange: vi.fn(), queuedMessages: [], onRemoveQueuedMessage: vi.fn(),
      onSend: vi.fn(), onInterrupt: vi.fn(), onExecutionSettingsChange: vi.fn(),
      executionSettings: { approvalPolicy: 'auto', sandboxMode: 'danger-full-access', approvalReviewer: 'user' }
    }))
    const start = renderer.root.find(node => node.type === 'div' && node.props.className?.includes('ds-composer-toolbar-start'))
    const tools = start.findByProps({ 'data-topic-brief-host': true })
    expect(start.children.at(-1)).toBe(tools)
    expect(start.find(node => node.type === 'button' && node.props.className?.includes('ds-composer-permission-button'))).toBeTruthy()
    const flow = renderer.root.findByProps({ 'data-composer-flow-panel-stack': true })
    expect(flow.findAllByProps({ 'data-topic-brief-sheet': true })).toHaveLength(0)
    const brief = tools.findByProps({ 'data-topic-brief-pill': true })
    expect(brief.props['aria-expanded']).toBe(false)
    await act(async () => brief.props.onClick())
    expect(brief.props['aria-expanded']).toBe(true)
    expect(start.findAllByProps({ 'data-topic-brief-sheet': true })).toHaveLength(0)
    expect(flow.findByProps({ 'data-topic-brief-sheet': true }).props.role).toBe('dialog')
    await act(async () => brief.props.onClick())
    expect(brief.props['aria-expanded']).toBe(false)
    expect(flow.findAllByProps({ 'data-topic-brief-sheet': true })).toHaveLength(0)
  } finally {
    await unmountAll()
    vi.unstubAllGlobals()
    useChatStore.setState({ route })
  }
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
  const view = (activeThreadId: string, value = false) => createElement(
    ConversationBoardOpenContext.Provider, { value }, createElement(TopicTools, { activeThreadId })
  )
  const renderer = await render(view('a'))
  const board = () => renderer.root.findByProps({ 'data-topic-board-pill': true })
  const count = () => board().findByProps({ className: 'ds-topic-count' }).children
  expect(count()).toEqual(['1'])
  expect(board().props['aria-pressed']).toBe(false)
  const onRequest = vi.fn()
  window.addEventListener(OPEN_PROJECT_BOARD_PANEL_EVENT, onRequest, { once: true })
  board().props.onClick()
  expect(onRequest.mock.calls[0][0].detail).toEqual({ threadId: 'a', toggle: true })
  await act(async () => renderer.update(view('a', true)))
  expect(board().props['aria-pressed']).toBe(true)
  await act(async () => renderer.update(view('b')))
  expect(count()).toEqual(['0'])
  await act(async () => renderer.root.findByProps({ 'data-topic-brief-pill': true }).props.onClick())
  expect(renderer.root.findByType('p').children).toEqual(['My goal'])
  await act(async () => renderer.update(view('c')))
  expect(renderer.toJSON()).toBeNull()
  expect(load.mock.calls).toEqual(['a', 'b', 'c'].map(threadId => ['/ws', { threadId }]))
})
