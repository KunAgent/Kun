// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Room, SendRoomMessage, WatchCandidate, WatchCommand, WatchDashboard, WatchEntry } from '@shared/rooms-api'
import i18n from '../../i18n'
import { defaultManagedUntil, useWatchStore } from './session-watch'
import { useWatchLanguage } from './watch-language-entry'

const api = vi.hoisted(() => ({ request: vi.fn(), get: vi.fn() }))
vi.mock('./rooms-client', () => ({ roomsRequest: api.request, roomsClient: { get: api.get },
  roomRequestId: () => 'resolve', roomPath: (id: string) => `/v1/rooms/${id}` }))
const path = '/v1/rooms/kun/session-watch'
const chat = { roomId: 'kun', agentId: 'agent-default-kun' }
const room = { id: 'kun', conversationKind: 'user_agent', defaultMemberId: 'm',
  members: [{ id: 'm', enabled: true, participantAgentId: chat.agentId }] } as Room
const original = '帮我跟进一下 OCA 那个功能，别只看它说做完了。'
const message: SendRoomMessage = { body: original, clientRequestId: 'original-request', attachmentIds: [], mentionMemberIds: [], executionIntent: 'auto' }
const candidate = (threadId: string, title: string): WatchCandidate => ({ threadId, turnId: `${threadId}-1`, title,
  state: 'running', requirement: 'Original request, not a new instruction', workspace: 'app' })
const oca = candidate('a', 'OCA 插件一键导入')
const canvas = candidate('b', '画布多会话交互')
const sculta = candidate('c', 'Sculta 3D')
const entry = (extra: Partial<WatchEntry> = {}): WatchEntry => ({ ...oca, id: 'watch', revision: 1, batchId: 'batch',
  started: new Date().toISOString(), until: defaultManagedUntil(), target: 'auto', autoAnswer: false, autoRevise: false,
  rounds: 0, revisions: 0, status: 'running', summary: 'running', log: [], ...extra })
let root: Root, host: HTMLElement, dashboard: WatchDashboard, send: ReturnType<typeof useWatchLanguage>['send']
const commands = () => api.request.mock.calls.filter(([url, method]) => url === path && method === 'POST').map(call => call[2])
function Conversation({ value, external }: { value: Room; external: boolean }) {
  const watch = useWatchLanguage(value, external)
  send = watch.send
  return watch.receipt
}
function mount(value = room, external = false) {
  act(() => root.render(createElement(Conversation, { value, external })))
}
async function submit(body = original) {
  await act(async () => {
    const promise = send({ ...message, body })
    expect(promise).toBeInstanceOf(Promise)
    await promise
  })
}
const click = async (name: string) => {
  const button = Array.from(host.querySelectorAll('button')).find(el => el.textContent === name)!
  await act(async () => button.click())
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 25, 21, 31))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  dashboard = { entries: [], candidates: [oca, canvas, sculta] }
  api.get.mockResolvedValue({ room })
  api.request.mockImplementation(async (url: string, method: string, command: WatchCommand) => {
    if (url === '/v1/agents/chat-entry') return chat
    if (method === 'GET') return structuredClone(dashboard)
    if (command.action === 'start') dashboard.entries = [entry({ ...command.selections[0], until: command.until })]
    return { ok: true }
  })
  mount()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks()
  useWatchStore.setState({ intent: null, counts: null })
})

describe('Kun desktop DM send boundary', () => {
  it('uses the bound DM and exact turn, shows a receipt, views it and undoes only that watch using its latest revision', async () => {
    await submit()
    expect(api.get).toHaveBeenCalledWith('kun')
    expect(api.request.mock.calls.map(c => c[0])).toEqual(['/v1/agents/chat-entry', path + '?candidates=1', path, path])
    expect(commands()).toEqual([{ action: 'start', clientRequestId: message.clientRequestId, selections: [
      { threadId: 'a', turnId: 'a-1', target: 'auto' }], until: defaultManagedUntil(), autoAnswer: false, autoRevise: false }])
    expect(host.textContent).toContain(oca.title)
    expect(host.textContent).toContain('approval')
    await click('View watch')
    expect(useWatchStore.getState().intent).toEqual({ roomId: 'kun', entryId: 'watch' })
    dashboard.entries = [entry({ revision: 6, id: 'other', batchId: 'other' }), entry({ revision: 4 })]
    await click('Undo watch')
    expect(commands()[1]).toEqual({ action: 'decide', id: 'watch', decision: 'stop', revision: 4 })
    expect(host.textContent).toContain('unaffected')
  })

  it('binds a personal review instruction to its named task and confirms the restriction', async () => {
    await submit('帮我托管 OCA，但是设计稿出来以后让我看看')
    expect(commands()[0]).toMatchObject({ until: defaultManagedUntil(), selections: [
      { threadId: 'a', turnId: 'a-1', target: 'auto', requireReview: true }] })
    expect(host.textContent).toContain('wait for your approval')
  })

  it('reflects live criteria and removes undo when the original watch has already ended', async () => {
    await submit()
    const criteria = [{ text: 'Check plugin registration', status: 'pending' as const }]
    act(() => useWatchStore.setState({ counts: { roomId: room.id, needs: 0, active: 1, entries: [entry({ criteria })] } }))
    expect(host.textContent).toContain(criteria[0].text)
    act(() => useWatchStore.setState({ counts: { roomId: room.id, needs: 0, active: 0,
      entries: [entry({ status: 'completed', summary: 'Registration verified' })] } }))
    expect(host.textContent).toContain('Registration verified')
    expect(host.textContent).not.toContain('Undo watch')
    expect(commands()).toHaveLength(1)
  })

  it('opens an existing active watch, even if the thread fell off the candidate list', async () => {
    dashboard.entries = [entry({ status: 'paused' })]
    dashboard.candidates = []
    await submit()
    expect(commands()).toEqual([])
    expect(useWatchStore.getState().intent).toEqual({ roomId: 'kun', entryId: 'watch' })
  })

  it('drafts per topic, sends no chat or watch command and can restore the exact wording after cancel', async () => {
    const body = '画布那份帮我审一遍，缺什么让它改好，等我看过再写代码。Sculta 那条只看有没有遗漏。都跟到明早八点'
    await submit(body)
    expect(commands()).toEqual([])
    expect(useWatchStore.getState().intent).toEqual({ roomId: 'kun', draft: { until: new Date(2026, 11, 26, 8).toISOString(),
      selections: [{ threadId: 'b', turnId: 'b-1', target: 'auto', requireReview: true }, { threadId: 'c', turnId: 'c-1', target: 'inspect' }] } })
    const restored = vi.fn()
    window.addEventListener('kun-room-proposal-draft', restored, { once: true })
    await click('Restore message')
    expect(restored.mock.calls[0][0].detail).toEqual({ roomId: room.id, body })
    expect(host.textContent).toBe('')
  })

  it.each([
    ['这个需求你帮我全程盯着，做好了告诉我。', 'one', false],
    ['这个功能你替我决定就好', 'one', false],
    ['帮我跟进，但是设计稿出来以后让我看看', 'one', true],
    ['这几个需求都交给你，明天我来看结果。', 'many', false],
    ['只要不涉及发布，其他的你自己处理。', 'one', false]
  ] as const)('asks for scope without guessing or submitting: %s', async (body, pick, review) => {
    dashboard.entries = [entry()]
    dashboard.candidates[2] = { ...sculta, observeOnly: true }
    await submit(body)
    expect(commands()).toEqual([])
    expect(useWatchStore.getState().intent?.draft).toEqual({ pick, until: defaultManagedUntil(), selections: [
      { threadId: 'b', turnId: 'b-1', target: 'auto', ...(review ? { requireReview: true } : {}) }] })
    expect(host.textContent).toContain('Only confirmed selections')
  })

  it('offers alternatives without selecting or starting any', async () => {
    dashboard.candidates.push(candidate('d', '画布状态与渲染逻辑'))
    await submit('帮我跟进画布那个')
    expect(useWatchStore.getState().intent?.draft).toEqual({ ambiguous: true, until: defaultManagedUntil(), selections: [
      { threadId: 'b', turnId: 'b-1', target: 'auto' }, { threadId: 'd', turnId: 'd-1', target: 'auto' }] })
    expect(commands()).toEqual([])
  })

  it('rejects missing, partial and restricted matches to retain the input; does not silently downgrade to notify', async () => {
    dashboard.candidates = [{ ...oca, observeOnly: true }]
    await expect(send({ ...message, body: 'Watch Missing and OCA' })).rejects.toThrow('Missing')
    await expect(send(message)).rejects.toThrow('cannot be reviewed')
    expect(commands()).toEqual([])
    await submit('Watch OCA, only notify me when done')
    expect(commands()[0].selections[0].target).toBe('notify')
    expect(host.textContent).toContain('only notify')
    expect(host.textContent).not.toContain(oca.requirement)
  })

  it('leaves ordinary messages, attachments, references and replies on the original send path', () => {
    for (const patch of [{ body: '不要帮我跟进 OCA' }, { body: 'How can I follow up on OCA?' }, { replyToMessageId: 'id' },
      { rootRequestId: 'root' }, { taskId: 'task' }, { attachmentIds: ['file'] }, { references: [{}] },
      { repositoryId: 'repo' }, { executionIntent: 'discussion' }, { executionIntent: 'execute' }, { mentionMemberIds: ['m'] },
      { designatedAgentIds: ['other'] }, { executionAgentId: 'other' }]) expect(send({ ...message, ...patch } as SendRoomMessage)).toBeUndefined()
    expect(send(message, [{}])).toBeUndefined()
    expect(api.request).not.toHaveBeenCalled()
  })

  it('does not intercept other agents, groups, archived chats, external agents or remote web', () => {
    for (const patch of [{ conversationKind: 'group' }, { archivedAt: 'now' }, { deletedAt: 'now' },
      { members: [{ id: 'm', enabled: true, participantAgentId: 'other' }] }, { defaultMemberId: 'unknown' }]) {
      mount({ ...room, ...patch } as Room)
      expect(send(message)).toBeUndefined()
    }
    mount(room, true)
    expect(send(message)).toBeUndefined()
    vi.stubGlobal('kunGui', { isRemoteWeb: true })
    mount()
    expect(send(message)).toBeUndefined()
    expect(api.request).not.toHaveBeenCalled()
  })

  it('never follows the fallback DM on a different binding, or leaks a late result after a room change', async () => {
    api.request.mockResolvedValueOnce({ ...chat, roomId: 'other' })
    await expect(send(message)).rejects.toThrow()
    expect(api.get).not.toHaveBeenCalled()
    const late = send(message)
    mount({ ...room, id: 'different' })
    await expect(late).rejects.toThrow()
    expect(host.textContent).toBe('')
    expect(commands()).toEqual([])
  })

  it('reconciles an uncertain start without a second POST, never offering undo for an unconfirmed creation', async () => {
    api.request.mockResolvedValueOnce(chat).mockResolvedValueOnce(dashboard).mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ entries: [entry()], candidates: [] })
    await submit()
    expect(commands()).toHaveLength(1)
    expect(useWatchStore.getState().intent).toEqual({ roomId: 'kun', entryId: 'watch' })
    expect(host.textContent).toBe('')
  })
})
