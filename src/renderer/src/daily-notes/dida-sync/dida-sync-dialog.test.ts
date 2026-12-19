/** @vitest-environment jsdom */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNDATED_NOTE_DAY } from '@shared/daily-notes'
import { defaultDidaSyncConfig, type DailyNotesDidaSyncBridge, type DidaSyncStatus } from '@shared/daily-notes-dida365'
import { CalendarView } from '../calendar-view'
import { dailyNotesCopy } from '../copy'
import { DatePicker } from '../date-picker'
import { mountDesktop, today } from '../desktop/desktop-test-fixture'
import { QuickTaskInput } from '../quick-task-input'
import { DidaSyncDialog } from './dida-sync-dialog'
import { useDidaSync, type DidaSyncController } from './use-dida-sync'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

function makeController(overrides: Partial<DidaSyncController> = {}): DidaSyncController {
  const status: DidaSyncStatus = {
    identity: 'guest:0:local',
    connected: false,
    region: 'dida365',
    authMode: null,
    accountLabel: null,
    phase: 'disconnected',
    config: defaultDidaSyncConfig('dida365'),
    projects: [],
    lastSyncAt: null,
    lastSyncSummary: null,
    pendingOAuth: null,
    completedHistorySupported: null,
    conflicts: [],
    error: null,
    errorCode: null
  }
  return {
    available: true,
    status,
    busy: false,
    error: null,
    clearError: vi.fn(),
    refresh: vi.fn(async () => undefined),
    connectApiToken: vi.fn(async () => true),
    startOAuth: vi.fn(async () => true),
    completeOAuthManual: vi.fn(async () => true),
    cancelOAuth: vi.fn(async () => true),
    updateConfig: vi.fn(async () => true),
    refreshProjects: vi.fn(async () => true),
    syncNow: vi.fn(async () => true),
    resolveConflict: vi.fn(async () => true),
    disconnect: vi.fn(async () => true),
    ...overrides
  }
}

async function setInput(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('DidaSyncDialog & undated task pool UI', () => {
  it('supports Dida365/TickTick region switching, API token connection, and custom OAuth submission', async () => {
    const controller = makeController()
    await act(async () => {
      root.render(h(DidaSyncDialog, { locale: 'zh-CN', controller, onClose: vi.fn() }))
    })

    const regionSelect = host.querySelector<HTMLSelectElement>('#dida-region-select')!
    await setInput(regionSelect, 'ticktick')

    const tokenInput = host.querySelector<HTMLInputElement>('input[type="password"]')!
    await setInput(tokenInput, 'my_ticktick_api_token_1234')

    const submitBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('验证并开启同步')
    )!
    await act(async () => { submitBtn.click() })

    expect(controller.connectApiToken).toHaveBeenCalledWith(
      expect.objectContaining({
        region: 'ticktick',
        token: 'my_ticktick_api_token_1234',
        config: expect.objectContaining({
          syncInbox: true,
          syncSubtasks: true,
          syncTags: true,
          syncCompletedHistory: true
        })
      })
    )

    // Switch to Custom OAuth tab
    const oauthTab = [...host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(b =>
      b.textContent?.includes('OAuth')
    )!
    await act(async () => { oauthTab.click() })

    const textInputs = [...host.querySelectorAll<HTMLInputElement>('.dida-form input')]
    await setInput(textInputs[0]!, 'custom_client_id')
    await setInput(textInputs[1]!, 'custom_client_secret')

    const oauthBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('前往浏览器授权')
    )!
    await act(async () => { oauthBtn.click() })
    expect(controller.startOAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        region: 'ticktick',
        clientId: 'custom_client_id',
        clientSecret: 'custom_client_secret'
      })
    )
  })

  it('keeps the initial submit action outside the scroller and reveals errors above the fields', async () => {
    const controller = makeController()
    const props = { locale: 'zh-CN', controller, onClose: vi.fn() }
    await act(async () => { root.render(h(DidaSyncDialog, props)) })
    const body = host.querySelector<HTMLElement>('dialog > .dida-dialog-body')!
    const submit = host.querySelector<HTMLButtonElement>('dialog > footer button[type="submit"]')!
    expect(submit.form).toBe(body.querySelector('form'))
    expect(submit.disabled).toBe(true)
    const token = body.querySelector<HTMLInputElement>('input[type="password"]')!
    await setInput(token, 'short')
    expect(submit.disabled).toBe(true)
    await setInput(token, 'example-token')
    expect(submit.disabled).toBe(false)
    await act(async () => { body.querySelector<HTMLButtonElement>('[aria-label="显示口令"]')!.click() })
    expect(token.type).toBe('text')
    await act(async () => { body.querySelector<HTMLButtonElement>('[aria-label="隐藏口令"]')!.click() })
    expect(token.type).toBe('password')

    body.scrollTop = 180
    await act(async () => {
      root.render(h(DidaSyncDialog, { ...props, controller: { ...controller, error: '验证失败' } }))
    })
    expect(body.scrollTop).toBe(0)
    expect(body.querySelector('[role="alert"]')?.textContent).toBe('验证失败')
    expect(token.value).toBe('example-token')
    await act(async () => { host.querySelector<HTMLButtonElement>('footer button[type="button"]')!.click() })
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(controller.connectApiToken).not.toHaveBeenCalled()
  })

  it('preserves first-sync options when switching authentication methods with the keyboard', async () => {
    const controller = makeController()
    await act(async () => { root.render(h(DidaSyncDialog, { locale: 'en-US', controller, onClose: vi.fn() })) })
    const history = host.querySelector<HTMLInputElement>('.dida-history input')!
    const range = () => host.querySelector<HTMLSelectElement>('select[aria-label="Completed task lookback"]')
    await setInput(range()!, '90')
    await act(async () => { history.click() })
    expect(range()).toBeNull()
    await act(async () => { history.click() })
    const [token, oauth] = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    await act(async () => {
      token.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(oauth)
    expect(oauth.getAttribute('aria-selected')).toBe('true')
    expect(range()?.value).toBe('90')
    const [id, secret] = host.querySelectorAll<HTMLInputElement>('[role="tabpanel"] input')
    await setInput(id, 'example-id')
    await setInput(secret, 'example-secret')
    await act(async () => { host.querySelector<HTMLButtonElement>('footer button[type="submit"]')!.click() })
    expect(controller.startOAuth).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ completedHistoryDays: 90, syncCompletedHistory: true, pushLocalCompletedOnInit: false })
    }))
    expect(controller.updateConfig).not.toHaveBeenCalled()
  })

  it('renders connected status, conflicts resolution, and sync controls', async () => {
    const controller = makeController({
      status: {
        identity: 'guest:0:local',
        connected: true,
        region: 'dida365',
        authMode: 'api-token',
        accountLabel: '滴答清单 · API 口令 (…1234)',
        phase: 'idle',
        config: defaultDidaSyncConfig('dida365'),
        projects: [{ id: 'p1', name: '工作' }],
        lastSyncAt: Date.parse('2026-12-14T10:00:00+08:00'),
        lastSyncSummary: { pulled: 4, pushed: 2, completedPulled: 1, conflicts: 1, omitted: 0 },
        pendingOAuth: null,
        completedHistorySupported: true,
        conflicts: [
          {
            conflictId: 'conf_1',
            localTaskId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            remoteTaskId: 'rem_1',
            title: '预算评审',
            fields: ['title'],
            localSummary: '[未完成] 本地标题',
            remoteSummary: '[未完成] 滴答标题',
            detectedAt: Date.now()
          }
        ],
        error: null,
        errorCode: null
      }
    })

    await act(async () => {
      root.render(h(DidaSyncDialog, { locale: 'zh-CN', controller, onClose: vi.fn() }))
    })

    expect(host.textContent).toContain('滴答清单 · API 口令')
    expect(host.textContent).toContain('发现 1 项双端编辑冲突')
    expect(host.querySelector('footer button[type="submit"]')).toBeNull()
    await setInput(host.querySelector<HTMLSelectElement>('.dida-history select')!, '7')
    expect(controller.updateConfig).toHaveBeenCalledWith({ completedHistoryDays: 7 })

    const useRemote = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('采用滴答清单')
    )!
    await act(async () => { useRemote.click() })
    expect(controller.resolveConflict).toHaveBeenCalledWith({ conflictId: 'conf_1', keepLocal: false })

    const syncNowBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('立即同步')
    )!
    await act(async () => { syncNowBtn.click() })
    expect(controller.syncNow).toHaveBeenCalledTimes(1)
  })

  it('filters undated inbox.md tasks in the No date view and adds new tasks to UNDATED_NOTE_DAY', async () => {
    const onAddTask = vi.fn(async () => true)
    await mountDesktop(root, {
      onAddTask,
      tasks: [
        { id: 'dated-1', day: today, line: 0, parentLine: null, text: 'Today work', done: false, quadrant: null },
        { id: 'undated-1', day: UNDATED_NOTE_DAY, line: 0, parentLine: null, text: 'Someday idea', done: false, quadrant: 2 }
      ]
    })

    const noDateBtn = [...host.querySelectorAll<HTMLButtonElement>('.dnt-side button')].find(b =>
      b.textContent?.includes('No date')
    )!
    await act(async () => { noDateBtn.click() })

    const titles = [...host.querySelectorAll('.dnt-main .dnt-task-button strong')].map(el => el.textContent)
    expect(titles).toEqual(['Someday idea'])

    const addInput = host.querySelector<HTMLInputElement>('.dnt-add input')!
    await setInput(addInput, 'New undated task')
    const form = host.querySelector<HTMLFormElement>('.dnt-add')!
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(onAddTask).toHaveBeenCalledWith({ title: 'New undated task', day: UNDATED_NOTE_DAY, listId: null })
  })

  it('supports in-place credential re-auth, two-step disconnect confirmation, and stops shortcut leakage', async () => {
    const parentKeyDown = vi.fn()
    const controller = makeController({
      status: {
        identity: 'guest:0:local',
        connected: true,
        region: 'dida365',
        authMode: 'api-token',
        accountLabel: '滴答清单 · API 口令 (…1234)',
        phase: 'reauth_required',
        config: defaultDidaSyncConfig('dida365'),
        projects: [],
        lastSyncAt: null,
        lastSyncSummary: null,
        pendingOAuth: null,
        completedHistorySupported: null,
        conflicts: [],
        error: '凭证已失效',
        errorCode: 'unauthorized'
      }
    })

    await act(async () => {
      root.render(
        h('div', { onKeyDown: parentKeyDown }, h(DidaSyncDialog, { locale: 'zh-CN', controller, onClose: vi.fn() }))
      )
    })

    // Key events inside the dialog must not leak to outer daily-notes shortcut listeners
    const dialog = host.querySelector<HTMLDialogElement>('dialog.dida-dialog')!
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }))
    })
    expect(parentKeyDown).not.toHaveBeenCalled()

    // In-place credential update submits without disconnecting
    const reauthBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('更新凭证 / 重授')
    )!
    await act(async () => { reauthBtn.click() })

    const tokenInput = host.querySelector<HTMLInputElement>('.dida-reauth-panel input[type="password"]')!
    await setInput(tokenInput, 'new_valid_token_987654')
    const updateSubmit = [...host.querySelectorAll<HTMLButtonElement>('.dida-reauth-panel button[type="submit"]')][0]!
    await act(async () => { updateSubmit.click() })
    expect(controller.connectApiToken).toHaveBeenCalledWith({ region: 'dida365', token: 'new_valid_token_987654' })
    expect(controller.disconnect).not.toHaveBeenCalled()

    // Disconnect requires explicit second confirmation click
    const disconnectBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('断开关联')
    )!
    await act(async () => { disconnectBtn.click() })
    expect(controller.disconnect).not.toHaveBeenCalled()
    expect(host.textContent).toContain('确认断开关联')

    const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b =>
      b.textContent?.includes('确认断开')
    )!
    await act(async () => { confirmBtn.click() })
    expect(controller.disconnect).toHaveBeenCalledTimes(1)
  })

  it('hydrates async status and immediately reveals pending OAuth manual completion panel', async () => {
    const baseController = makeController({ status: null })
    await act(async () => {
      root.render(h(DidaSyncDialog, { locale: 'zh-CN', controller: baseController, onClose: vi.fn() }))
    })

    const hydratedController = makeController({
      completeOAuthManual: baseController.completeOAuthManual,
      status: {
        identity: 'guest:0:local',
        connected: false,
        region: 'ticktick',
        authMode: null,
        accountLabel: null,
        phase: 'authorizing',
        config: defaultDidaSyncConfig('ticktick'),
        projects: [],
        lastSyncAt: null,
        lastSyncSummary: null,
        pendingOAuth: {
          flowId: 'flow_42',
          region: 'ticktick',
          authUrl: 'https://ticktick.com/oauth/authorize?state=xyz',
          redirectUri: 'http://127.0.0.1:43191/oauth/dida365/callback',
          expiresAt: Date.now() + 600_000
        },
        completedHistorySupported: null,
        conflicts: [],
        error: null,
        errorCode: null
      }
    })
    await act(async () => {
      root.render(h(DidaSyncDialog, { locale: 'zh-CN', controller: hydratedController, onClose: vi.fn() }))
    })

    expect(host.querySelector<HTMLSelectElement>('#dida-region-select')?.value).toBe('ticktick')
    expect(host.textContent).toContain('正在等待浏览器完成授权回调')

    const manualInput = host.querySelector<HTMLInputElement>('.dida-oauth-pending input[type="text"]')!
    await setInput(manualInput, 'code_manual_77')
    const completeBtn = host.querySelector<HTMLButtonElement>('.dida-oauth-pending button[type="submit"]')!
    await act(async () => { completeBtn.click() })
    expect(baseController.completeOAuthManual).toHaveBeenCalledWith({
      flowId: 'flow_42',
      codeOrUrl: 'code_manual_77'
    })
  })

  it('handles UNDATED_NOTE_DAY safely in DatePicker, CalendarView, and QuickTaskInput without Invalid Date', async () => {
    const copy = dailyNotesCopy('zh-CN')
    const add = vi.fn(async () => true)

    await act(async () => {
      root.render(
        h(
          'div',
          null,
          h(DatePicker, {
            locale: 'zh-CN',
            copy,
            title: '无日期任务池',
            selected: UNDATED_NOTE_DAY,
            today,
            days: [today, UNDATED_NOTE_DAY],
            noteDays: new Set([today, UNDATED_NOTE_DAY]),
            summaries: {},
            disabled: false,
            onInspectMonth: vi.fn(),
            onPick: vi.fn()
          }),
          h(CalendarView, {
            locale: 'zh-CN',
            copy,
            month: today.slice(0, 7),
            selected: UNDATED_NOTE_DAY,
            today,
            dayTitle: today,
            noteDays: new Set([today]),
            summaries: {},
            tasks: [],
            disabled: false,
            hidden: false,
            onChangeMonth: vi.fn(),
            onPickDay: vi.fn(),
            onOpenPage: vi.fn(),
            onOpenTask: vi.fn(),
            onToggleTask: vi.fn(),
            onAddTask: vi.fn()
          }),
          h(QuickTaskInput, {
            day: UNDATED_NOTE_DAY,
            copy,
            disabled: false,
            add
          })
        )
      )
    })

    // Open DatePicker popover and verify zero Invalid Date / NaN text
    const trigger = host.querySelector<HTMLButtonElement>('.note-title-button')!
    await act(async () => { trigger.click() })
    expect(host.textContent).not.toContain('Invalid Date')
    expect(host.textContent).not.toContain('NaN')

    // QuickTaskInput expands cleanly with optional date and submits to UNDATED_NOTE_DAY
    const titleInput = host.querySelector<HTMLInputElement>('.note-quick-title input')!
    await act(async () => { titleInput.focus() })
    const dateInput = host.querySelector<HTMLInputElement>('.note-quick-options input[type="date"]')!
    expect(dateInput.required).toBe(false)
    expect(dateInput.value).toBe('')
    await setInput(titleInput, 'Quick inbox idea')
    const quickForm = host.querySelector<HTMLFormElement>('form.note-quick-input')!
    await act(async () => {
      quickForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(add).toHaveBeenCalledWith('Quick inbox idea', UNDATED_NOTE_DAY, null, '')
  })

  it('useDidaSync clears busy and surfaces errors even when onStatusChanged fires mid-action', async () => {
    let statusListener: ((event: { scope: string }) => void) | null = null
    const baseStatus = makeController().status!
    const syncingStatus: DidaSyncStatus = { ...baseStatus, connected: true, phase: 'syncing' }
    const doneStatus: DidaSyncStatus = { ...baseStatus, connected: true, phase: 'idle', accountLabel: '滴答清单 · API 口令 (…9999)' }
    let currentGetStatus: DidaSyncStatus = baseStatus

    const bridge: DailyNotesDidaSyncBridge = {
      getStatus: vi.fn(async () => currentGetStatus),
      connectApiToken: vi.fn(async () => {
        currentGetStatus = syncingStatus
        statusListener?.({ scope: 'guest:0:local' })
        await Promise.resolve()
        currentGetStatus = doneStatus
        return doneStatus
      }),
      startOAuth: vi.fn(async () => baseStatus),
      completeOAuthManual: vi.fn(async () => baseStatus),
      cancelOAuth: vi.fn(async () => baseStatus),
      updateConfig: vi.fn(async () => baseStatus),
      refreshProjects: vi.fn(async () => baseStatus),
      syncNow: vi.fn(async () => {
        statusListener?.({ scope: 'guest:0:local' })
        await Promise.resolve()
        throw new Error('Dida API unauthorized (401)')
      }),
      resolveConflict: vi.fn(async () => baseStatus),
      disconnect: vi.fn(async () => baseStatus),
      onStatusChanged: vi.fn(listener => {
        statusListener = listener
        return () => { statusListener = null }
      })
    }

    let latest!: DidaSyncController
    function Harness() {
      latest = useDidaSync(bridge, 'guest:0:local')
      return h(DidaSyncDialog, { locale: 'zh-CN', controller: latest, onClose: vi.fn() })
    }

    await act(async () => {
      root.render(h(Harness))
    })
    expect(latest.busy).toBe(false)

    // Mid-action onStatusChanged refresh must NOT leave busy stuck at true
    let ok = false
    await act(async () => {
      ok = await latest.connectApiToken({ region: 'dida365', token: 'valid_token_9999' })
    })
    expect(ok).toBe(true)
    expect(latest.busy).toBe(false)
    expect(latest.status?.phase).toBe('idle')
    expect(latest.status?.connected).toBe(true)

    // Mid-action onStatusChanged refresh before rejection must still clear busy AND show error
    let syncOk = true
    await act(async () => {
      syncOk = await latest.syncNow()
    })
    expect(syncOk).toBe(false)
    expect(latest.busy).toBe(false)
    expect(latest.error).toContain('401')
  })
})
