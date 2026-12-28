import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DailyItem, DailyView } from '@shared/rooms-api'
import i18n from '../../i18n'
import { KunDailyPanel, KunDailySettings } from './KunDailyPanel'

const request = vi.hoisted(() => vi.fn())
const subscribe = vi.hoisted(() => vi.fn())
vi.mock('./rooms-client', async original => ({ ...await original<typeof import('./rooms-client')>(), roomsRequest: request }))
vi.mock('./useRoomEvents', () => ({ roomEventsLive: () => true, subscribeRoomEvents: subscribe }))

const at = '2026-12-25T02:12:00Z'
const item: DailyItem = { id: 'a', path: 'src/first.ts', line: 42, count: 2, rule: 'nan', phase: 'checking', attempts: 2,
  events: [ { at, kind: 'found', attempt: 0 }, { at, kind: 'working', attempt: 1 }, { at, kind: 'retry', attempt: 1 },
    { at, kind: 'working', attempt: 2 }, { at, kind: 'checking', attempt: 2 } ] }
const view: DailyView = { roomId: 'kun', scope: 'a'.repeat(64), revision: 7, day: '2026-12-25', project: 'Sample project',
  workspace: '/local/project', mode: 'repair', canRepair: true, inspected: 9, status: 'ready', lastCheck: at,
  nextCheck: '2026-12-25T06:00:00Z', items: [item,
    { ...item, id: 'b', path: 'test.ts', rule: 'focused', phase: 'queued', attempts: 0, events: [{ at, kind: 'found', attempt: 0 }] },
    { ...item, id: 'c', path: 'data.json', rule: 'json', phase: 'verified', events: [{ at, kind: 'verified', attempt: 1 }] }] }
const props = { roomId: 'kun', active: true, onSettings: vi.fn(), onCollapse: vi.fn() }
let ui: ReactTestRenderer
const text = () => JSON.stringify(ui.toJSON())
const button = (name: string) => ui.root.findAllByType('button').find(node => node.children.includes(name))!
const show = async (data: Partial<DailyView> = {}, settings = false) => {
  request.mockResolvedValue({ ...view, ...data })
  await act(async () => { ui = create(settings ? createElement(KunDailySettings, { roomId: 'kun' }) : createElement(KunDailyPanel, props)) })
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('en')
  request.mockReset()
  subscribe.mockReset().mockReturnValue(() => {})
  vi.clearAllMocks()
})
afterEach(() => {
  if (ui) act(() => ui.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Kun daily activity', () => {
  it('renders real progress, priority, and proof; reading activity or hiding the tab never mutates the queue', async () => {
    await show()
    expect(request.mock.calls).toEqual([['/v1/rooms/kun/direct/daily']])
    expect(ui.root.findByProps({ role: 'progressbar' }).props['aria-valuenow']).toBe(2)
    expect(text()).toContain('src/first.ts:42')
    expect(text()).toContain('Ranked by impact')
    expect(text()).toContain('The saved file parses as JSON')
    expect(ui.root.findAllByType('input')).toHaveLength(0)
    act(() => button('View activity').props.onClick())
    expect(text()).toContain('Verification history')
    expect(text()).toContain('Kun is retrying')
    const escape = () => ui.root.findByType('section').props.onKeyDown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() })
    act(escape)
    expect(props.onCollapse).not.toHaveBeenCalled()
    expect(text()).toContain('Up next')
    act(escape)
    expect(props.onCollapse).toHaveBeenCalledOnce()
    await act(async () => ui.update(createElement(KunDailyPanel, { ...props, active: false })))
    expect(ui.toJSON()).toBeNull()
    expect(request).toHaveBeenCalledOnce()
  })

  it('keeps the selected record as the worker advances and coalesces local updates', async () => {
    vi.useFakeTimers()
    await show()
    act(() => button('View activity').props.onClick())
    const emit = subscribe.mock.calls[0][0]
    request.mockResolvedValue({ ...view, items: [{ ...item, phase: 'verified', events: [...item.events, { at, kind: 'verified', attempt: 2 }] }] })
    await act(async () => {
      emit({ roomId: 'other', kind: 'kun_daily.updated' })
      emit({ roomId: 'kun', kind: 'message.created' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(request).toHaveBeenCalledOnce()
    await act(async () => {
      emit({ roomId: 'kun', kind: 'kun_daily.updated' })
      emit({ roomId: 'kun', kind: 'kun_daily.updated' })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(request).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Verified by Kun')
    expect(text()).toContain('Verification history')
    expect(text()).toContain('Number.isNaN')
  })

  it('shows paused work as paused, not running, with no per-item confirmation', async () => {
    await i18n.changeLanguage('zh')
    await show({ status: 'paused', mode: 'paused', nextCheck: undefined })
    expect(text()).toContain('工作进度已保留')
    expect(text()).toContain('接下来')
    expect(text()).not.toContain('小 Kun 正在验证')
    expect(text()).not.toContain('kunDaily')
    expect(ui.root.findAllByProps({ role: 'progressbar' })).toHaveLength(0)
    act(() => button('已暂停').props.onClick())
    expect(props.onSettings).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledOnce()
  })

  it('does not manufacture a queue or progress when no project is connected', async () => {
    await show({ project: '', scope: '', items: [], mode: 'observe', status: 'unconnected', lastCheck: undefined, nextCheck: undefined })
    expect(text()).toContain('Connect a local Git project')
    expect(text()).not.toContain('Up next')
    expect(text()).not.toContain('Next check')
  })

  it('sends only the scoped policy to the desktop and does not optimistically authorize on cancel', async () => {
    const change = vi.fn(async () => ({ confirmed: false }))
    vi.stubGlobal('window', { kunGui: { setKunDailyPolicy: change } })
    await show({ mode: 'observe' }, true)
    await act(async () => { button('Auto-repair').props.onClick() })
    expect(change.mock.calls).toEqual([[{ roomId: 'kun', scope: view.scope, mode: 'repair', revision: 7 }]])
    expect(button('Check only').props['aria-pressed']).toBe(true)
    expect(request).toHaveBeenCalledOnce()
    change.mockResolvedValue({ confirmed: true })
    request.mockResolvedValue(view)
    await act(async () => { button('Auto-repair').props.onClick() })
    expect(button('Auto-repair').props['aria-pressed']).toBe(true)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('disables automatic edits for a read-only conversation', async () => {
    vi.stubGlobal('window', { kunGui: { setKunDailyPolicy: vi.fn() } })
    await show({ mode: 'observe', canRepair: false }, true)
    expect(button('Auto-repair').props.disabled).toBe(true)
    expect(button('Pause checks').props.disabled).toBe(false)
  })
})
