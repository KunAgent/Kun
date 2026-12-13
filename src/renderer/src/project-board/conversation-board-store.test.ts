import { afterEach, expect, it, vi } from 'vitest'
import { useConversationBoard } from './conversation-board-store'
import { projectBoardApi } from './project-board-api'
import type { ProjectBoardCard, ProjectBoardSnapshot } from './project-board-types'

const a = { workspace: '/project', threadId: 'A' }
const b = { ...a, threadId: 'B' }
function page(threadId: string, id: string, cursor?: string): ProjectBoardSnapshot {
  const card: ProjectBoardCard = { id, title: id, workspaceRoot: a.workspace, kind: 'manual',
    category: 'other', priority: null, status: 'pending', archived: false, updatedAt: '',
    description: '', source: { label: 'Manual', threadId } }
  return { workspaceRoot: a.workspace, revision: 1, truncated: !!cursor, nextCursor: cursor, cards: [card],
    counts: { pending: 1, completed: 0, inProgress: 0, archived: 0, total: 1 } }
}
function deferredPage() {
  let deliver!: (page: ProjectBoardSnapshot) => void
  const promise = new Promise<ProjectBoardSnapshot>(resolve => { deliver = resolve })
  return { promise, deliver }
}
afterEach(() => {
  vi.restoreAllMocks()
  useConversationBoard.setState({ scope: null, snapshot: null, loading: false, saving: false, error: null })
})

it('does not publish a late page from the first visit after A → B → A', async () => {
  const late = deferredPage()
  const read = vi.spyOn(projectBoardApi, 'snapshot').mockResolvedValueOnce(page('A', 'old', 'page-2'))
    .mockReturnValueOnce(late.promise).mockResolvedValueOnce(page('B', 'B-only')).mockResolvedValueOnce(page('A', 'new'))
  const { load } = useConversationBoard.getState()
  const first = load(a)
  await vi.waitFor(() => expect(read).toHaveBeenCalledWith(a.workspace, { threadId: 'A', cursor: 'page-2' }))
  await load(b); await load(a)
  late.deliver(page('A', 'outdated')); await first
  expect(useConversationBoard.getState().snapshot?.cards.map(card => card.title)).toEqual(['new'])
  expect(read.mock.calls.map(([, options]) => options?.threadId)).toEqual(['A', 'A', 'B', 'A'])
})

it('sends a write to its original conversation but never replaces the next board with its response', async () => {
  vi.spyOn(projectBoardApi, 'snapshot').mockResolvedValueOnce(page('A', 'old')).mockResolvedValueOnce(page('B', 'B-only'))
  const { load, change } = useConversationBoard.getState(), late = deferredPage()
  await load(a)
  const write = vi.fn(() => late.promise), pendingWrite = change(a, write)
  expect(write).toHaveBeenCalledWith({ ...a, expectedRevision: 1 })
  await load(b); late.deliver(page('A', 'saved')); expect(await pendingWrite).toBe(false)
  expect(useConversationBoard.getState()).toMatchObject({ scope: b, saving: false, snapshot: { cards: [{ id: 'B-only' }] } })
})
