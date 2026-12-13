/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CompactToolbar, type CompactToolbarProps } from './compact-toolbar'
import type { CompactCloudStatus } from './cloud-status'
import { DatePicker } from '../date-picker'
import { dailyNotesCopy } from '../copy'

const off: CompactCloudStatus = {
  identity: 'synthetic:test:local', signedIn: true, bound: false, enabled: false,
  pending: 0, conflicts: [], recovery: 0, omitted: 0, pause: null, lastSync: null
}
const calls = {
  previous: vi.fn(), next: vi.fn(), today: vi.fn(), view: vi.fn(), pin: vi.fn(),
  dock: vi.fn(), desktop: vi.fn(), collapse: vi.fn(), original: vi.fn(), cloud: vi.fn()
}
const props = (overrides: Partial<CompactToolbarProps> = {}): CompactToolbarProps => ({
  dateLabel: '11月30日', selectedDay: '2026-11-30', today: '2026-11-30', viewMode: 'page',
  cloud: { status: off, error: '' },
  cloudCapabilities: { configure: true, privacy: true, recovery: true, retry: true },
  onPreviousDay: calls.previous, onNextDay: calls.next, onToday: calls.today, onSelectView: calls.view,
  onTogglePin: calls.pin, onDockToWorkbench: calls.dock, onOpenDesktop: calls.desktop,
  onOpenOriginalNote: calls.original, onCollapseQuickNote: calls.collapse, onCloudAction: calls.cloud,
  ...overrides
})
let host: HTMLDivElement
let root: Root

const render = (overrides: Partial<CompactToolbarProps> = {}) =>
  act(async () => root.render(createElement(CompactToolbar, props(overrides))))
const byLabel = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')]
    .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]')
const click = (label: string) => act(async () => byLabel(label).click())

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false })
})

describe('compact toolbar interaction', () => {
  it('opens with focus, keeps Tab in the dialog, and restores focus on Escape', async () => {
    await render()
    const trigger = byLabel('仅本机，待办同步')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-controls')).toBe(dialog()?.id)
    expect(document.activeElement).toBe(dialog())
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true })) })
    expect(dialog()?.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(dialog())
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('dismisses outside and from the close button, but not from an inside press', async () => {
    await render()
    const trigger = byLabel('仅本机，待办同步')
    await act(async () => trigger.click())
    await act(async () => { dialog()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(dialog()).not.toBeNull()
    await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(dialog()).toBeNull()
    await act(async () => trigger.click())
    await click('关闭同步状态')
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(calls.cloud).not.toHaveBeenCalled()
  })

  it('only dispatches status refresh or explicitly stopping on a server pause', async () => {
    await render({ cloud: { status: { ...off, enabled: true, bound: true, pause: 'todo_sync_paused', lastSync: 1700000000000 } } })
    const trigger = host.querySelector<HTMLButtonElement>('.ct-sync')!
    expect(trigger.dataset.phase).toBe('paused')
    await act(async () => trigger.click())
    expect(calls.cloud).not.toHaveBeenCalled()
    expect(dialog()?.textContent).not.toMatch(/恢复.*同步|已同步/)
    await click('刷新同步状态')
    await click('暂停本机同步')
    expect(calls.cloud.mock.calls.map(([action]) => action.kind)).toEqual(['retry-status', 'pause'])
  })

  it('does not show non-executable privacy or recovery even if capability flags were supplied', async () => {
    await render({ cloud: { status: { ...off, recovery: 1 } }, onCloudAction: undefined })
    await click('仅本机，待办同步')
    expect(dialog()?.textContent).not.toMatch(/隐私说明|查看本机恢复草稿|开启会员同步/)
    expect(calls.cloud).not.toHaveBeenCalled()
  })

  it('keeps a local saved label and offers a status read, not a permission recheck', async () => {
    await render({ cloud: { error: 'todo_service_not_ready' }, originalOpen: true, localSave: 'saved' })
    await click('待确认，待办同步')
    expect(dialog()?.textContent).toContain('暂时无法确认同步权限')
    expect(host.textContent).toContain('已保存到本机')
    await click('刷新同步状态')
    expect(calls.cloud).toHaveBeenCalledTimes(1)
    expect(calls.cloud).toHaveBeenCalledWith(expect.objectContaining({ kind: 'retry-status' }))
  })

  it('keeps day navigation, views, pin, and expand callbacks wired', async () => {
    await render({ selectedDay: '2026-11-29', pinned: true })
    expect(byLabel('取消置顶').getAttribute('aria-pressed')).toBe('true')
    for (const label of ['前一天', '后一天', '回到今天', '四象限', '取消置顶', '展开桌面待办']) {
      await click(label)
    }
    for (const fn of [calls.previous, calls.next, calls.today, calls.pin, calls.desktop]) {
      expect(fn).toHaveBeenCalledTimes(1)
    }
    expect(calls.view).toHaveBeenCalledWith('quadrants')
  })

  it('opens notes through the note action and returns to to-dos through page', async () => {
    await render({ viewMode: 'quadrants' })
    expect(byLabel('待办').getAttribute('aria-pressed')).toBe('true')
    await click('笔记')
    expect(calls.original).toHaveBeenCalledTimes(1)
    expect(calls.view).not.toHaveBeenCalled()
    await render({ originalOpen: true })
    expect(byLabel('笔记').getAttribute('aria-pressed')).toBe('true')
    expect(byLabel('待办').getAttribute('aria-pressed')).toBe('false')
    await click('待办')
    expect(calls.view).toHaveBeenCalledExactlyOnceWith('page')
  })

  it('puts docking behind More and restores focus when Escape closes it', async () => {
    await render({ viewMode: 'calendar' })
    expect(host.querySelector('[aria-label="停靠到工作台"]')).toBeNull()
    await click('更多操作')
    const dock = byLabel('停靠到工作台')
    expect(document.activeElement).toBe(dock)
    await act(async () => {
      dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.activeElement).toBe(byLabel('更多操作'))
    expect(calls.dock).not.toHaveBeenCalled()
    await click('更多操作')
    await click('停靠到工作台')
    expect(calls.dock).toHaveBeenCalledTimes(1)
    expect(byLabel('更多操作').getAttribute('aria-expanded')).toBe('false')
  })

  it('dismisses More on an outside press without docking', async () => {
    await render()
    await click('更多操作')
    await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(byLabel('更多操作').getAttribute('aria-expanded')).toBe('false')
    expect(calls.dock).not.toHaveBeenCalled()
  })

  it('closes More when the toolbar becomes busy and does not dispatch docking', async () => {
    await render()
    await click('更多操作')
    await render({ busy: true })
    expect(byLabel('更多操作').disabled).toBe(true)
    expect(host.querySelector('[aria-label="停靠到工作台"]')).toBeNull()
    expect(calls.dock).not.toHaveBeenCalled()
  })

  it('reuses the actual date picker without opening the sync menu or changing cloud settings', async () => {
    const onPick = vi.fn()
    const onInspectMonth = vi.fn()
    const copy = dailyNotesCopy('en')
    await render({ datePicker: createElement(DatePicker, {
      locale: 'en', copy, title: 'November 30', selected: '2026-11-30', today: '2026-11-30',
      days: [], noteDays: new Set<string>(), summaries: {}, disabled: false, onInspectMonth, onPick
    }) })
    await click(`${copy.chooseDate}: November 30`)
    const calendar = dialog()
    expect(calendar?.classList.contains('note-popover')).toBe(true)
    expect(onInspectMonth).toHaveBeenCalled()
    const yesterday = calendar?.querySelector<HTMLButtonElement>('[data-day="2026-11-29"]')
    expect(yesterday).toBeTruthy()
    await act(async () => yesterday?.click())
    expect(onPick).toHaveBeenCalledWith('2026-11-29')
    expect(dialog()).toBeNull()
    expect(calls.cloud).not.toHaveBeenCalled()
  })

  it('retains docked expand and collapse actions', async () => {
    await render({ surface: 'docked' })
    await click('展开桌面待办')
    await click('收起速记')
    expect(calls.desktop).toHaveBeenCalledTimes(1)
    expect(calls.collapse).toHaveBeenCalledTimes(1)
  })
})
