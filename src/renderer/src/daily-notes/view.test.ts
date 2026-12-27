/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { undoDepth } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DailyCloudStatus, DailyNoteChangedEvent, DailyNoteSnapshot, DailyNotesApi } from '@shared/daily-notes'
import { DailyNotesView } from './view'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createMemoryApi(initialFiles: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initialFiles))
  const started: Array<{ prompt: string; title: string; workspaceRoot: string | null }> = []
  const docked: Array<{ day?: string; viewMode?: string }> = []
  const listeners = new Set<(event: DailyNoteChangedEvent) => void>()
  const snapshot = (day: string): DailyNoteSnapshot => {
    const markdown = files.get(day) ?? ''
    return { markdown, revision: markdown }
  }

  const api: DailyNotesApi = {
    context: async () => ({ locale: 'zh', theme: 'light', pinned: true, canPin: true }),
    listDays: async () => [...files.keys()].sort().reverse(),
    read: async day => snapshot(day),
    save: async (day, markdown, revision) => {
      const current = snapshot(day)
      if (current.revision !== revision) return { status: 'conflict', current }
      files.set(day, markdown)
      return { status: 'saved', revision: markdown }
    },
    setPinned: async enabled => enabled,
    onCloseRequest: () => () => undefined,
    rollover: async () => ({ movedCount: 0, fromMarkdown: '', toMarkdown: '' }),
    sendToKun: async () => ({ ok: true, roomId: 'room-1', messageId: 'm-1', agentLabel: '小Kun' }),
    startThread: async request => {
      started.push(request)
      return { ok: true, threadId: 'thr-new-7', title: 'KunRepo' }
    },
    listTargets: async () => ({
      activeWorkspaceRoot: '/repo/KunRepo',
      projects: [{ root: '/repo/KunRepo', label: 'KunRepo' }],
      threads: [{
        id: 'thr-dragged-9',
        title: '排查内存泄漏',
        workspaceRoot: '/repo/KunRepo',
        workspaceLabel: 'KunRepo',
        status: 'running'
      }]
    }),
    dockToWorkbench: async payload => {
      docked.push(payload ?? {})
      return true
    },
    openLink: async () => true,
    onExternalChange: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    watchLinks: async urls => Object.fromEntries(urls.map(url => [url, {
      url,
      tone: 'running' as const,
      statusText: '运行中 · KunRepo'
    }]))
  }

  const updateElsewhere = (day: string, markdown: string): void => {
    files.set(day, markdown)
    for (const listener of listeners) listener({ day, days: [...files.keys()].sort().reverse() })
  }
  return { api, files, started, docked, updateElsewhere }
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

function localCloudStatus(identity: string): DailyCloudStatus {
  return {
    scope: 'local', identity, signedIn: true, enabled: false, bound: false,
    pending: 0, conflicts: [], recovery: 0, omitted: 0, pause: null, lastSync: null, removedDraftScopes: []
  }
}

describe('DailyNotesView title-first navigation and editing', () => {
  let host: HTMLDivElement
  let root: Root

  async function select(selector: string, value: string) {
    await act(async () => {
      const input = host.querySelector<HTMLSelectElement>(selector)!
      input.value = value
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    vi.restoreAllMocks()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  async function openSyncMenu() {
    await act(async () => { host.querySelector<HTMLButtonElement>('.ct-sync')!.click() })
  }

  async function activateSync() {
    const action = [...host.querySelectorAll<HTMLButtonElement>('.ct-popover .ct-action')]
      .find(button => button.textContent === '开启会员同步')
    expect(action).toBeDefined()
    await act(async () => { action!.click() })
  }

  it('surfaces unfinished tasks beyond the history page and retries only the failed date', async () => {
    const today = new Date()
    const previous = (offset: number) => {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset, 12)
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }
    const old = previous(9)
    const missing = previous(2)
    const { api } = createMemoryApi({
      ...Object.fromEntries([1, 2, 3, 4, 5].map(offset => [previous(offset), '- [x] Completed task'])),
      [old]: '- [ ] Older unfinished task'
    })
    const originalRead = api.read
    let fails = true
    const read = api.read = vi.fn(async day => {
      if (day === missing && fails) throw new Error('read failed')
      return originalRead(day)
    })
    await act(async () => { root.render(createElement(DailyNotesView, { api })) })
    await flush()
    const unfinished = () => host.querySelector('.agenda')!
    expect(unfinished().textContent).toContain('Older unfinished task')
    expect(unfinished().textContent).not.toContain('Completed task')
    expect(host.querySelector('.note-quick-empty')).toBeNull()
    const failed = () => host.querySelector('[data-note-host-notice="batch"]')
    expect(failed()?.getAttribute('role')).toBe('alert')
    fails = false
    vi.mocked(read).mockClear()
    await act(async () => { failed()!.querySelector<HTMLButtonElement>('button')!.click() })
    expect(read).toHaveBeenCalledExactlyOnceWith(missing)
    expect(failed()).toBeNull()
    const toggle = () => host.querySelector<HTMLInputElement>(`[data-stream-day="${old}"] input`)
    await act(async () => { toggle()!.click() })
    expect(toggle()).toBeNull()
    await select('.agenda-state select', 'done')
    expect(toggle()?.checked).toBe(true)
    await act(async () => { toggle()!.click() })
    await select('.agenda-state select', 'pending')
    expect(unfinished().textContent).toContain('Older unfinished task')
  })

  it('does not read tasks before confirming ownership, and keeps tasks editable after a sync failure', async () => {
    const day = '2026-11-27'
    const { api } = createMemoryApi({ [day]: '- [ ] Local task' })
    const read = vi.spyOn(api, 'read')
    api.cloudStatus = vi.fn(async () => { throw new Error('network_error') })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    expect(read).not.toHaveBeenCalled()
    expect(host.querySelector('main [role="alert"]')).not.toBeNull()
    expect(host.querySelector('.note-compact-empty')).toBeNull()
    vi.mocked(api.cloudStatus).mockResolvedValue({ ...localCloudStatus('confirmed'), pause: 'network_error' })
    await act(async () => { host.querySelector<HTMLButtonElement>('main button')!.click() })
    await flush()
    expect(read).toHaveBeenCalledWith(day, 'confirmed')
    expect(host.querySelector('.note-compact-sync')?.textContent).toContain('本机待办仍可编辑')
    expect(host.querySelector<HTMLInputElement>('.note-current-rows input')?.disabled).toBe(false)
  })

  it.each([
    ['vip_todo_cloud_sync_required', 'membership-required', '当前账号没有待办云同步权限，本机待办仍可编辑。'],
    ['vip_expired', 'expired', '云端待办仍会保留，本机待办仍可编辑。'],
    ['todo_service_not_ready', 'permission-unconfirmed', '本机待办仍可编辑。'],
    ['todo_client_not_allowed', 'client-blocked', '本机待办仍可编辑。']
  ])('explains %s when enabling cloud sync from the notebook', async (code, phase, message) => {
    const { api } = createMemoryApi({})
    api.cloudStatus = async () => localCloudStatus('test')
    api.configureCloud = vi.fn(async () => {
      throw new Error(`Error invoking remote method 'daily-notes:cloud-configure': Error: ${code}`)
    })
    await act(async () => { root.render(createElement(DailyNotesView, { api })) })
    await flush()
    await openSyncMenu()
    expect(api.configureCloud).not.toHaveBeenCalled()
    await activateSync()
    expect(api.configureCloud).toHaveBeenCalledOnce()
    expect(api.configureCloud).toHaveBeenCalledWith('enable', 'test')
    const dialog = host.querySelector('.ct-popover[role="dialog"]')
    expect(dialog?.getAttribute('data-phase')).toBe(phase)
    expect(dialog?.querySelector('.ct-pop-summary')?.textContent).toBe(message)
    expect(host.querySelector('.note-overview')).not.toBeNull()
    expect(dialog?.textContent).not.toContain('daily-notes:cloud-configure')
  })

  it('discards a late membership refusal after switching Kun accounts', async () => {
    const { api } = createMemoryApi({})
    let identity = 'free-account', scopeChanged: () => void, refuse: (error: Error) => void
    api.cloudStatus = async () => localCloudStatus(identity)
    api.onCloudScopeChanged = listener => { scopeChanged = listener; return () => {} }
    api.configureCloud = () => new Promise<void>((_, reject) => { refuse = reject })
    await act(async () => { root.render(createElement(DailyNotesView, { api })) })
    await flush()
    await openSyncMenu()
    await activateSync()
    identity = 'paid-account'
    await act(async () => { scopeChanged() })
    await act(async () => { refuse(new Error('vip_todo_cloud_sync_required')) })
    expect(host.querySelector('.ct-sync')?.getAttribute('data-phase')).toBe('off')
    await openSyncMenu()
    expect(host.querySelector('.ct-popover')?.textContent).not.toContain('当前账号没有待办云同步权限')
  })

  it('moves a task using the source revision and notebook identity, then refreshes the list', async () => {
    const day = '2026-11-27', next = '2026-11-28', markdown = '- [ ] Check prints'
    const { api, files } = createMemoryApi({ [day]: markdown })
    api.cloudStatus = async () => localCloudStatus('confirmed')
    api.moveTask = vi.fn(async () => {
      files.set(day, '')
      files.set(next, markdown)
      return true
    })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-current-rows .note-task-open')!.click() })
    const date = host.querySelector<HTMLInputElement>('.note-task-detail input[type=date]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(date, next)
      date.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    expect(api.moveTask).toHaveBeenCalledWith(day, next, { line: 0, taskId: undefined }, markdown, 'confirmed')
    expect(host.querySelector('.note-task-detail')).toBeNull()
    expect(host.querySelector('.note-current-rows .note-task-open')).toBeNull()
  })

  it('adds from the always-visible composer and undoes a completion in the original note', async () => {
    const day = '2026-11-27'
    const { api, files } = createMemoryApi({ [day]: '# Notes' })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    const title = host.querySelector<HTMLInputElement>('.note-quick-title input')!
    await act(async () => {
      title.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Check prints')
      title.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-quick-input button[type="submit"]')!.click() })
    await flush()
    expect(title.value).toBe('')
    expect(files.get(day)).toContain('- [ ] Check prints')
    await act(async () => { host.querySelector<HTMLInputElement>('.note-current-rows input')!.click() })
    await flush()
    expect(files.get(day)).toContain('- [x] Check prints')
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-task-undo button')!.click() })
    await flush()
    expect(files.get(day)).toContain('- [ ] Check prints')
  })

  it('renders continuous day stream, drills into Focus View, launches direct session, and docks to workbench', async () => {
    const today = '2026-11-27'
    const yesterday = '2026-11-26'
    const { api, files, started, docked } = createMemoryApi({
      [today]: '- [ ] 重构大纲组件 !1\n  - 保留纯 Markdown 存储',
      [yesterday]: '- [x] 完成调研纪要 !2'
    })

    await act(async () => {
      root.render(createElement(DailyNotesView, { api, targetDay: today }))
    })
    await flush()
    await flush()

    await select('.agenda-state select', 'all')
    const streamSection = host.querySelector(`[data-stream-day="${yesterday}"]`)
    expect(streamSection).not.toBeNull()
    expect(streamSection?.textContent).toContain('完成调研纪要')

    const overview = host.querySelector<HTMLElement>('.note-overview')!
    expect(overview.textContent).not.toContain('保留纯 Markdown 存储')
    expect(host.querySelector('.cm-editor')).toBeNull()
    const box = () => overview.querySelector<HTMLInputElement>('input[aria-label="重构大纲组件"]')!
    await act(async () => { box().click() })
    expect(box().checked).toBe(true)
    expect(host.querySelector('.note-task-detail')).toBeNull()
    await act(async () => { box().click() })
    overview.scrollTop = 32
    const title = overview.querySelector<HTMLButtonElement>('[aria-label="重构大纲组件: 查看待办详情"]')!
    await act(async () => { title.click() })

    const detail = host.querySelector('.note-task-detail')!
    expect(detail.querySelector('h1')?.textContent).toBe('重构大纲组件')
    expect(detail.textContent).toContain('保留纯 Markdown 存储')
    expect(overview.hidden).toBe(true)

    // Direct Start Session from Focus View pre-fills task + indented sub-note and binds kun://thread.
    const startBtn = host.querySelector<HTMLButtonElement>('[aria-label="重构大纲组件: 直接启动会话"]')
    expect(startBtn).not.toBeNull()
    await act(async () => { startBtn!.click() })
    await flush()

    const dialog = host.querySelector('[role="dialog"][aria-label="从待办直接启动会话"]')
    expect(dialog).not.toBeNull()
    const launchBtn = Array.from(dialog!.querySelectorAll('button')).find(b => b.textContent?.includes('启动会话'))
    await act(async () => { launchBtn!.click() })
    await flush()

    expect(started).toHaveLength(1)
    expect(started[0].prompt).toContain('重构大纲组件')
    expect(started[0].prompt).toContain('保留纯 Markdown 存储')
    expect(files.get(today)).toContain('[KunRepo](kun://thread/thr-new-7)')

    // Status pill more-actions menu supports unlinking the bound session.
    const moreBtn = host.querySelector<HTMLButtonElement>('[aria-label="重构大纲组件: 更多操作"]')
    expect(moreBtn).not.toBeNull()
    await act(async () => { moreBtn!.click() })
    const unlinkItem = Array.from(host.querySelectorAll('[role="menuitem"]')).find(b => b.textContent?.includes('解除关联')) as HTMLButtonElement
    await act(async () => { unlinkItem.click() })
    await flush()
    expect(files.get(today)).not.toContain('kun://thread/thr-new-7')

    // Breadcrumb returns from Focus View back to day stream.
    const backCrumb = host.querySelector<HTMLButtonElement>('.note-crumb-back')
    await act(async () => { backCrumb!.click() })
    await flush()
    expect(host.querySelector('.note-task-detail')).toBeNull()
    expect(overview.hidden).toBe(false)
    expect(overview.scrollTop).toBe(32)
    expect(document.activeElement).toBe(title)

    // The compact toolbar groups docking under More.
    const toolbarMore = host.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')
    if (toolbarMore) await act(async () => { toolbarMore.click() })
    const dockBtn = host.querySelector<HTMLButtonElement>('[aria-label="停靠到工作台"]')
    await act(async () => { dockBtn!.click() })
    await flush()
    expect(docked).toEqual([{ day: today, viewMode: 'page' }])
  })

  it('renders docked surface controls and accepts dragged sidebar threads', async () => {
    const today = '2026-11-27'
    const { api, files } = createMemoryApi({ [today]: '' })
    const onPopout = vi.fn()
    const onCloseDocked = vi.fn()

    await act(async () => {
      root.render(createElement(DailyNotesView, {
        api,
        surface: 'docked',
        targetDay: today,
        onPopout,
        onCloseDocked
      }))
    })
    await flush()

    const container = host.querySelector('.daily-notes.is-docked')!
    expect(container).not.toBeNull()

    // Drop a sidebar conversation onto the docked notes panel.
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: {
        types: ['application/x-kun-thread-id'],
        getData: (type: string) => (type === 'application/x-kun-thread-id' ? 'thr-dragged-9' : '')
      }
    })
    await act(async () => { container.dispatchEvent(dropEvent) })
    await flush()
    expect(files.get(today)).toBe('- [ ] 排查内存泄漏 [排查内存泄漏](kun://thread/thr-dragged-9)')

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="弹出为独立小窗"]')!.click()
      host.querySelector<HTMLButtonElement>('[aria-label="收起分栏"]')!.click()
    })
    await flush()
    expect(onPopout).toHaveBeenCalledOnce()
    expect(onCloseDocked).toHaveBeenCalledOnce()
  })

  it('keeps the full desktop draft when a remote check wins, including after reopening', async () => {
    const day = '2026-11-27'
    const base = '- [ ] Review'
    const checked = '- [x] Review'
    const { api, files, updateElsewhere } = createMemoryApi({ [day]: base })
    const save = api.save
    let release!: () => void
    const paused = new Promise<void>(resolve => { release = resolve })
    const saving = vi.spyOn(api, 'save').mockImplementationOnce(async (...args) => {
      await paused
      return save(...args)
    })
    const clipboard = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } })
    const render = async () => {
      await act(async () => { root.render(createElement(DailyNotesView, { api, surface: 'docked', targetDay: day })) })
      await flush()
      await act(async () => { host.querySelector<HTMLButtonElement>('.note-open-original')!.click() })
    }
    await render()
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
    const draft = base + '\nDesktop draft'
    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\nDesktop' } })
      view.dispatch({ changes: { from: view.state.doc.length, insert: ' draft' } })
      updateElsewhere(day, checked)
      release()
    })
    await flush()

    expect(saving).toHaveBeenCalledExactlyOnceWith(day, base + '\nDesktop', base)
    expect(files.get(day)).toBe(checked)
    expect(view.state.doc.toString()).toBe(draft)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('草稿仍保留')
    await act(async () => { root.render(null) })
    await render()
    expect(EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)?.state.doc.toString()).toBe(draft)
    const recover = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '复制草稿并载入最新版')
    await act(async () => { recover!.click() })
    await flush()
    expect(clipboard).toHaveBeenCalledWith(draft)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)?.state.doc.toString()).toBe(checked)
    expect(saving).toHaveBeenCalledTimes(1)
  })

  it('saves edits made during an in-flight save against the acknowledged revision', async () => {
    const day = '2026-11-27'
    const { api, files } = createMemoryApi({ [day]: 'Base' })
    const save = api.save
    let release!: () => void
    const paused = new Promise<void>(resolve => { release = resolve })
    const saving = vi.spyOn(api, 'save').mockImplementationOnce(async (...args) => {
      await paused
      return save(...args)
    })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-open-original')!.click() })
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: ' next' } })
      view.dispatch({ changes: { from: view.state.doc.length, insert: ' edit' } })
      expect(saving).toHaveBeenCalledTimes(1)
      release()
    })
    await flush()
    expect(saving).toHaveBeenNthCalledWith(1, day, 'Base next', 'Base')
    expect(saving).toHaveBeenNthCalledWith(2, day, 'Base next edit', 'Base next')
    expect(files.get(day)).toBe('Base next edit')
  })

  it('installs incoming Markdown before allowing edits against its revision', async () => {
    const day = '2026-11-27'
    const base = '- [ ] Review'
    const checked = '- [x] Review'
    const { api, files, updateElsewhere } = createMemoryApi({ [day]: base })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-open-original')!.click() })
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
    await act(async () => {
      updateElsewhere(day, checked)
      await Promise.resolve()
      await Promise.resolve()
      expect(view.state.doc.toString()).toBe(checked)
      expect(undoDepth(view.state)).toBe(0)
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\nDesktop edit' } })
    })
    expect(files.get(day)).toBe(checked + '\nDesktop edit')
  })

  it('keeps a conflicting docked draft and its editor visible when another date is requested', async () => {
    const day = '2026-12-03', next = '2026-12-04'
    const { api, files } = createMemoryApi({ [day]: '原文', [next]: '下一天' })
    const frame = (targetDay: string, focusNonce: number) => root.render(createElement(DailyNotesView, {
      api, surface: 'docked', targetDay, targetViewMode: 'page', focusNonce
    }))
    await act(async () => frame(day, 1))
    await flush()
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-open-original')!.click() })
    const editor = EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement)!
    files.set(day, 'Agent 已写入')
    await act(async () => { editor.dispatch({ changes: { from: editor.state.doc.length, insert: ' 我的草稿' } }) })
    await flush()
    await act(async () => frame(next, 2))
    await flush()
    expect(host.querySelector<HTMLElement>('.daily-notes')?.dataset.selectedDay).toBe(day)
    expect(host.querySelector('.cm-content')?.textContent).toContain('我的草稿')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('草稿')
    expect(files.get(day)).toBe('Agent 已写入')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const recover = [...host.querySelectorAll('button')].find(button => button.textContent === '复制草稿并载入最新版')!
    await act(async () => recover.click())
    expect(writeText).toHaveBeenCalledWith('原文 我的草稿')
    await act(async () => frame(next, 3))
    await flush()
    expect(host.querySelector<HTMLElement>('.daily-notes')?.dataset.selectedDay).toBe(next)
  })

  it('keeps nested tasks in detail and restores the original day and row after editing a historical task', async () => {
    const day = '2026-11-27'
    const previous = '2026-11-26'
    const { api, files } = createMemoryApi({
      [day]: '- [ ] Today task',
      [previous]: '- [ ] Historical title !1\n  First paragraph\n\n  Second paragraph\n  - [ ] Child title !2\n    Child notes\n  - [ ] Another child'
    })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    const overview = host.querySelector<HTMLElement>('.note-overview')!
    const row = overview.querySelector<HTMLButtonElement>(`[data-stream-day="${previous}"] .note-task-open`)!
    expect(overview.textContent).not.toMatch(/paragraph|Child title|Child notes/)
    overview.scrollTop = 48
    await act(async () => { row.click() })
    await flush()

    const detail = () => host.querySelector<HTMLElement>('.note-task-detail')!
    expect(host.querySelector<HTMLElement>('.daily-notes')!.dataset.selectedDay).toBe(previous)
    expect(detail().querySelector('.note-detail-description')!.textContent).toBe('First paragraph\n\nSecond paragraph')
    expect(detail().textContent).not.toContain('Child notes')
    await act(async () => { detail().querySelector<HTMLButtonElement>('[aria-label="Child title: 查看待办详情"]')!.click() })
    expect(detail().querySelector('h1')!.textContent).toBe('Child title')
    expect(detail().querySelector('.note-detail-description')!.textContent).toBe('Child notes')
    await act(async () => {
      detail().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(detail().querySelector('h1')!.textContent).toBe('Historical title')
    await act(async () => { detail().querySelector<HTMLInputElement>('[aria-label="Child title"]')!.click() })
    const editButton = () => detail().querySelector<HTMLButtonElement>('.note-detail-meta button')!
    await act(async () => { editButton().click() })
    const title = detail().querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      title.focus()
      title.value = 'Historical title updated'
      editButton().click()
    })
    expect(detail().querySelector('h1')!.textContent).toBe('Historical title updated')
    await act(async () => { detail().querySelector<HTMLButtonElement>('.note-crumb-back')!.click() })
    await flush()

    expect(host.querySelector<HTMLElement>('.daily-notes')!.dataset.selectedDay).toBe(day)
    expect(overview.scrollTop).toBe(48)
    expect(document.activeElement).toBe(row)
    expect(row.textContent).toContain('Historical title updated')
    expect(files.get(previous)).toContain('- [x] Child title !2\n    Child notes')
    expect(files.get(day)).toBe('- [ ] Today task')
  })

  it('shares scope and status across views and classifies same-line history in its original file', async () => {
    const old = '2020-03-10'
    const older = '2020-03-09'
    const { api, files } = createMemoryApi({ [old]: '- [ ] Review', [older]: '- [ ] Review', '2099-01-01': '- [ ] Later' })
    await act(async () => { root.render(createElement(DailyNotesView, { api })) })
    await flush()
    expect(host.querySelectorAll('.agenda-day')).toHaveLength(2)
    await select('.agenda-range select', 'today')
    expect(host.querySelector('.agenda-day')).toBeNull()
    await select('.agenda-range select', 'past')
    await act(async () => { host.querySelector<HTMLButtonElement>('.ct-modes button:nth-child(2)')!.click() })
    expect(host.querySelectorAll('.note-unsorted-tray .note-task-open')).toHaveLength(2)
    expect(host.querySelector<HTMLSelectElement>('.agenda-range select')!.value).toBe('past')
    await select('.note-unsorted-tray select', '2')
    expect(files.get(old)).toContain('!2')
    expect(files.get(older)).toBe('- [ ] Review')
    await act(async () => { host.querySelector<HTMLInputElement>('[data-quadrant="2"] input')!.click() })
    expect(files.get(old)).toContain('[x]')
    await select('.agenda-state select', 'done')
    expect(host.querySelector('[data-quadrant="2"] .agenda-meta')?.textContent).toContain('2020')
    await select('.agenda-state select', 'pending')
    await select('.agenda-range select', 'all')
    expect(host.querySelector('.agenda')?.textContent).toContain('Later')
  })

  it('counts matching root tasks in the calendar and opens the specific day on double click', async () => {
    const day = '2020-03-16'
    const { api } = createMemoryApi({ [day]: '- [ ] Parent\n  - [ ] Child\n- [x] Closed', '2020-03-15': '- [ ] Other' })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day, targetViewMode: 'calendar' })) })
    await flush()
    const cell = () => host.querySelector<HTMLButtonElement>(`[data-calendar-day="${day}"]`)!
    expect(cell().querySelector('sup')?.textContent).toBe('1')
    expect(host.querySelector('.note-month-legend')?.textContent).toContain('本月共 2 项')
    await select('.agenda-state select', 'all')
    expect(cell().querySelector('sup')?.textContent).toBe('2')
    await act(async () => { cell().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    expect(host.querySelectorAll('.agenda-day')).toHaveLength(1)
    expect(host.querySelector('.agenda')?.textContent).toContain('Closed')
    expect(host.querySelector('.agenda')?.textContent).not.toContain('Other')
  })

  it('adds to an undated scope without changing the current dated page', async () => {
    const { api, files } = createMemoryApi({ '2020-03-16': 'Keep' })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: '2020-03-16' })) })
    await flush()
    await select('.agenda-range select', 'undated')
    const title = host.querySelector<HTMLInputElement>('.note-quick-title input')!
    await act(async () => {
      title.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Unscheduled')
      title.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('.note-quick-input button[type="submit"]')!.click() })
    await flush()
    expect(files.get('2020-03-16')).toBe('Keep')
    expect(files.get('inbox')).toContain('- [ ] Unscheduled')
    expect(host.querySelector('.agenda-day')?.textContent).toContain('Unscheduled')
  })

  it('checks the displayed revision when toggling a task in the earlier-day stream', async () => {
    const day = '2026-11-27'
    const previous = '2026-11-26'
    const { api, files } = createMemoryApi({ [day]: 'Today', [previous]: '- [ ] Review' })
    await act(async () => { root.render(createElement(DailyNotesView, { api, targetDay: day })) })
    await flush()
    const check = () => host.querySelector<HTMLInputElement>(`[data-stream-day="${previous}"] input[type="checkbox"]`)!

    await select('.agenda-state select', 'all')
    const updated = '- [x] Review\nRemote note'
    files.set(previous, updated)
    await act(async () => { check().click() })
    expect(files.get(previous)).toBe(updated)
    expect(check().checked).toBe(true)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('查看最新版后重试')

    await act(async () => { check().click() })
    expect(files.get(previous)).toBe('- [ ] Review\nRemote note')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})
