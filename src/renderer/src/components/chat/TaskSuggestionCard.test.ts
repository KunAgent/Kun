// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskSuggestionTaskView, TaskSuggestionView } from '@shared/task-suggestions'
import type { ChatBlock } from '../../agent/types'
import { AgentDispatchGroup } from './AgentDispatchCard'

const state = vi.hoisted(() => ({ card: undefined as TaskSuggestionView | undefined, act: vi.fn(), busy: false, error: '',
  activeThreadId: 'parent', awaiting: {} as Record<string, true>, selectThread: vi.fn() }))
vi.mock('./use-task-suggestion', () => ({ useTaskSuggestion: () => state, useThreadTaskSuggestions: () => [] }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key
  })
}))
vi.mock('../../store/chat-store', () => {
  const store = (select: (value: unknown) => unknown) =>
    select({ activeThreadId: state.activeThreadId, awaitingUserInputThreadIds: state.awaiting })
  store.getState = () => ({ selectThread: state.selectThread })
  return { useChatStore: store }
})
vi.mock('./use-agent-dispatch-intent', () => ({ useAgentDispatchIntent: () => ({ intent: undefined }) }))
vi.mock('../../store/activity-store', () => ({ useActivityStore: (select: (value: unknown) => unknown) => select({ rows: {} }) }))
vi.mock('../workers/worker-view-store', () => ({ openWorkerSession: vi.fn() }))
vi.mock('./FloatingComposerWorkersPill', () => ({ OPEN_WORKERS_PANEL_EVENT: 'open-workers-panel' }))
vi.mock('./AgentDispatchIntentControls', () => ({ AgentDispatchIntentControls: () => null }))
vi.mock('./AgentDispatchRoutePicker', () => ({
  AgentDispatchRoutePicker: (props: { route: { agentId: string }; onChange: (route: unknown) => void }) =>
    createElement('button', { 'data-route-picker': props.route.agentId, onClick: () => props.onChange({ agentId: 'codex', model: 'gpt-5' }) }),
  AgentDispatchRouteLabel: (props: { route: { agentId: string } }) => createElement('span', { 'data-route-label': props.route.agentId })
}))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-10-22T02:00:18.000Z')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  state.act.mockReset().mockImplementation(async () => state.card)
  state.selectThread.mockReset()
  state.activeThreadId = 'parent'
  state.awaiting = {}
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const row = (id: string, rowState: TaskSuggestionTaskView['state'], extra: Partial<TaskSuggestionTaskView> = {}): TaskSuggestionTaskView => ({
  id, title: `Task ${id}`, area: 'backend', brief: { goal: 'Goal', scope: [], done: [] }, route: { agentId: 'kun', model: 'm' },
  worktree: true, inheritContext: false, state: rowState, attempt: 0, ...extra })
const block = { id: 'tool-1', kind: 'tool', meta: { taskSuggestionId: 'tsg' } } as unknown as ChatBlock

async function renderCard(card: TaskSuggestionView, readOnly = false) {
  state.card = card
  await act(async () => root.render(createElement(AgentDispatchGroup, { blocks: [block], readOnly })))
}
const card = (tasks: TaskSuggestionTaskView[], extra: Partial<TaskSuggestionView> = {}): TaskSuggestionView => ({
  intentId: 'tsg', revision: 4, source: { threadId: 'parent', turnId: 't', toolCallId: 'c' }, state: 'suggested',
  workspace: '/code/DeepSeek-GUI', tasks, createdAt: '2026-10-22T02:00:00.000Z', updatedAt: '2026-10-22T02:00:00.000Z', ...extra })
const find = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!
const click = (selector: string) => act(async () => find(selector).click())
const action = (key: string) => Array.from(host.querySelectorAll('button')).find(button => button.textContent === `taskSuggestion.actions.${key}`)!
const run = '[data-task-start-all]'
const pending = () => [row('t1', 'suggested'), row('t2', 'suggested'), row('t3', 'suggested')]

describe('TaskSuggestionCard', () => {
  it('starts exactly the checked rows, preserves choices after refresh, and never sends an empty start', async () => {
    await renderCard(card(pending()))
    expect(host.querySelectorAll('[data-task-select]:checked')).toHaveLength(3)
    expect(host.querySelectorAll('[data-route-label]')).toHaveLength(1)
    expect(find('[data-route-picker]')).toBeNull()
    await click(run)
    expect(state.act).toHaveBeenLastCalledWith('start', { taskIds: ['t1', 't2', 't3'] })
    await click('[data-task-select="t2"]')
    await renderCard(card(pending(), { revision: 5 }))
    expect(find(run).textContent).toBe('taskSuggestion.actions.startSelected:{"count":2}')
    await click(run)
    expect(state.act).toHaveBeenLastCalledWith('start', { taskIds: ['t1', 't3'] })
    await click('[data-task-select="t3"]')
    expect(find(run).textContent).toBe('taskSuggestion.actions.startOne')
    await click(run)
    expect(state.act).toHaveBeenLastCalledWith('start', { taskIds: ['t1'] })
    await click('[data-task-select="t1"]')
    expect(find(run).disabled).toBe(true)
    await click(run)
    expect(state.act).toHaveBeenCalledTimes(3)
  })

  it('keeps the single-task actions in a keyboard-accessible menu outside the card', async () => {
    await renderCard(card(pending()))
    await click('[data-task-more="t2"]')
    const start = document.querySelector<HTMLButtonElement>('[role="menu"] [data-task-start="t2"]')!
    expect(document.activeElement).toBe(start)
    await act(async () => start.click())
    expect(state.act).toHaveBeenCalledWith('start', { taskIds: ['t2'] })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(find('[data-task-more="t2"]'))
    await click('[data-task-more="t1"]')
    await act(async () => document.querySelector<HTMLButtonElement>('[role="menuitem"]:last-child')!.click())
    expect(state.act).toHaveBeenLastCalledWith('ignore', { taskIds: ['t1'] })
  })

  it('applies one batch change only to the selection, and an expanded route only to its own task', async () => {
    await renderCard(card([row('t1', 'suggested', { route: { agentId: 'other' } }), ...pending().slice(1)]))
    expect(find('[data-task-route="batch"]').textContent).toBe('taskSuggestion.meta.mixedRoutes')
    await click('[data-task-select="t2"]')
    await click('[data-task-route="batch"]')
    await click('[data-route-picker]')
    expect(find(run).disabled).toBe(true)
    expect(find('[data-task-select]').disabled).toBe(true)
    expect(state.act).not.toHaveBeenCalled()
    await act(async () => action('apply').click())
    const changes = { route: { agentId: 'codex', model: 'gpt-5' } }
    expect(state.act).toHaveBeenLastCalledWith('update', { taskIds: ['t1', 't3'], changes })
    await click('[data-task-details="t2"]')
    await click('[data-task-route="t2"]')
    await click('[data-route-picker]')
    await act(async () => action('apply').click())
    expect(state.act).toHaveBeenLastCalledWith('update', { taskId: 't2', changes })
    expect(find(run).disabled).toBe(false)
  })

  it('edits a brief and toggles worktree and inheritance without launching or changing another row', async () => {
    await renderCard(card(pending()))
    await click('[data-task-details="t2"]')
    const switches = host.querySelectorAll<HTMLInputElement>('[role="switch"]')
    await act(async () => switches[0].click())
    expect(state.act).toHaveBeenLastCalledWith('update', { taskId: 't2', changes: { worktree: false } })
    await act(async () => switches[1].click())
    expect(state.act).toHaveBeenLastCalledWith('update', { taskId: 't2', changes: { inheritContext: true } })
    await click('[data-task-brief-edit]')
    expect(find(run).disabled).toBe(true)
    const scope = host.querySelectorAll('textarea')[1]
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(scope, '- src\n- tests')
      scope.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'taskSuggestion.brief.save')!.click()
    state.act.mockResolvedValueOnce(undefined)
    await act(async () => save())
    expect(scope.isConnected).toBe(true)
    await act(async () => save())
    expect(state.act).toHaveBeenLastCalledWith('update', { taskId: 't2', changes: { brief: { goal: 'Goal', scope: ['src', 'tests'], done: [] } } })
    expect(find('textarea')).toBeNull()
    expect(find(run).disabled).toBe(false)
  })

  it('counts down in mm:ss, pauses before edits and prevents resuming with skipped rows', async () => {
    await renderCard(card(pending(), { state: 'countdown', deadline: '2026-10-22T02:01:00.000Z' }))
    expect(find('[data-task-countdown]').textContent).toBe('taskSuggestion.status.countdown:{"time":"00:42","count":3}')
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(find('[data-task-countdown]').textContent).toContain('00:41')
    expect(find('[data-task-select]')).toBeNull()
    expect(find('[data-task-route]')).toBeNull()
    await act(async () => action('startNow').click())
    expect(state.act).toHaveBeenLastCalledWith('start', { taskIds: ['t1', 't2', 't3'] })
    await act(async () => action('pause').click())
    expect(state.act).toHaveBeenLastCalledWith('pause')
    await renderCard(card(pending(), { state: 'paused' }))
    await click('[data-task-select="t1"]')
    expect(action('resume').disabled).toBe(true)
    await click(run)
    expect(state.act).toHaveBeenLastCalledWith('start', { taskIds: ['t2', 't3'] })
  })

  it('offers retry and no-worktree on a start failure, opens sessions, and flags waiting ones', async () => {
    state.awaiting = { thr_t2: true }
    await renderCard(card([
      row('t1', 'start_failed', { failure: { code: 'disk_space', message: 'No space left on device' } }),
      row('t2', 'running', { threadId: 'thr_t2', startedAt: '2026-10-22T01:56:00.000Z' }),
      row('t3', 'done', { threadId: 'thr_t3', result: { turnStatus: 'completed' } })
    ], { state: 'active' }))
    expect(host.textContent).toContain('taskSuggestion.status.progress:{"done":1,"total":3}')
    expect(host.textContent).toContain('taskSuggestion.failure.disk_space · No space left on device')
    expect(host.textContent).toContain('taskSuggestion.row.waiting')
    await act(async () => action('retry').click())
    expect(state.act).toHaveBeenLastCalledWith('retry', { taskId: 't1' })
    await act(async () => action('noWorktree').click())
    expect(state.act).toHaveBeenLastCalledWith('retry', { taskId: 't1', changes: { worktree: false } })
    expect(find('[data-task-open="t2"]')).not.toBeNull()
    await click('[data-task-open="t3"]')
    expect(state.selectThread).toHaveBeenCalledWith('thr_t3')
  })

  it('auto-collapses only on settlement and makes results available on expansion', async () => {
    await renderCard(card(pending()))
    await renderCard(card([row('t1', 'done', { threadId: 'thr_t1', result: { turnStatus: 'completed' } }), row('t2', 'ignored')], { state: 'settled' }))
    expect(find('[data-task-suggestion-rows]')).toBeNull()
    expect(host.textContent).toContain('taskSuggestion.summary.done:{"count":1}')
    expect(host.textContent).toContain('taskSuggestion.summary.ignored:{"count":1}')
    await click('button[aria-expanded="false"]')
    await click('[data-task-open="t1"]')
    expect(state.selectThread).toHaveBeenCalledWith('thr_t1')
  })

  it('keeps other conversations read-only even when a brief is open', async () => {
    state.activeThreadId = 'elsewhere'
    await renderCard(card(pending()))
    expect(host.querySelectorAll('[data-route-label]')).toHaveLength(1)
    await click('[data-task-details="t1"]')
    expect(find('[data-task-more], [data-task-select], [data-task-route], [data-task-brief-edit], [data-task-start-all]')).toBeNull()
    expect(find('[role="switch"]').disabled).toBe(true)
  })
})
