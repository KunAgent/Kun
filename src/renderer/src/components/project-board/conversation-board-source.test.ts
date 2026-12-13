// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProjectBoardCard } from '../../project-board/project-board-types'
import { useChatStore } from '../../store/chat-store'
import { openWorkspaceFileWithSystemDefault } from '../../lib/open-workspace-path'
import { openWorkerSession } from '../workers/worker-view-store'
import { activateThreadTurnTarget, prepareThreadTurnTarget } from '../chat/thread-turn-target'
import { boardSourceAction } from './conversation-board-source'

vi.mock('../workers/worker-view-store', () => ({ openWorkerSession: vi.fn() }))
vi.mock('../chat/thread-turn-target', () => ({ activateThreadTurnTarget: vi.fn(), prepareThreadTurnTarget: vi.fn() }))
vi.mock('../../lib/open-workspace-path', () => ({ openWorkspaceFileWithSystemDefault: vi.fn(async () => ({ ok: true })) }))
const card = (source: Partial<ProjectBoardCard['source']>, kind: ProjectBoardCard['kind'] = 'agent_dispatch'): ProjectBoardCard => ({
  id: 'card', kind, workspaceRoot: '/ws', title: 'Task', description: '', status: 'pending', category: 'other',
  priority: null, archived: false, updatedAt: '', source: { label: 'Dispatch', threadId: 'manager', ...source }
})
beforeEach(() => { useChatStore.setState({ activeThreadId: 'manager', blocks: [] }) })
afterEach(() => { vi.clearAllMocks(); document.body.replaceChildren(); useChatStore.setState({ activeThreadId: null }) })

it('opens the worker that asked, rather than the first worker assigned', () => {
  const action = boardSourceAction(card({ gateReason: 'question', questionWorkerId: 'second', workerIds: ['first', 'second'] }))
  expect(action?.labelKey).toBe('conversationBoardSourceQuestion')
  action?.open()
  expect(openWorkerSession).toHaveBeenCalledWith('second')
})

it('reveals an approval card without activating its controls', () => {
  const node = document.createElement('section')
  node.dataset.agentDispatchCard = ''; node.dataset.intentId = 'approval-id'
  node.scrollIntoView = vi.fn(); const clicked = vi.fn(); node.addEventListener('click', clicked)
  document.body.append(node)
  const action = boardSourceAction(card({ dispatchIntentId: 'approval-id', gateReason: 'approval', workerIds: ['first'] }))
  expect(action?.labelKey).toBe('conversationBoardSourceApproval')
  action?.open()
  expect(node.scrollIntoView).toHaveBeenCalledOnce()
  expect(clicked).not.toHaveBeenCalled(); expect(openWorkerSession).not.toHaveBeenCalled()
})

it('loads historical turns in place and ignores a late result after selection changes', async () => {
  const detail = { blocks: [], latestSeq: 0 } satisfies Awaited<ReturnType<typeof prepareThreadTurnTarget>>
  vi.mocked(prepareThreadTurnTarget).mockResolvedValue(detail)
  const action = boardSourceAction(card({ sourceTurnId: 'old-turn' }))
  expect(action?.labelKey).toBe('conversationBoardSourceTurn')
  action?.open(); await Promise.resolve()
  expect(activateThreadTurnTarget).toHaveBeenCalledWith('manager', 'old-turn', detail)
  action?.open(); useChatStore.setState({ activeThreadId: 'other' }); await Promise.resolve()
  expect(activateThreadTurnTarget).toHaveBeenCalledTimes(1)
  action?.open(); expect(prepareThreadTurnTarget).toHaveBeenCalledTimes(2)
})

it('uses the plan file or worker as actual destinations and otherwise omits the action', () => {
  const plan = boardSourceAction(card({ planRelativePath: '.kun/plan.md' }, 'thread_todo'))
  expect(plan?.labelKey).toBe('conversationBoardSourcePlanFile'); plan?.open()
  expect(openWorkspaceFileWithSystemDefault).toHaveBeenCalledWith('.kun/plan.md', '/ws')
  const worker = boardSourceAction(card({ gateReason: 'approval', workerIds: ['worker'] }))
  expect(worker?.labelKey).toBe('conversationBoardSourceWorker'); worker?.open()
  expect(openWorkerSession).toHaveBeenCalledWith('worker')
  expect(boardSourceAction(card({ dispatchIntentId: 'unknown' }))).toBeNull()
  expect(boardSourceAction(card({ threadId: 'other', workerIds: ['worker'] }))).toBeNull()
})
