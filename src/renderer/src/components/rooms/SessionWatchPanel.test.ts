// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WatchCandidate, WatchDashboard, WatchEntry } from '@shared/rooms-api'
import i18n from '../../i18n'
import SessionWatchPanel from './SessionWatchPanel'
import { publishRoomEvent } from './room-event-listeners'
import { SessionWatchEntry } from './SessionWatchHost'
import { resolveWatchRoom, useWatchStore, watchDecision, type WatchIntent } from './session-watch'

const api = vi.hoisted(() => ({ request: vi.fn(), get: vi.fn(), open: vi.fn(), close: vi.fn() }))
vi.mock('./rooms-client', () => ({ roomsRequest: api.request, roomsClient: { get: api.get },
  roomRequestId: () => 'request', roomPath: (id: string) => `/v1/rooms/${id}` }))

const chat = { agentId: 'agent-default-kun', roomId: 'kun' }
const path = '/v1/rooms/kun/session-watch'
const candidate: WatchCandidate = { title: 'Login', requirement: 'Review this', state: 'running', workspace: '/app', threadId: 'a&b', turnId: 'turn' }
const entry = (extra: Partial<WatchEntry> = {}): WatchEntry => ({
  ...candidate, id: '1', revision: 3, batchId: 'b', started: new Date().toISOString(), until: new Date(Date.now() + 60000).toISOString(),
  status: 'review', summary: 'Ready', rounds: 1, revisions: 1, autoAnswer: false, autoRevise: false, target: 'review',
  design: { title: 'Desktop', screens: [{ name: 'Form', relativePath: 'form.html', width: 600, height: 800 }], version: 2, digest: 'v2hash', documentId: 'doc' },
  log: [{ kind: 'review', at: new Date().toISOString(), text: 'No visual check' }], ...extra
})
let root: Root, host: HTMLDivElement, data: WatchDashboard
const mount = async (intent: WatchIntent = {}) => {
  await act(async () => root.render(createElement(SessionWatchPanel, { intent, onClose: api.close, onOpenThread: api.open })))
}
const button = (name: string) => Array.from(document.querySelectorAll('button')).find(el => el.textContent?.includes(name))!
const click = async (el: HTMLElement) => { await act(async () => el.click()) }
const commands = () => api.request.mock.calls.filter(([url, method]) => url === path && method === 'POST').map(call => call[2])
function change(el: HTMLSelectElement | HTMLTextAreaElement | HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('en')
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host)
  Object.assign(HTMLDialogElement.prototype, { showModal: vi.fn(), close: vi.fn() })
  vi.clearAllMocks()
  data = { entries: [entry()], candidates: [] }
  api.get.mockResolvedValue({ room: { id: 'kun', conversationKind: 'user_agent', defaultMemberId: 'm', members: [{ id: 'm', enabled: true, participantAgentId: chat.agentId }] } })
  api.request.mockImplementation(async (url: string, method: string) => url === '/v1/agents/chat-entry' ? chat : method === 'POST' ? { ok: true } : data)
})
afterEach(() => {
  act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers()
  useWatchStore.setState({ intent: null, counts: null })
})

describe('session watch scope', () => {
  it('rejects another DM, wrong agent and archived rooms and never falls back', async () => {
    await expect(resolveWatchRoom('other')).rejects.toThrow()
    api.request.mockResolvedValueOnce({ ...chat, agentId: 'other' })
    await expect(resolveWatchRoom()).rejects.toThrow()
    api.get.mockResolvedValueOnce({ room: { id: 'kun', conversationKind: 'user_agent', archivedAt: 'today' } })
    await mount()
    expect(document.querySelector('[role=alert]')).toBeTruthy()
    expect(api.request.mock.calls.every(([url]) => url === '/v1/agents/chat-entry')).toBe(true)
  })

  it('shows the private-chat shortcut only on the actual chat entry', async () => {
    await act(async () => root.render(createElement(SessionWatchEntry, { roomId: 'other' })))
    expect(host.childElementCount).toBe(0)
    await act(async () => root.render(createElement(SessionWatchEntry, { roomId: 'kun' })))
    await click(button('Auto follow-up'))
    expect(useWatchStore.getState().intent).toEqual({ roomId: 'kun' })
  })

  it('preselects only the requested session, restricts observe-only and asks before verification', async () => {
    data = { entries: [], candidates: [candidate, { ...candidate, threadId: 'other', turnId: 'second', observeOnly: true }] }
    await mount({ threadId: candidate.threadId })
    expect(api.request.mock.calls.at(-1)?.[0]).toBe(path + '?candidates=1&threadId=a%26b')
    const checks = document.querySelectorAll<HTMLInputElement>('.sw-choice input[name=watch-session]')
    expect([...checks].map(el => el.checked)).toEqual([true, false])
    await click(checks[1])
    const targets = document.querySelectorAll('select')
    expect(targets[1].disabled).toBe(true)
    expect(targets[0].value).toBe('auto')
    expect(document.querySelector('.sw-prefs')).toBeNull()
    change(targets[0], 'verify')
    expect(button('Start follow-up').disabled).toBe(true)
    await click(document.querySelector<HTMLInputElement>('label.sw-note input')!)
    expect(commands()).toHaveLength(0)
    await click(button('Start follow-up'))
    expect(commands()).toEqual([expect.objectContaining({ action: 'start', autoAnswer: false, autoRevise: false,
      selections: [{ threadId: 'other', turnId: 'second', target: 'notify' }, { threadId: 'a&b', turnId: 'turn', target: 'verify' }] })])
    expect(api.request.mock.calls.at(-1)?.slice(0, 2)).toEqual([path, 'GET'])
  })

  it.each(['one', 'many'] as const)('requires an explicit selection for a %s-session DM handoff', async pick => {
    const other = { ...candidate, threadId: 'second', turnId: 'another', title: 'Home' }
    data = { entries: [], candidates: [candidate, other] }
    const selections = data.candidates.map(({ threadId, turnId }) => ({ threadId, turnId, target: 'auto' as const, requireReview: true }))
    await mount({ draft: { pick, selections, until: new Date(Date.now() + 60000).toISOString() } })
    const choices = Array.from(document.querySelectorAll<HTMLInputElement>('input[name=watch-session]'))
    expect(choices.map(input => input.checked)).toEqual([false, false])
    expect(button('Start follow-up').disabled).toBe(true)
    await click(choices[0]); await click(choices[1])
    expect(commands()).toEqual([])
    await click(button('Start follow-up'))
    expect(commands()[0].selections).toEqual(pick === 'one' ? [selections[1]] : selections)
  })

  it('never preselects unrelated sessions or lets a past or distant deadline through', async () => {
    data = { entries: [], candidates: [candidate] }
    await mount({ threadId: 'missing' })
    expect(button('Start follow-up').disabled).toBe(true)
    await click(document.querySelector<HTMLInputElement>('.sw-choice input[name=watch-session]')!)
    const input = document.querySelector<HTMLInputElement>('[type=datetime-local]')!
    for (const date of ['2000-05-01T12:00', '2099-05-01T12:00']) {
      change(input, date)
      expect(button('Start follow-up').disabled).toBe(true)
    }
  })
})

describe('watch decisions and handoff', () => {
  it('refreshes only for this room and drops stale controls on a new revision', async () => {
    vi.useFakeTimers()
    await mount({ entryId: '1' })
    change(document.querySelector('textarea')!, 'For v2 only')
    data = { entries: [entry({ revision: 5, target: 'design' })], candidates: [] }
    const emit = async (roomId: string) => {
      publishRoomEvent({ seq: 1, roomId, kind: 'session_watch.changed' })
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    }
    await emit('other')
    expect(button('Approve v2')).toBeTruthy()
    await click(button('Approve v2'))
    expect(button('Confirm implementation of v2')).toBeTruthy()
    await emit('kun')
    expect(button('Confirm implementation of v2')).toBeUndefined()
    expect(button('Approve v2')).toBeUndefined()
    expect(document.querySelector('textarea')!.value).toBe('')
    await click(button('Deliver without implementation'))
    expect(commands()).toEqual([])
    await click(button('Confirm delivery'))
    expect(commands()).toEqual([{ action: 'decide', id: '1', revision: 5, digest: 'v2hash', decision: 'deliver' }])
  })

  it('only approves eligible live reviews; requires digest and nonempty feedback', () => {
    for (const target of ['verify', 'notify', 'design'] as const) expect(watchDecision(entry({ target }), 'approve')).toBeNull()
    for (const status of ['waiting', 'running', 'paused', 'completed', 'expired', 'stopped'] as const) expect(watchDecision(entry({ status }), 'approve')).toBeNull()
    expect(watchDecision(entry({ observeOnly: true }), 'deliver')).toBeNull()
    expect(watchDecision(entry({ design: undefined }), 'approve')).toBeNull()
    expect(watchDecision(entry(), 'revise', '   ')).toBeNull()
    expect(watchDecision(entry({ revisions: 2 }), 'revise', 'Again')).toBeNull()
    expect(watchDecision(entry({ design: { ...entry().design!, approvalBlocked: 'external asset' } }), 'approve')).toBeNull()
    expect(watchDecision(entry({ target: 'design' }), 'deliver')).toMatchObject({ decision: 'deliver', digest: 'v2hash' })
    expect(watchDecision(entry({ status: 'waiting', target: 'notify', input: { id: 'q', question: '?', options: ['a'] } }), 'answer', 0)).toBeNull()
  })

  it('links to the source turn without taking over; hands off actual logs', async () => {
    await mount({ entryId: '1' })
    expect(useWatchStore.getState().counts?.needs).toBe(1)
    await click(button('Summary'))
    expect(document.body.textContent).toContain('No visual check')
    await click(button('See draft in session'))
    expect(api.open).toHaveBeenCalledWith('a&b', 'turn')
    expect(commands()).toEqual([])
  })

  it('attaches feedback and digest and never replays a rejected decision on a changed version', async () => {
    await mount({ entryId: '1' })
    expect(button('Send back').disabled).toBe(true)
    change(document.querySelector('textarea')!, '  Fix clipping  ')
    api.request.mockRejectedValueOnce(new Error('stale version'))
    data.entries = [entry({ revision: 4, design: { ...entry().design!, digest: 'v3hash', version: 3 } })]
    await click(button('Send back'))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('stale version')
    expect(commands()).toEqual([{ action: 'decide', decision: 'revise', feedback: 'Fix clipping', digest: 'v2hash', id: '1', revision: 3 }])
    expect(button('Send back').disabled).toBe(true)
    await click(button('Approve v3'))
    expect(commands()).toHaveLength(1)
    await act(async () => { const approve = button('Confirm implementation of v3'); approve.click(); approve.click() })
    expect(commands().slice(1)).toEqual([{ action: 'decide', decision: 'approve', digest: 'v3hash', id: '1', revision: 4 }])
  })

  it('requires an explicit answer even if suggested; pause and takeover are separate decisions', async () => {
    data.entries = [entry({ design: undefined, status: 'waiting', input: { id: 'q', question: 'Order?', options: ['Latest', 'Oldest'], suggestion: 1 } })]
    await mount({ entryId: '1' })
    expect(button('Submit answer').disabled).toBe(true)
    await click(document.querySelector<HTMLInputElement>('input[type=radio]')!)
    await click(button('Submit answer'))
    expect(commands()[0]).toMatchObject({ decision: 'answer', option: 0, inputId: 'q' })
    await click(button('Pause follow-up'))
    expect(commands()[1]).toMatchObject({ decision: 'pause' })
    expect(api.open).not.toHaveBeenCalled()
    await click(button('Take over'))
    expect(commands()).toHaveLength(2)
    await click(button('Confirm takeover'))
    expect(commands()[2]).toMatchObject({ decision: 'stop' })
    expect(api.open).toHaveBeenCalledWith('a&b', 'turn')
  })

  it('expires while open without enabling an old approval or silently renewing', async () => {
    vi.useFakeTimers()
    data.entries = [entry({ until: new Date(Date.now() + 500).toISOString() })]
    await mount({ entryId: '1' })
    expect(button('Approve v2')).toBeTruthy()
    act(() => vi.advanceTimersByTime(1000))
    expect(button('Approve v2')).toBeUndefined()
    expect(watchDecision(data.entries[0], 'resume')).toBeNull()
    await click(button('Set up again'))
    expect(api.request.mock.calls.at(-1)?.[0]).toContain('candidates=1')
    expect(commands()).toEqual([])
  })
})

describe('automatic follow-up', () => {
  const second = { ...candidate, title: 'Export', threadId: 'b', turnId: 'second' }
  const selections = [
    { threadId: candidate.threadId, turnId: candidate.turnId, target: 'auto' as const },
    { threadId: second.threadId, turnId: second.turnId, target: 'inspect' as const }
  ]
  const draft = () => ({ selections, until: new Date(Date.now() + 3600000).toISOString() })

  it('does not silently opt a restricted thread into notifications', async () => {
    data = { entries: [], candidates: [{ ...candidate, observeOnly: true, observeReason: 'workers' }] }
    await mount({ threadId: candidate.threadId })
    expect(document.querySelector('.sw-choice')?.textContent).toContain('Worker tasks are running or need attention')
    expect(button('Start follow-up').disabled).toBe(true)
    expect(document.querySelector<HTMLInputElement>('.sw-choice input[name=watch-session]')!.checked).toBe(false)
    await click(document.querySelector<HTMLInputElement>('.sw-choice input[name=watch-session]')!)
    await click(button('Start follow-up'))
    expect(commands()[0].selections).toEqual([{ ...selections[0], target: 'notify' }])
  })

  it('reviews the exact draft, deadline and per-session permissions before posting once', async () => {
    data = { entries: [], candidates: [second, candidate, { ...candidate, threadId: 'unrelated' }] }
    const plan = draft()
    await mount({ draft: plan })
    expect([...document.querySelectorAll('select')].map(el => el.value)).toEqual(['auto', 'inspect'])
    expect(commands()).toEqual([])
    data = { entries: [entry({ id: 'other', batchId: 'old', threadId: 'unrelated' }),
      ...selections.map((s, i) => entry({ ...s, status: 'running', id: `new-${i}`, until: plan.until, batchId: 'new' }))], candidates: [] }
    await click(button('Start follow-up (2)'))
    expect(commands()).toEqual([{ action: 'start', clientRequestId: 'request', autoAnswer: false, autoRevise: false, ...plan }])
    await click(button('Undo follow-up (2)'))
    expect(commands()).toHaveLength(3)
    expect(commands().slice(1)).toEqual(expect.arrayContaining(['new-0', 'new-1'].map(id => ({ action: 'decide', id, revision: 3, decision: 'stop' }))))
    expect(api.open).not.toHaveBeenCalled()
  })

  it('keeps the selected turn pinned after a refresh, including after a failed start', async () => {
    data = { entries: [], candidates: [candidate] }
    await mount({ threadId: candidate.threadId })
    data = { entries: [], candidates: [{ ...candidate, turnId: 'replacement' }] }
    api.request.mockRejectedValueOnce(new Error('stale'))
    await click(button('Start follow-up'))
    expect(commands()[0].selections).toEqual([selections[0]])
    expect(button('Start follow-up').disabled).toBe(true)
    await click(button('Refresh'))
    expect(button('Start follow-up').disabled).toBe(true)
    expect(commands()).toHaveLength(1)
  })

  it('requires one explicit choice for an ambiguous match', async () => {
    data = { entries: [], candidates: [candidate, second] }
    await mount({ draft: { ...draft(), ambiguous: true } })
    expect(button('Start follow-up').disabled).toBe(true)
    const radios = document.querySelectorAll<HTMLInputElement>('.sw-choice input[type=radio]')
    await click(radios[0]); await click(radios[1]); await click(button('Start follow-up'))
    expect(commands()[0].selections).toEqual([selections[1]])
  })

  it('blocks missing, changed and newly restricted turns instead of substituting a new selection', async () => {
    data = { entries: [], candidates: [{ ...candidate, turnId: 'different' }, { ...second, observeOnly: true }] }
    await mount({ draft: { ...draft(), selections: [...selections, { ...selections[1], threadId: 'gone' }] } })
    expect(document.querySelectorAll('[role=alert]')).toHaveLength(3)
    expect(button('Start follow-up').disabled).toBe(true)
    expect(commands()).toEqual([])
  })

  it('opens the active thread, shows evidence and only retries an eligible unverified check', async () => {
    data.entries = [entry({ status: 'waiting', target: 'auto', stage: 'unverified', design: undefined,
      criteria: [{ text: 'Login', status: 'unknown', evidence: 'Window permission needed' }] })]
    await mount({ threadId: candidate.threadId })
    expect(document.querySelector('.sw-evidence')?.textContent).toContain('Window permission needed')
    await click(button('Check again'))
    expect(commands()).toEqual([{ action: 'decide', id: '1', revision: 3, decision: 'retry' }])
    expect(watchDecision(entry({ target: 'auto', status: 'waiting', stage: 'checking' }), 'retry')).toBeNull()
  })

  it('binds scope, exact excerpts and deadline to the requested entry revision', async () => {
    vi.useFakeTimers()
    data.entries = [entry(), entry({ id: '2', ...second, status: 'running', target: 'auto', design: undefined })]
    await mount({ threadId: candidate.threadId, entryId: '2' })
    await click(button('Adjust follow-up'))
    const field = document.querySelector('textarea')!
    change(field, 'Review this\nShip it')
    expect(button('Save changes').disabled).toBe(true)
    change(field, 'Review')
    await click(document.querySelectorAll<HTMLInputElement>('input[type=radio]')[1])
    await click(button('In 1 hour')); await click(button('Save changes'))
    expect(commands()).toEqual([{ action: 'adjust', id: '2', revision: 3, target: 'inspect', criteria: ['Review'], until: draft().until }])
  })

  it('shows pending decisions first and keeps accepted, notification-only and expired outcomes separate', async () => {
    await i18n.changeLanguage('zh')
    data.entries = [entry({ id: '2', status: 'completed', target: 'notify' }), entry({ id: '3', status: 'running', target: 'auto' }),
      entry({ id: '4', status: 'expired', target: 'inspect', stage: 'unverified' }), entry({ id: '5', status: 'completed', target: 'auto', stage: 'accepted' }), entry()]
    await mount()
    expect([...document.querySelectorAll<HTMLElement>('.sw-group')].map(el => el.dataset.group)).toEqual(['needs', 'running', 'accepted', 'expired', 'ended'])
    await click(button('跟进小结'))
    expect(document.querySelector('.sw-handoff h3')?.textContent).toBe('已验收 1 项 · 待你决定 1 项 · 已到期 1 项')
    expect(document.body.textContent).toContain('仍待验证')
  })
})

describe('follow-up recovery and decisions', () => {
  it('requires an explicit mode choice and save to turn an existing reminder into a managed watch', async () => {
    const reminder = entry({ target: 'notify', status: 'running', design: undefined, canEnableReview: true })
    data.entries = [reminder]
    await mount({ entryId: reminder.id })
    await click(button('Enable review'))
    expect(document.querySelector('input[name=watch-scope]:checked')).toBeNull()
    expect(button('Save changes').disabled).toBe(true)
    await click(document.querySelector<HTMLInputElement>('input[name=watch-scope]')!)
    await click(document.querySelector<HTMLInputElement>('.sw-personal-review input')!)
    expect(commands()).toEqual([])
    await click(button('Save changes'))
    expect(commands()).toEqual([{ action: 'adjust', id: reminder.id, revision: reminder.revision,
      target: 'auto', until: reminder.until, requireReview: true }])
  })

  it('explains live restrictions on reminders and hides the upgrade while restricted', async () => {
    await i18n.changeLanguage('zh')
    data.entries = [entry({ target: 'notify', status: 'running', observeOnly: true, observeReason: 'autopilot' })]
    await mount({ entryId: '1' })
    expect(document.body.textContent).toContain('自动驾驶正在负责这个会话')
    expect(button('开启验收')).toBeUndefined()
    expect(commands()).toEqual([])
  })

  it('keeps unsaved criteria through Escape and requires explicit discard before leaving', async () => {
    data.entries = [entry({ status: 'running', target: 'auto', design: undefined })]
    await mount({ entryId: '1' })
    await click(button('Adjust follow-up'))
    const field = document.querySelector('textarea')!
    change(field, 'Review\nReview')
    expect(button('Save changes').disabled).toBe(true)
    change(field, 'Review')
    act(() => { document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { bubbles: true })) })
    await click(button('Keep editing'))
    expect(field.value).toBe('Review')
    expect(api.close).not.toHaveBeenCalled()
    await click(button('Summary'))
    await click(button('Discard changes'))
    expect(document.querySelector('.sw-handoff')).toBeTruthy()
    expect(commands()).toEqual([])
  })

  it('does not extend a watch beyond its original 24 hour window', async () => {
    data.entries = [entry({ target: 'auto', status: 'running', design: undefined, started: new Date(Date.now() - 23.5 * 3600000).toISOString() })]
    await mount({ entryId: '1' })
    await click(button('Adjust follow-up')); await click(button('In 1 hour'))
    expect(button('Save changes').disabled).toBe(true)
    expect(document.querySelector('[role=alert]')?.textContent).toContain('no later than')
  })

  it('routes permission blockers back to the exact session without retrying or approving', async () => {
    data.entries = [entry({ permissionPending: true, status: 'waiting', stage: 'unverified', target: 'auto', design: undefined })]
    await mount({ entryId: '1' })
    expect(button('Check again')).toBeUndefined()
    await click(button('Review permission in session'))
    expect(api.open).toHaveBeenCalledWith(candidate.threadId, candidate.turnId)
    expect(commands()).toEqual([])
  })

  it('shows changed boards, retains feedback separately and drops stale confirmation on refresh', async () => {
    await mount({ entryId: '1' })
    change(document.querySelector('textarea')!, 'Fix contrast')
    await click(button('Approve v2'))
    data = { candidates: [], entries: [entry({ revision: 4, design: { ...entry().design!, version: 3, digest: 'new',
      changes: { from: 2, added: ['Results'], modified: ['Form'], removed: [] } } })] }
    await click(button('Refresh'))
    expect(document.body.textContent).toContain('Compared with v2')
    expect(document.body.textContent).toContain('Added · Results')
    expect(document.body.textContent).toContain('Fix contrast')
    expect(document.querySelector('textarea')!.value).toBe('')
    expect(button('Confirm implementation')).toBeUndefined()
    expect(commands()).toEqual([])
  })

  it('keeps existing selections visible when filtering a batch', async () => {
    data = { entries: [], candidates: Array.from({ length: 6 }, (_, i) => ({ ...candidate, title: `Session ${i}`, threadId: String(i) })) }
    await mount({ threadId: '0' })
    change(document.querySelector<HTMLInputElement>('input[type=search]')!, 'Session 4')
    expect(document.querySelectorAll('.sw-choice')).toHaveLength(1)
    expect(document.body.textContent).toContain('Session 0')
    await click(document.querySelector<HTMLInputElement>('.sw-choice input[name=watch-session]')!)
    await click(button('Start follow-up'))
    expect(commands()[0].selections.map((s: WatchCandidate) => s.threadId)).toEqual(['0', '4'])
  })
})

describe('managed requests', () => {
  const managed = (patch: Partial<WatchEntry> = {}) => entry({ target: 'auto', status: 'running', design: undefined, ...patch })

  it('uses a rolling 24 hours only for managed sessions and preserves an explicit morning deadline', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 25, 14, 15, 32))
    data = { entries: [], candidates: [candidate] }
    await mount({ threadId: candidate.threadId })
    const field = document.querySelector<HTMLInputElement>('[type=datetime-local]')!
    const target = document.querySelector('select')!
    expect(field.value).toBe('2026-12-26T14:15')
    change(target, 'inspect')
    expect(field.value).toBe('2026-12-26T08:00')
    change(target, 'auto')
    expect(field.value).toBe('2026-12-26T14:15')
    await click(button('Next 8:00 AM'))
    change(target, 'notify'); change(target, 'auto')
    await click(button('Start follow-up'))
    expect(commands()[0].until).toBe(new Date(2026, 11, 26, 8).toISOString())
  })

  it('binds mandatory review to the selected turn, not its neighbors or the entire batch', async () => {
    const second = { ...candidate, threadId: 'second', turnId: 'other', title: 'Settings' }
    data = { entries: [], candidates: [candidate, second] }
    const selections = [candidate, second].map(({ threadId, turnId }) => ({ threadId, turnId, target: 'auto' as const }))
    const until = new Date(Date.now() + 3600000).toISOString()
    await mount({ draft: { selections: [{ ...selections[0], requireReview: true }, selections[1]], until } })
    const checks = document.querySelectorAll<HTMLInputElement>('.sw-personal-review input')
    expect([...checks].map(c => c.checked)).toEqual([true, false])
    await click(checks[0]); await click(checks[1])
    const target = document.querySelectorAll('select')[1]
    change(target, 'inspect'); change(target, 'auto')
    expect(document.querySelectorAll<HTMLInputElement>('.sw-personal-review input')[1].checked).toBe(true)
    data = { candidates: [], entries: [managed({ until }), managed({ ...second, until, id: '2' })] }
    await click(button('Start follow-up'))
    expect(commands()[0]).toMatchObject({ action: 'start', until, selections: [selections[0], { ...selections[1], requireReview: true }] })
    expect(button('Undo follow-up')).toBeUndefined()
  })

  it('shows brief, constraints, decisions, verification, retry time and the actual budget without prompting for input', async () => {
    await i18n.changeLanguage('zh')
    data.entries = [managed({ stage: 'recovering', retryAt: new Date(Date.now() + 30000).toISOString(),
      brief: { goal: '修改登录页', mode: 'implement', context: ['保留主题'], constraints: ['不要发布'] },
      requireReview: true, budget: { rounds: 8, revisions: 4 }, input: { id: 'q', question: 'Order?', options: ['Latest'] },
      criteria: [{ text: '登录成功', status: 'passed', evidence: '校验通过' }] })]
    await mount({ entryId: '1' })
    for (const text of ['我理解的目标', '修改登录页', '实现', '保留主题', '不要发布', '本人确认', '决策', 'No visual check', '校验通过', '自动重试', '1 / 8', '1 / 4']) {
      expect(document.body.textContent).toContain(text)
    }
    expect(document.body.textContent).not.toContain('回原会话查看或回答')
    expect(useWatchStore.getState().counts?.needs).toBe(0)
    expect(commands()).toHaveLength(0)
  })

  it('allows managed revisions beyond the old cap but respects per-entry limits and permission blockers', async () => {
    const item = entry({ target: 'auto', rounds: 11, revisions: 4, requireReview: true })
    data.entries = [item]
    await mount({ entryId: '1' })
    expect(document.body.textContent).toContain('11 / 12')
    expect(document.body.textContent).toContain('4 / 5')
    expect(button('Approve v2')).toBeTruthy()
    change(document.querySelector('textarea')!, 'Fix clipping')
    expect(button('Send back').disabled).toBe(false)
    expect(watchDecision({ ...item, revisions: 5 }, 'revise', 'Edit')).toBeNull()
    expect(watchDecision({ ...item, rounds: 12 }, 'approve')).toBeNull()
    expect(watchDecision({ ...item, budget: { rounds: 11, revisions: 5 } }, 'approve')).toBeNull()
    expect(watchDecision({ ...item, permissionPending: true }, 'approve')).toBeNull()
    expect(watchDecision({ ...item, permissionPending: true, status: 'waiting', input: { id: 'q', question: '?', options: ['ok'] } }, 'answer', 0)).toBeNull()
  })

  it('submits one trimmed supplement tied to its revision, without changing permissions or resuming', async () => {
    data.entries = [managed({ status: 'paused', requireReview: true })]
    await mount({ entryId: '1' })
    await click(button('Add requirements'))
    const field = document.querySelector('textarea')!
    expect(field.maxLength).toBe(600)
    for (const value of ['  ', 'a'.repeat(601)]) {
      change(field, value)
      expect(button('Submit details').disabled).toBe(true)
    }
    change(field, '  Check narrow screens  ')
    await click(button('Summary')); await click(button('Keep editing'))
    await click(button('Resume follow-up')); await click(button('Keep editing'))
    await click(button('Take over')); await click(button('Keep editing'))
    expect(field.value).toBe('  Check narrow screens  ')
    expect(commands()).toHaveLength(0)
    data = { candidates: [], entries: [managed({ revision: 4, status: 'paused', requireReview: true, criteria: [{ status: 'pending', text: 'Check narrow screens' }] })] }
    await act(async () => { const send = button('Submit details'); send.click(); send.click() })
    expect(commands()).toEqual([{ action: 'supplement', id: '1', revision: 3, text: 'Check narrow screens' }])
    expect(document.body.textContent).toContain('Permissions unchanged')
    expect(document.querySelector('.sw-evidence')?.textContent).toContain('Check narrow screens')
    expect(button('Resume follow-up')).toBeTruthy()
    expect(api.open).not.toHaveBeenCalled()
  })

  it('keeps a rejected supplement as a draft, not a new command for a changed revision', async () => {
    data.entries = [managed()]
    await mount({ entryId: '1' })
    await click(button('Add requirements'))
    change(document.querySelector('textarea')!, 'Keep dark mode')
    api.request.mockRejectedValueOnce(new Error('New revision'))
    data = { candidates: [], entries: [managed({ revision: 4 })] }
    await click(button('Submit details'))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('New revision')
    expect(document.body.textContent).toContain('Keep dark mode')
    await click(button('Refresh'))
    expect(commands()).toHaveLength(1)
    await click(button('Add requirements'))
    expect(document.querySelector('textarea')!.value).toBe('')
  })

  it('never offers supplements for read-only, non-managed, ended or expired requests', async () => {
    data.entries = [managed({ target: 'inspect' })]
    await mount({ entryId: '1' })
    expect(button('Add requirements')).toBeUndefined()
    for (const item of [managed({ status: 'completed' }), managed({ observeOnly: true }), managed({ until: new Date(0).toISOString() })]) {
      data.entries = [item]
      await click(button('Refresh'))
      expect(button('Add requirements')).toBeUndefined()
    }
  })
})
