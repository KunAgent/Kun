import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CompactToolbar, type CompactToolbarProps } from './compact-toolbar'
import { buildCloudView, type CloudCapabilities, type CompactCloudInput, type CompactCloudStatus } from './cloud-status'
import { compactToolbarCopy } from './copy'
import { SyncStatusPopover } from './sync-status-popover'

const off: CompactCloudStatus = {
  identity: 'synthetic:test:local', signedIn: true, bound: false, enabled: false,
  pending: 0, conflicts: [], recovery: 0, omitted: 0, pause: null, lastSync: null
}
const synced = { ...off, enabled: true, bound: true, lastSync: Date.UTC(2026, 10, 30, 12, 30) }
const baseProps: CompactToolbarProps = {
  dateLabel: '11月30日', selectedDay: '2026-11-30', today: '2026-11-30', viewMode: 'page', cloud: { status: off }
}
const render = (overrides: Partial<CompactToolbarProps> = {}): string =>
  renderToStaticMarkup(createElement(CompactToolbar, { ...baseProps, ...overrides }))
const noop = () => {}

describe('compact toolbar render', () => {
  it('keeps all narrow-window entries named, without opening a dialog on mount', () => {
    const html = render({ pinned: true, localSave: 'saved', onPreviousDay: noop, onNextDay: noop,
      onSelectView: noop, onTogglePin: noop, onDockToWorkbench: noop, onOpenOriginalNote: noop, onOpenDesktop: noop })
    for (const label of ['日记待办工具栏', '待办', '笔记', '前一天', '后一天', '清单', '四象限', '日历', '取消置顶',
      '更多操作', '展开桌面待办', '仅本机，待办同步']) {
      expect(html).toContain(`aria-label="${label}"`)
    }
    expect(html).not.toContain('停靠到工作台')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('role="dialog"')
  })

  it('omits unwired actions and leaves view selection disabled', () => {
    const html = render()
    expect(html).not.toMatch(/前一天|后一天|更多操作|停靠到工作台|窗口置顶|展开桌面待办/)
    expect(html).toMatch(/aria-label="清单"[^>]*aria-pressed="true"[^>]*disabled/)
    expect(html).toMatch(/aria-label="笔记"[^>]*disabled/)
  })

  it('marks today and only offers returning to it from a different date', () => {
    expect(render({ onToday: noop })).toContain('aria-current="date"')
    expect(render({ onToday: noop })).not.toContain('回到今天')
    expect(render({ selectedDay: '2026-11-29', onToday: noop })).toContain('aria-label="回到今天"')
    expect(render({ selectedDay: '2026-11-29' })).not.toContain('回到今天')
  })

  it('reuses an existing date picker and otherwise uses the date trigger', () => {
    const html = render({ datePicker: createElement('div', { id: 'calendar-slot' }), onChooseDate: noop })
    expect(html).toContain('id="calendar-slot"')
    expect(html).not.toContain('选择日期：')
    expect(render({ onChooseDate: noop })).toContain('aria-label="选择日期：11月30日"')
  })

  it('leaves the calendar in charge of month navigation', () => {
    const html = render({ viewMode: 'calendar', onPreviousDay: noop, onNextDay: noop,
      datePicker: createElement('div', { id: 'calendar-slot' }) })
    expect(html).toMatch(/aria-label="日历"[^>]*aria-pressed="true"/)
    expect(html).not.toMatch(/calendar-slot|前一天|后一天|日期导航/)
  })

  it('shows docked expand and collapse, not the standalone pin/dock buttons', () => {
    const html = render({ surface: 'docked', onOpenDesktop: noop, onCollapseQuickNote: noop,
      onDockToWorkbench: noop, onTogglePin: noop })
    expect(html).toContain('展开桌面待办')
    expect(html).toContain('收起速记')
    expect(html).not.toMatch(/停靠到工作台|窗口置顶/)
  })

  it('puts real state and tone attributes on the trigger even with the hook success sentinel', () => {
    expect(render({ cloud: { status: synced, error: '' } })).toContain('class="ct-sync" data-phase="synced" data-tone="success"')
    expect(render({ cloud: { status: { ...synced, pending: 2 }, error: ' ' } })).toContain('待同步 2，待办同步')
    expect(render({ cloud: { error: 'todo_service_not_ready' } })).toContain('class="ct-sync" data-phase="permission-unconfirmed" data-tone="warning"')
    expect(render({ cloud: {} })).not.toContain('ct-spin')
  })
})

const popover = (input: CompactCloudInput, capabilities: CloudCapabilities = {}): string =>
  renderToStaticMarkup(createElement(SyncStatusPopover, {
    id: 'sync-panel', view: buildCloudView(input, capabilities), copy: compactToolbarCopy('zh-CN'),
    onAction: noop, onClose: noop
  }))

describe('sync status popover render', () => {
  it('says categories are local-only and exposes opt-in only with the executable bridge', () => {
    const readOnly = popover({ status: off }, { privacy: true })
    expect(readOnly).toContain('待办和分类只保存在这台设备')
    expect(readOnly).not.toMatch(/开启会员同步|is-quiet/)
    const wired = popover({ status: off }, { configure: true, privacy: true })
    expect(wired).toContain('开启会员同步')
    expect(wired).toContain('开启前会先让你确认')
    expect(wired).toMatch(/is-quiet[^>]*>.*隐私说明/)
  })

  it('refreshes status on an unconfirmed permission without implying a service outage', () => {
    const html = popover({ error: 'todo_service_not_ready' }, { retry: true })
    expect(html).toContain('暂时无法确认同步权限')
    expect(html).toContain('刷新同步状态')
    expect(html).not.toMatch(/开启会员同步|复查权限|宕机|服务中断/)
  })

  it('shows last success as history while pending, paused, or expired', () => {
    for (const status of [{ ...synced, pending: 3 }, { ...synced, pause: 'todo_sync_paused' }, { ...synced, pause: 'vip_expired' }]) {
      const html = popover({ status }, { configure: true, retry: true })
      expect(html).toContain('上次成功：')
      expect(html).not.toMatch(/正在同步|已同步|恢复本机同步/)
      expect(html).toContain('暂停本机同步')
    }
    expect(popover({ status: { ...synced, lastSync: null } })).toContain('尚未同步')
  })

  it('escapes original conflict text and renders only allowed choices', () => {
    const conflict = { opId: 'op-1', local: '<script>local</script>', cloud: '云端版本内容', keep: true }
    const html = popover({ status: { ...synced, conflicts: [conflict, { ...conflict, opId: 'op-2' }] } }, { configure: true })
    expect(html).toContain('&lt;script&gt;local&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('云端版本内容')
    expect(html).toContain('采用云端版本')
    expect(html).toContain('保留本机编辑')
    expect(html).toContain('另有 1 项待处理')
    expect(popover({ status: { ...synced, conflicts: [{ ...conflict, keep: false }] } }, { configure: true }))
      .not.toContain('保留本机编辑')
  })
})
