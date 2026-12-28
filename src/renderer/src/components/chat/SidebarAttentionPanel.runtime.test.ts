// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedThread } from '../../agent/types'
import { refreshAttention } from '../../agent/quota-coordination'
import { attentionItemsForBadge } from '../../store/app-badge'
import { useRuntimeAttention, watchRuntimeAttention } from '../../store/runtime-attention'
import { OPEN_TASK_WORKSPACE_REVIEW_EVENT } from '../../topic-brief/topic-brief-types'
import { useToastStore } from '../../toast/toast-store'
import { SidebarAttentionPanel } from './SidebarAttentionPanel'

const monitored = { threadId: 'wait', turnId: 't1', status: 'waiting', createdAt: 12, nextCheck: 12000 }
const snapshot = () => ({
  approvals: ['a'], questions: ['q', 'a'], merges: [{ threadId: 'm', workspaceId: 'ws1' }],
  exhausted: [{ threadId: 'failed', turnId: 't2' }],
  jobs: [monitored, { ...monitored, threadId: 'ready', status: 'ready' }]
})
const response = (data: unknown) => ({ ok: true, status: 200, body: JSON.stringify(data) })
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('uses the desktop watch for both the sidebar and badge; only cancels the selected monitor and opens the right merge', async () => {
  const data = snapshot()
  const runtimeRequest = vi.fn(async (path: string, method: string, body?: string) => {
    if (path === '/v1/attention' && method === 'GET') return response(data)
    const command = JSON.parse(body!)
    if (path !== '/v1/quota-coordination' || method !== 'POST' || command.action !== 'dismiss') throw Error('unexpected request')
    data.jobs = data.jobs.filter(j => j.threadId !== command.threadId || j.turnId !== command.turnId)
    return response({ ok: true })
  })
  vi.stubGlobal('kunGui', { runtimeRequest })
  const threads = ['wait', 'a', 'q', 'm', 'failed', 'ready'].map(id => ({ id, title: id }) as NormalizedThread)
  const activityContext = { activeThreadId: 'm', busy: false, unreadThreadIds: { wait: 'failed' as const },
    watchTurnCompletion: {}, scheduledThreadActivities: {}, awaitingUserInputThreadIds: {}, backgroundActivityByThread: {} }
  const host = document.createElement('div')
  const root = createRoot(host)
  const open = vi.fn(), review = vi.fn()
  window.addEventListener(OPEN_TASK_WORKSPACE_REVIEW_EVENT, review)
  let stop: (() => void) | undefined
  try {
    await act(async () => {
      stop = watchRuntimeAttention()
      root.render(createElement(SidebarAttentionPanel, { threads, activityContext, onSelectThread: open, onMarkRead: () => null,
        t: (key: string, args?: Record<string, unknown>) => args?.count != null ? `${key}:${args.count}` : key }))
    })
    expect(runtimeRequest).toHaveBeenCalledWith('/v1/attention', 'GET', undefined, { priority: 'background' })
    const badge = () => attentionItemsForBadge({ threads, ...activityContext, snapshot: useRuntimeAttention.getState().snapshot })
    expect(badge().map(item => item.kind)).toEqual(['approval', 'question', 'merge', 'ready', 'quota'])
    expect(host.querySelector('.sidebar-attention-count')?.textContent).toBe('attentionConversationCount:5')
    expect([...host.querySelectorAll('.sidebar-attention-reason')].map(el => el.textContent)).toEqual([
      'attentionApproval', 'attentionQuestion', 'attentionMerge', 'attentionReady', 'attentionQuota', 'attentionWaiting'
    ])
    const cancel = [...host.querySelectorAll('button')].find(node => node.textContent === 'attentionCancelMonitor')!
    await act(async () => cancel.click())
    expect(JSON.parse(runtimeRequest.mock.calls[1]![2]!)).toEqual({ action: 'dismiss', threadId: 'wait', turnId: 't1' })
    expect(runtimeRequest.mock.calls.at(-1)?.[0]).toBe('/v1/attention')
    expect(host.textContent).not.toContain('attentionWaiting')
    expect(badge().find(item => item.threadId === 'wait')?.kind).toBe('failed')
    expect(open).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="m"]')!.click())
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(open).toHaveBeenCalledWith('m')
    expect(review.mock.calls[0]?.[0].detail).toEqual({ threadId: 'm', workspaceId: 'ws1' })
  } finally {
    window.removeEventListener(OPEN_TASK_WORKSPACE_REVIEW_EVENT, review)
    act(() => { root.unmount(); stop?.() })
  }
  expect(useRuntimeAttention.getState().snapshot).toBeUndefined()
})

it('dismisses the current group without opening it, keeps other badge items and lets the user undo', async () => {
  const revisions = ['a'.repeat(64), 'b'.repeat(64)]
  const group = revisions.map((revision, i) => ({ threadId: 'm', workspaceId: `w${i}`, revision }))
  const other = { threadId: 'other', workspaceId: 'w2', revision: 'c'.repeat(64) }
  const data = { ...snapshot(), merges: [...group, other] }
  let reject = false
  const runtimeRequest = vi.fn(async (path: string, method: string, body?: string) => {
    if (path === '/v1/attention' && method === 'GET') return response(data)
    if (path !== '/v1/attention/merges' || method !== 'POST') throw Error('unexpected request')
    if (reject) return { ok: false, status: 409, body: '{}' }
    data.merges = JSON.parse(body!).action === 'dismiss' ? [other] : [...group, other]
    return response({ ok: true })
  })
  vi.stubGlobal('kunGui', { runtimeRequest })
  const threads = ['m', 'other', 'a'].map(id => ({ id, title: id }) as NormalizedThread)
  const activityContext = { activeThreadId: 'other', busy: false, unreadThreadIds: {}, watchTurnCompletion: {},
    scheduledThreadActivities: {}, awaitingUserInputThreadIds: {}, backgroundActivityByThread: {} }
  const host = document.createElement('div')
  const root = createRoot(host)
  const open = vi.fn()
  const badge = () => attentionItemsForBadge({ threads, ...activityContext, snapshot: useRuntimeAttention.getState().snapshot })
  const dismiss = () => host.querySelector<HTMLButtonElement>('[aria-label="attentionDismissMerges:2"]')!
  const notice = () => useToastStore.getState().items.find(item => item.id === 'attention-merge:m')
  const stop = watchRuntimeAttention()
  try {
    await act(async () => root.render(createElement(SidebarAttentionPanel, { threads, activityContext, onSelectThread: open,
      onMarkRead: () => null, t: (key, args) => args?.count != null ? `${key}:${args.count}` : key })))
    expect(badge()).toHaveLength(3)
    await act(async () => dismiss().click())
    expect(open).not.toHaveBeenCalled()
    expect(JSON.parse(runtimeRequest.mock.calls[1][2]!)).toEqual({ action: 'dismiss', threadId: 'm', revisions })
    expect(badge().map(item => item.threadId)).toEqual(['a', 'other'])
    expect(dismiss()).toBeNull()
    expect(notice()?.title).toBe('attentionMergesDismissed:2')
    await act(async () => { notice()!.actions![0].run() })
    expect(JSON.parse(runtimeRequest.mock.calls[3][2]!)).toEqual({ action: 'restore', threadId: 'm', revisions })
    expect(badge()).toHaveLength(3)
    reject = true
    await act(async () => dismiss().click())
    expect(notice()?.tone).toBe('error')
    expect(badge()).toHaveLength(3)
    expect(dismiss().disabled).toBe(false)
  } finally {
    act(() => { root.unmount(); stop() })
    useToastStore.getState().dismiss('attention-merge:m')
  }
})

it('coalesces refreshes and drops stale actions on disconnect, failed validation and teardown', async () => {
  let finish!: (value: ReturnType<typeof response>) => void
  const runtimeRequest = vi.fn(() => new Promise<ReturnType<typeof response>>(resolve => { finish = resolve }))
  vi.stubGlobal('kunGui', { runtimeRequest })
  const stop = watchRuntimeAttention()
  try {
    refreshAttention(); refreshAttention()
    expect(runtimeRequest).toHaveBeenCalledTimes(1)
    finish(response(snapshot()))
    await vi.advanceTimersByTimeAsync(1)
    expect(useRuntimeAttention.getState().snapshot?.jobs).toHaveLength(2)
    expect(runtimeRequest).toHaveBeenCalledTimes(2)
    finish(response({ jobs: [] }))
    await vi.advanceTimersByTimeAsync(1)
    expect(useRuntimeAttention.getState().snapshot).toBeUndefined()
    window.dispatchEvent(new Event('focus'))
    expect(runtimeRequest).toHaveBeenCalledTimes(3)
  } finally { stop() }
  finish(response(snapshot()))
  refreshAttention()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(runtimeRequest).toHaveBeenCalledTimes(3)
  expect(useRuntimeAttention.getState().snapshot).toBeUndefined()
})
