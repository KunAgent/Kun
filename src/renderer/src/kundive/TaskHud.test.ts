// @vitest-environment jsdom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KundiveState, KundiveTask } from '@shared/kundive'
import { DriveHud } from './DriveHud'
import { PanelStep } from './PanelStep'
import { ProgressHud, ResultHud } from './TaskHud'
import { panelCopy } from './panel-copy'

const { t } = panelCopy('zh-CN')
const target = { id: 37, app: 'Fixture', title: 'Notebook' }
const task: KundiveTask = {
  windowId: target.id, instruction: '填写备注', mode: 'operate', revision: 1,
  selection: { providerId: 'studio', accountId: 'blue', model: 'test-model' }, controls: true, image: false
}
function review() {
  const state: KundiveState = {
    phase: 'approval', step: 2, approvalId: 'review-2', expiresAt: Date.now() + 1200,
    action: { kind: 'setText', label: '备注', text: '第一行\n第二行' }
  }
  return { t, target, task, state, windows: false, pending: false, approve: vi.fn(), resume: vi.fn(), stop: vi.fn(), edit: vi.fn() }
}
let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function button(selector: string) {
  const found = host.querySelector<HTMLButtonElement>(selector)
  if (!found) throw new Error(`Missing HUD button: ${selector}`)
  return found
}

it('shows the current phase and step and prevents another stop while stopping', () => {
  const stop = vi.fn()
  const render = (stopping: boolean) => act(() => root.render(h(ProgressHud, {
    t, stop, stopping, task, target, state: { phase: 'planning', step: 7 }
  })))
  render(false)
  const status = host.querySelector('[role="status"]')
  expect(status?.textContent).toContain(t.planning)
  expect(status?.textContent).toContain('7')
  expect(host.querySelector('.hud-context')?.textContent).toContain(target.title)
  expect(host.querySelector('.hud-context')?.textContent).toContain(task.instruction)
  act(() => button('.hud-progress button').click())
  expect(stop).toHaveBeenCalledTimes(1)
  render(true)
  act(() => button('.hud-progress button').click())
  expect(stop).toHaveBeenCalledTimes(1)
})

it('shows the target, task and exact proposed text before approving only the current request', () => {
  const props = review()
  act(() => root.render(h(PanelStep, props)))
  expect(host.textContent).toContain(target.title)
  expect(host.textContent).toContain(task.instruction)
  expect(host.textContent).toContain(props.state.action!.label)
  expect(host.textContent).toContain(JSON.stringify(props.state.action!.text))
  expect(props.approve).not.toHaveBeenCalled()
  act(() => button('.hud-actions .primary').click())
  expect(props.approve.mock.calls).toEqual([['review-2']])
})

it.each(['cancel', 'edit'] as const)('%s during review never grants approval', choice => {
  const props = review()
  act(() => root.render(h(PanelStep, props)))
  const action = Array.from(host.querySelectorAll('button')).find(el => el.textContent?.includes(t[choice]))
  expect(action).toBeDefined()
  act(() => action!.click())
  expect(props.stop).toHaveBeenCalledTimes(choice === 'cancel' ? 1 : 0)
  expect(props.edit).toHaveBeenCalledTimes(choice === 'edit' ? 1 : 0)
  expect(props.approve).not.toHaveBeenCalled()
})

it('rejects a click exactly at expiry, even before the next countdown update', () => {
  const props = review()
  act(() => root.render(h(PanelStep, props)))
  const approve = button('.hud-actions .primary')
  expect(approve.disabled).toBe(false)
  act(() => { vi.advanceTimersByTime(1200) })
  act(() => approve.click())
  expect(props.approve).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(500) })
  expect(button('.hud-actions .primary').disabled).toBe(true)
})

it('does not authorize a replacement window with the same title', () => {
  const props = review()
  act(() => root.render(h(PanelStep, { ...props, target: { ...target, id: 38 } })))
  expect(button('.hud-actions .primary').disabled).toBe(true)
  act(() => button('.hud-actions .primary').click())
  expect(props.approve).not.toHaveBeenCalled()
})

it.each([
  { speaking: true, partial: '改成' }, { tentative: true }, { instruction: '   ' }, { ready: false }
])('blocks approval but keeps stop available during voice uncertainty: %j', patch => {
  const props = review()
  const drive = { ready: true, speaking: false, instruction: task.instruction, partial: '', revision: 1, tentative: false, ...patch }
  act(() => root.render(h(DriveHud, {
    ...props, state: { ...props.state, drive }, words: t.driveWords, failed: false, stopping: false, pause: vi.fn()
  })))
  expect(button('.hud-actions .primary').disabled).toBe(true)
  act(() => button('.hud-actions .primary').click())
  act(() => button('.drive-hud header .danger').click())
  expect(props.stop).toHaveBeenCalledTimes(1)
  expect(props.approve).not.toHaveBeenCalled()
})

it('binds Drive launch approval to the final direct request even without a window and never to an unfinished phrase', () => {
  const props = review()
  const drive = { ready: true, speaking: false, instruction: '打开浏览器', partial: '', revision: 1, tentative: false }
  const render = (patch: Partial<typeof drive>) => act(() => root.render(h(DriveHud, {
    ...props, task: { ...task, desktop: true, windowId: 0, instruction: '' }, target: undefined,
    state: { ...props.state, action: { kind: 'openBrowser', label: 'Safari' }, drive: { ...drive, ...patch } },
    words: t.driveWords, failed: false, stopping: false, pause: vi.fn()
  })))
  for (const patch of [{ speaking: true }, { tentative: true }, { instruction: '打开浏览器并搜索' }]) {
    render(patch)
    expect(button('.hud-actions .primary').disabled).toBe(true)
  }
  render({})
  expect(host.textContent).toContain(t.localBrowser)
  expect(host.textContent).not.toContain(t.share + ' · ')
  act(() => button('.hud-actions .primary').click())
  expect(props.approve.mock.calls).toEqual([['review-2']])
})

it('requires and shows the direction of a switch before approving', () => {
  const props = review()
  for (const desired of [undefined, true, false]) {
    act(() => root.render(h(PanelStep, { ...props, state: { ...props.state, action: { kind: 'press', label: '预览', desired } } })))
    expect(button('.hud-actions .primary').disabled).toBe(desired === undefined)
    if (desired !== undefined) expect(host.textContent).toContain(desired ? t.turnOn : t.turnOff)
  }
})

it('distinguishes a clarification from a zero-write receipt while listening', () => {
  const props = review()
  const render = (patch: Partial<KundiveState>) => act(() => root.render(h(PanelStep, {
    ...props, state: { phase: 'listening', step: 1, ...patch }
  })))
  render({ awaitingAnswer: true, message: '新标题是什么？' })
  expect(host.textContent).toContain(t.driveQuestion)
  render({ verifiedCount: 0, message: '本轮未执行任何操作。' })
  expect(host.textContent).toContain(t.actionReceipt)
  expect(host.textContent).not.toContain(t.driveQuestion)
})

it('reports verified writes without hiding an interrupted script or offering another approval', () => {
  const props = review()
  const state: KundiveState = { phase: 'error', step: 2, code: 'stale', verifiedCount: 1, message: '已核验 1 个操作，请检查最终结果。' }
  act(() => root.render(h(PanelStep, { ...props, state })))
  expect(host.querySelector('.hud-phase')?.textContent).toContain(t.error)
  expect(host.querySelector('[role=alert]')?.textContent).toContain(t.stale)
  expect(host.textContent).toContain(state.message)
  expect(host.querySelector('.hud-actions .primary')).toBeNull()
})

it('shows an explicit mic-off state and allows manual resume while suspended', () => {
  const props = review()
  const drive = { ready: false, suspended: true as const, speaking: false, instruction: '', partial: '', revision: 1, tentative: false }
  act(() => root.render(h(DriveHud, {
    ...props, state: { phase: 'paused', step: 1, code: 'takeover', drive }, words: t.driveWords,
    failed: false, stopping: false, pause: vi.fn()
  })))
  expect(host.textContent).toContain(t.driveSuspended)
  expect(host.querySelector('.drive-mic')?.textContent).toBe(t.paused)
  act(() => button('.hud-actions .primary').click())
  expect(props.resume).toHaveBeenCalledOnce()
  expect(props.approve).not.toHaveBeenCalled()
})

it('routes pause and resume separately and never approves on resume', () => {
  const props = review()
  const pause = vi.fn()
  const drive = { ready: true, speaking: false, instruction: task.instruction, partial: '', revision: 1, tentative: false }
  const render = (phase: 'listening' | 'paused') => act(() => root.render(h(DriveHud, {
    ...props, state: { phase, step: 1, drive }, words: t.driveWords, failed: false, stopping: false, pause
  })))
  render('listening')
  act(() => button('.drive-hud header button:not(.danger)').click())
  expect(pause).toHaveBeenCalledTimes(1)
  render('paused')
  act(() => button('.hud-actions .primary').click())
  expect(props.resume).toHaveBeenCalledTimes(1)
  expect(props.approve).not.toHaveBeenCalled()
})

it('keeps a long multilingual result intact and distinguishes details from dismissal', () => {
  const message = 'نتيجة\n' + '完整结果'.repeat(100) + ' END'
  const expand = vi.fn(), collapse = vi.fn()
  act(() => root.render(h(ResultHud, { t, state: { phase: 'done', step: 3, message }, expand, collapse })))
  expect(host.querySelector('.hud-result [role="status"]')?.textContent).toContain(message)
  act(() => button('.hud-result button:not(.close)').click())
  expect(expand).toHaveBeenCalledTimes(1)
  expect(collapse).not.toHaveBeenCalled()
  act(() => button('.hud-result .close').click())
  expect(collapse).toHaveBeenCalledTimes(1)
  expect(expand).toHaveBeenCalledTimes(1)
})
