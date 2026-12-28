// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WatchCommand, WatchEntry, WatchCandidate } from '@shared/rooms-api'
import i18n from '../../i18n'
import { SessionWatchButton } from './SessionWatchButton'
import { SessionWatchHost } from './SessionWatchHost'
import { publishRoomEvent } from './room-event-listeners'
import { publishWatchCounts, useWatchStore } from './session-watch'

const api = vi.hoisted(() => ({ request: vi.fn(), get: vi.fn(), open: vi.fn(),
  state: { route: 'chat', activeThreadId: 'a&b', currentTurnId: 'original', threads: [] } }))
vi.mock('../../store/chat-store', () => ({ useChatStore: (select: (s: typeof api.state) => unknown) => select(api.state) }))
vi.mock('./rooms-client', () => ({ roomsRequest: api.request, roomsClient: { get: api.get },
  roomRequestId: () => 'request', roomPath: (id: string) => `/v1/rooms/${id}` }))

const chat = { agentId: 'agent-default-kun', roomId: 'kun' }
const path = '/v1/rooms/kun/session-watch'
const candidate: WatchCandidate = { title: 'Import', requirement: 'Show icon', state: 'running', workspace: '/app', threadId: 'a&b', turnId: 'original' }
const entry = (extra: Partial<WatchEntry> = {}): WatchEntry => ({
  ...candidate, id: 'one', revision: 2, batchId: 'batch', started: new Date().toISOString(), until: new Date(Date.now() + 60000).toISOString(),
  status: 'running', summary: 'Waiting for work', rounds: 0, revisions: 0, autoAnswer: false, autoRevise: false, target: 'auto',
  criteria: [{ text: 'Can import', status: 'passed' }, { text: 'Show icon', status: 'missing' }], log: [], ...extra
})
let root: Root, host: HTMLDivElement, entries: WatchEntry[], candidates: WatchCandidate[]
const button = () => host.querySelector<HTMLButtonElement>('.session-watch-button')!
const commands = () => api.request.mock.calls.filter(([url, method]) => url === path && method === 'POST').map(call => call[2])
const render = async (withHost = false) => {
  await act(async () => root.render(createElement(Fragment, null,
    withHost && createElement(SessionWatchHost, { runtimeReady: true, onOpenThread: api.open }),
    createElement(SessionWatchButton, { threadId: candidate.threadId }))))
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host)
  vi.clearAllMocks(); entries = []; candidates = [candidate]
  api.state.route = 'chat'; api.state.currentTurnId = 'original'
  api.get.mockResolvedValue({ room: { id: 'kun', conversationKind: 'user_agent', defaultMemberId: 'm', members: [{ id: 'm', enabled: true, participantAgentId: chat.agentId }] } })
  api.request.mockImplementation(async (url: string, method: string, command: WatchCommand) => {
    if (url === '/v1/agents/chat-entry') return chat
    if (method !== 'POST') return { candidates, entries }
    if (command.action === 'start') entries = [entry({ until: command.until })]
    if (command.action === 'decide' && command.decision === 'stop') entries = []
    return { ok: true }
  })
})
afterEach(() => {
  act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers()
  useWatchStore.setState({ intent: null, counts: null })
})

it('starts this turn once without a setup modal and undoes only the matching follow-up', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 25, 14, 15, 32))
  await render()
  expect(button().dataset.tooltip).toContain('24 hours')
  expect(button().textContent).toBe('Auto follow-up')
  await act(async () => { button().click(); button().click() })
  expect(commands()).toEqual([{ action: 'start', clientRequestId: 'request', until: expect.any(String), autoAnswer: false, autoRevise: false,
    selections: [{ threadId: 'a&b', turnId: 'original', target: 'auto' }] }])
  expect(api.request.mock.calls[1][0]).toBe(path + '?candidates=1&threadId=a%26b')
  expect(Date.parse(commands()[0].until)).toBe(Date.now() + 86400000)
  expect(document.querySelector('.sw-quick')?.textContent).toContain('Show icon')
  expect(useWatchStore.getState().intent).toBeNull()
  expect(button().textContent).toBe('Following up')
  entries = [entry({ revision: 4 })]
  await act(async () => document.querySelector<HTMLButtonElement>('.sw-quick footer button:last-child')!.click())
  expect(commands()[1]).toEqual({ action: 'decide', id: 'one', revision: 4, decision: 'stop' })
  expect(button().textContent).toBe('Auto follow-up')
})

it('shows the live verdict and opens an existing entry instead of starting over', async () => {
  publishWatchCounts('kun', [entry({ stage: 'repairing' })])
  await render()
  expect(button().textContent).toBe('Fixing gaps · 1/2')
  act(() => publishWatchCounts('kun', [entry({ stage: 'accepted', status: 'completed',
    criteria: [{ text: 'Can import', status: 'passed' }, { text: 'Show icon', status: 'passed' }] })]))
  expect(button().textContent).toBe('Verified · 2/2')
  await act(async () => button().click())
  expect(useWatchStore.getState().intent).toEqual({ roomId: 'kun', entryId: 'one' })
  expect(api.request).not.toHaveBeenCalled()
})

it.each([{ turnId: 'newer' }, { observeOnly: true }, { threadId: 'unrelated' }])('fails closed instead of switching target: %o', async patch => {
  candidates = [{ ...candidate, ...patch }]
  await render()
  await act(async () => button().click())
  expect(commands()).toHaveLength(0)
  expect(document.querySelector('.sw-quick [role=alert]')).toBeTruthy()
})

it('aborts before submission if the user leaves Code while resolving the room', async () => {
  let done!: (value: typeof chat) => void
  api.request.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await render()
  act(() => button().click())
  api.state.route = 'agent-chat'
  await render()
  expect(button()).toBeNull()
  await act(async () => done(chat))
  api.state.route = 'chat'; await render()
  expect(commands()).toHaveLength(0)
  expect(button().disabled).toBe(false)
})

it('keeps status current with the sidebar closed without scanning sessions or other private chats', async () => {
  vi.useFakeTimers()
  entries = [entry({ stage: 'checking' })]
  await render(true)
  expect(button().textContent).toBe('Reviewing · 1/2')
  entries = [entry({ stage: 'unverified', status: 'waiting' })]
  publishRoomEvent({ roomId: 'other', kind: 'session_watch.changed', seq: 1 })
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(button().textContent).toBe('Reviewing · 1/2')
  publishRoomEvent({ roomId: 'kun', kind: 'session_watch.changed', seq: 2 })
  await act(async () => vi.advanceTimersByTimeAsync(300))
  expect(button().textContent).toBe('Unverified · 1/2')
  expect(api.request.mock.calls.map(([url, method]) => [url, method])).toEqual([['/v1/agents/chat-entry', 'GET'], [path, 'GET'], [path, 'GET']])
})

it('reflects automatic decisions, execution and recovery without signaling a user decision', async () => {
  await render()
  for (const [stage, label] of [['deciding', 'Deciding'], ['advancing', 'Advancing'], ['recovering', 'Recovering']] as const) {
    act(() => publishWatchCounts('kun', [entry({ stage })]))
    expect(button().textContent).toBe(`${label} · 1/2`)
    expect(useWatchStore.getState().counts?.needs).toBe(0)
  }
})
