// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { useChatStore } from '../../store/chat-store'
import { useTopicBriefStore } from '../../topic-brief/topic-brief-store'
import { useConversationBoard } from '../../project-board/conversation-board-store'
import { projectBoardApi } from '../../project-board/project-board-api'
import { PROJECT_BOARD_DRAG_MIME, type ProjectBoardCard, type ProjectBoardSnapshot } from '../../project-board/project-board-types'
import { ConversationBoardPanel } from './ConversationBoardPanel'
import zh from '../../locales/zh/common/project-board.json'

vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string, args: Record<string, string> = {}) =>
  ((zh as Record<string, string>)[key] ?? key).replace(/{{(\w+)}}/g, (_, k: string) => args[k] ?? '') }) }))
const workspace = '/project'
function card(id: string, threadId: string, status: ProjectBoardCard['status'] = 'pending'): ProjectBoardCard {
  return { id, workspaceRoot: workspace, title: id, status, kind: 'manual', description: '', priority: null,
    archived: false, updatedAt: '', category: 'other', source: { label: 'Manual', threadId } }
}
function page(cards: ProjectBoardCard[], revision = 1): ProjectBoardSnapshot {
  return { cards, revision, workspaceRoot: workspace, truncated: false,
    counts: { pending: 0, inProgress: 0, completed: 0, archived: 0, total: cards.length } }
}
function step(id: string, ordinal: number, status: ProjectBoardCard['status']): ProjectBoardCard {
  return { ...card(id, 'A', status), kind: 'thread_todo', source: { label: 'Plan', threadId: 'A',
    planId: 'p', planRelativePath: 'plans/多端验收.md', ordinal } }
}
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useChatStore.setState({ activeThreadId: 'A', workspaceRoot: workspace, runtimeConnection: 'ready', busy: false,
    threads: ['A', 'B'].map(id => ({ id, title: `会话 ${id}`, workspace, model: '', mode: 'agent', updatedAt: '' })) })
  useConversationBoard.setState({ scope: null, snapshot: null, loading: false, saving: false, error: null })
  useTopicBriefStore.getState().setBoardTarget(null)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
const mount = () => act(async () => root.render(createElement(ConversationBoardPanel)))
function button(text: string) {
  const match = Array.from(host.querySelectorAll('button')).find(node => node.textContent === text)
  if (!match) throw new Error(`Missing button: ${text}`)
  return match
}
async function typeInto(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('conversation side board', () => {
  it('puts only human gates first and keeps steps and quiet sections closed until searched or linked', async () => {
    const asking: ProjectBoardCard = { ...card('测试矩阵', 'A', 'in_progress'), kind: 'agent_dispatch',
      phase: 'needs_confirmation', source: { label: 'Dispatch', threadId: 'A', seq: 27,
        waitingOnYou: true, gateReason: 'question', question: '平板需要覆盖吗？' } }
    const review: ProjectBoardCard = { ...asking, id: 'review', title: '自动审查', source: {
      label: 'Dispatch', threadId: 'A', waitingOnYou: false, gateReason: 'review' } }
    const read = vi.spyOn(projectBoardApi, 'snapshot').mockResolvedValue(page([review, asking,
      step('旧基线', 0, 'completed'), step('正在复测', 1, 'in_progress'), step('仅在折叠步骤中', 2, 'pending'),
      card('稍后再做', 'A'), card('上一次交付', 'A', 'completed'), card('别的会话', 'B')]))
    await mount()
    expect(read).toHaveBeenCalledWith(workspace, { threadId: 'A' })
    expect([...host.querySelectorAll('section')].map(s => s.dataset.splitBoardColumn)).toEqual(['attention', 'running', 'pending', 'completed'])
    expect(host.querySelector('[data-split-board-column="attention"]')?.textContent).toContain('平板需要覆盖吗？')
    expect(host.querySelector('[data-split-board-column="attention"]')?.textContent).not.toContain('自动审查')
    expect(host.textContent).toContain('1 / 3 步已完成'); expect(host.textContent).toContain('当前：正在复测')
    expect(host.textContent).not.toContain('仅在折叠步骤中'); expect(host.textContent).not.toContain('上一次交付')
    expect(host.textContent).not.toContain('别的会话')
    await act(async () => button('搜索').click())
    const search = host.querySelector<HTMLInputElement>('input[type=search]')!
    await typeInto(search, '在折叠步骤'); expect(host.textContent).toContain('仅在折叠步骤中')
    expect(host.textContent).toContain('1 / 3 步已完成'); expect(host.textContent).not.toContain('自动审查')
    await typeInto(search, '别的会话'); expect(host.textContent).toContain('本会话没有匹配的任务或步骤')
    await act(async () => useTopicBriefStore.getState().setBoardTarget({ threadId: 'A', cardId: '上一次交付' }))
    expect(search.value).toBe(''); expect((document.activeElement as HTMLElement).dataset.splitBoardCardId).toBe('上一次交付')
  })

  it('removes old rows, errors, search, new-task draft and editor before a slow switch resolves; never requests a project fallback', async () => {
    let finishB!: (snapshot: ProjectBoardSnapshot) => void
    const read = vi.spyOn(projectBoardApi, 'snapshot').mockImplementation(async (_ws, options) => {
      if (options?.threadId === 'A') return page([card('A 私有任务', 'A', 'in_progress')])
      if (options?.threadId === 'B') return new Promise(resolve => { finishB = resolve })
      throw new Error('unscoped request')
    })
    await mount()
    await act(async () => button('搜索').click()); await typeInto(host.querySelector('input[type=search]')!, '私有')
    await act(async () => button('新建任务').click()); await typeInto(host.querySelector('input[required]')!, 'A 草稿')
    await act(async () => button('A 私有任务').click()); expect(host.querySelector('[role=dialog]')).not.toBeNull()
    await act(async () => useConversationBoard.setState({ error: 'A 错误' }))
    await act(async () => useChatStore.setState({ activeThreadId: 'B' }))
    expect(host.textContent).toContain('会话 B'); expect(host.textContent).toContain('正在读取')
    expect(host.textContent).not.toMatch(/A 私有任务|A 错误|本会话暂无任务/)
    expect(host.querySelector('input,[role=dialog]')).toBeNull()
    await act(async () => finishB(page([]))); expect(host.textContent).toContain('本会话暂无任务')
    await act(async () => useChatStore.setState({ activeThreadId: null }))
    expect(host.textContent).toContain('请先在左侧选择'); expect(button('新建任务').disabled).toBe(true)
    expect(read.mock.calls.map(call => call[1]?.threadId)).toEqual(['A', 'B'])
  })

  it('creates in the selected conversation, reveals the new task, and keeps drag references and archiving usable', async () => {
    useChatStore.setState({ activeThreadId: 'B' })
    vi.spyOn(projectBoardApi, 'snapshot').mockResolvedValue(page([]))
    const created = { ...card('manual:1', 'B'), title: '复核上线清单' }
    const create = vi.spyOn(projectBoardApi, 'createCard').mockResolvedValue(page([created], 2))
    const patch = vi.spyOn(projectBoardApi, 'patchCard').mockResolvedValue(page([], 3))
    await mount(); await act(async () => button('新建任务').click())
    await typeInto(host.querySelector('input[required]')!, '  复核上线清单  ')
    await act(async () => button('添加').click())
    expect(create).toHaveBeenCalledExactlyOnceWith({ workspace, threadId: 'B', expectedRevision: 1, title: created.title, status: 'pending' })
    expect(button(created.title)).toBeTruthy()
    const event = new Event('dragstart', { bubbles: true }), setData = vi.fn()
    Object.defineProperty(event, 'dataTransfer', { value: { setData } })
    host.querySelector('[data-split-board-card-id]')!.dispatchEvent(event)
    expect(setData.mock.calls[0]?.[0]).toBe(PROJECT_BOARD_DRAG_MIME)
    expect(JSON.parse(setData.mock.calls[0]![1])).toMatchObject({ workspaceRoot: workspace, cardIds: ['manual:1'] })
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="归档"]')!.click())
    expect(patch).toHaveBeenCalledExactlyOnceWith('manual:1', { workspace, threadId: 'B', expectedRevision: 2, archived: true })
    expect(host.textContent).toContain('本会话暂无任务')
  })
})
