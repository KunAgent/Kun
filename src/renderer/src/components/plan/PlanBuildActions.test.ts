// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeAppSettings, type ScheduledTaskV1 } from '@shared/app-settings'
import i18n from '../../i18n'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { usePlanBuildAgentStore } from '../../plan/plan-build-agent-store'
import { resetPlanWorktreePreferenceStoreForTests, usePlanWorktreePreferenceStore } from '../../plan/plan-worktree-preference-store'
import { PlanBuildActions } from './PlanBuildActions'

function scheduledTask(): ScheduledTaskV1 {
  return {
    id: 'schedule-1',
    title: 'Build plan',
    enabled: true,
    prompt: 'Build',
    workspaceRoot: '/tmp/project',
    sourcePlanId: 'plan-1',
    clawChannelId: '',
    providerId: 'deepseek',
    model: 'deepseek-v4-flash',
    reasoningEffort: 'medium',
    mode: 'agent',
    schedule: {
      kind: 'at',
      everyMinutes: 60,
      timeOfDay: '09:00',
      atTime: '2099-08-19T01:00:00.000Z',
      timeZone: 'Asia/Shanghai'
    },
    createdAt: '2099-08-18T00:00:00.000Z',
    updatedAt: '2099-08-18T00:00:00.000Z',
    lastRunAt: '',
    nextRunAt: '2099-08-19T01:00:00.000Z',
    lastStatus: 'idle',
    lastMessage: '',
    lastThreadId: ''
  }
}

const environmentSelector = '[data-plan-worktree-trigger]'
const moreSelector = '[data-plan-build-menu-toggle]'
const menuSelector = '[role="menu"]'
const graphSelector = '[data-plan-build-menu-graph]'
const scheduleSelector = '[data-plan-build-menu-schedule]'
const directSelector = '[data-plan-build-direct]'

function element<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector)
  if (!found) throw new Error(`Expected an element for ${selector}`)
  return found
}

function button(selector: string): HTMLButtonElement {
  return element<HTMLButtonElement>(`button${selector}`)
}

async function click(target: HTMLElement): Promise<void> {
  await act(async () => target.click())
}

async function pressKey(target: Element, key: string): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

const persistedSettings = () => normalizeAppSettings({ schedule: { tasks: [scheduledTask()] } } as never)

describe('PlanBuildActions', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    await i18n.changeLanguage('en')
    resetPlanWorktreePreferenceStoreForTests()
    usePlanWorktreePreferenceStore.getState().initializePlan('plan-1', true, 'codex/')
    usePlanBuildAgentStore.setState({ plans: {}, handoffs: {}, failures: {} })
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue(normalizeAppSettings({} as never))
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    usePlanBuildAgentStore.setState({ plans: {}, handoffs: {}, failures: {} })
    resetPlanWorktreePreferenceStoreForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function render(props: Partial<Parameters<typeof PlanBuildActions>[0]> = {}): Promise<void> {
    await act(async () => root.render(createElement(PlanBuildActions, {
      disabled: false,
      graphEnabled: false,
      variant: 'panel',
      planId: 'plan-1',
      onBuild: vi.fn(),
      ...props
    })))
  }

  it.each([
    ['en', 'Start build', 'Schedule build', 'Graph build'],
    ['zh', '开始构建', '定时构建', 'Graph 构建']
  ] as const)('renders the translated direct, scheduled, and Graph actions in %s', async (locale, direct, schedule, graph) => {
    await i18n.changeLanguage(locale)
    await render({ variant: 'card', graphEnabled: true })

    expect(button(directSelector).textContent).toBe(direct)
    const toggle = button(moreSelector)
    await click(toggle)
    const menu = element(menuSelector)
    expect(menu.parentElement).toBe(document.body)
    expect(toggle.getAttribute('aria-controls')).toBe(menu.id)
    expect(button(scheduleSelector).textContent).toContain(schedule)
    expect(button(graphSelector).textContent).toContain(graph)
  })

  it('shows the persisted schedule and reports its active state', async () => {
    await i18n.changeLanguage('zh')
    vi.mocked(rendererRuntimeClient.getSettings).mockResolvedValue(persistedSettings())
    const onScheduleStateChange = vi.fn()
    await render({ variant: 'card', onScheduleStateChange })

    const text = element('[data-plan-schedule-status]').textContent
    expect(text).toContain('修改定时')
    expect(text).toContain('已设置定时')
    expect(text).toContain('还有')
    expect(text).toContain('执行')
    expect(text).toContain('下次执行：')
    expect(text).not.toContain('定时时间')
    expect(text).not.toContain('仅一次')
    expect(text).not.toContain('Asia/Shanghai')
    expect(text).not.toContain('将于设定时间自动执行')
    expect(onScheduleStateChange).toHaveBeenLastCalledWith(true)
  })

  it('bypasses cached settings when loading the card schedule', async () => {
    vi.mocked(rendererRuntimeClient.getSettings).mockImplementation(async (options) =>
      options?.forceRefresh ? persistedSettings() : normalizeAppSettings({} as never))
    await render({ variant: 'card' })

    expect(rendererRuntimeClient.getSettings).toHaveBeenCalledWith({ forceRefresh: true })
    expect(document.querySelector('[data-plan-schedule-status]')).not.toBeNull()
  })

  it('opens the schedule dialog without building or showing an unpersisted schedule as active', async () => {
    const onBuild = vi.fn()
    await render({ onBuild })
    await click(button(moreSelector))

    expect(document.querySelector(graphSelector)).toBeNull()
    expect(button(scheduleSelector).textContent).toContain('Schedule build')
    expect(button(scheduleSelector).textContent).not.toContain('Edit schedule')
    await click(button(scheduleSelector))

    expect(document.querySelector(menuSelector)).toBeNull()
    expect(document.querySelector('[role="dialog"][aria-label="Schedule build"]')).not.toBeNull()
    expect(document.querySelector('[data-plan-schedule-status]')).toBeNull()
    expect(onBuild).not.toHaveBeenCalled()
  })

  it('offers to edit an already active schedule from the more menu', async () => {
    await i18n.changeLanguage('zh')
    vi.mocked(rendererRuntimeClient.getSettings).mockResolvedValue(persistedSettings())
    await render()
    await click(button(moreSelector))

    expect(button(scheduleSelector).textContent).toContain('修改定时')
    expect(button(scheduleSelector).textContent).not.toContain('定时构建')
    await click(button(scheduleSelector))
    expect(element<HTMLInputElement>('[data-plan-schedule-date]').value).toBe('2099-08-19')
  })

  it('renders the compact panel with the environment and split button controls collapsed', async () => {
    await render({ graphEnabled: true })

    expect(button(directSelector).disabled).toBe(false)
    expect(button(moreSelector).getAttribute('aria-expanded')).toBe('false')
    expect(button(environmentSelector).getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[data-plan-build-schedule]')).toBeNull()
    expect(document.querySelector(menuSelector)).toBeNull()
  })

  it('runs the direct build without opening the more menu', async () => {
    const onBuild = vi.fn()
    await render({ onBuild })
    await click(button(directSelector))

    expect(onBuild).toHaveBeenCalledExactlyOnceWith('direct')
    expect(button(moreSelector).getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector(menuSelector)).toBeNull()
  })

  it('runs Graph when enabled and restores focus to the more toggle', async () => {
    const onBuild = vi.fn()
    await render({ graphEnabled: true, onBuild })
    const toggle = button(moreSelector)
    await click(toggle)
    await click(button(graphSelector))

    expect(onBuild).toHaveBeenCalledExactlyOnceWith('graph')
    expect(document.querySelector(menuSelector)).toBeNull()
    expect(document.activeElement).toBe(toggle)
  })

  it('selects either environment and saves the plan preference', async () => {
    await render()
    const trigger = button(environmentSelector)
    await click(trigger)
    const menu = element(menuSelector)
    expect(trigger.getAttribute('aria-controls')).toBe(menu.id)
    expect(menu.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent).toContain('Agent Worktree')
    await click(button('[data-plan-worktree-option="workspace"]'))

    expect(usePlanWorktreePreferenceStore.getState().plans['plan-1']?.usePromptWorktree).toBe(false)
    expect(trigger.textContent).toContain('Current workspace')
    expect(document.querySelector(menuSelector)).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await click(trigger)
    expect(element('[role="menuitemradio"][aria-checked="true"]').textContent).toContain('Current workspace')
    await click(button('[data-plan-worktree-option="worktree"]'))
    expect(usePlanWorktreePreferenceStore.getState().plans['plan-1']?.usePromptWorktree).toBe(true)
  })

  it('opens with the keyboard and navigates to a different environment for activation', async () => {
    await render()
    const trigger = button(environmentSelector)
    trigger.focus()
    expect((await pressKey(trigger, 'ArrowDown')).defaultPrevented).toBe(true)
    const worktree = button('[data-plan-worktree-option="worktree"]')
    const workspace = button('[data-plan-worktree-option="workspace"]')
    expect(document.activeElement).toBe(worktree)

    expect((await pressKey(worktree, 'ArrowDown')).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(workspace)
    // jsdom does not synthesize native button clicks on Enter or Space.
    await click(element('[role="menuitemradio"]:focus'))
    expect(trigger.getAttribute('data-plan-worktree-trigger')).toBe('workspace')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  it.each([['Escape', moreSelector], ['Escape', environmentSelector], ['Tab', moreSelector]])(
    'closes the open menu with %s from %s and restores its trigger',
    async (key, selector) => {
      await render()
      const trigger = button(selector)
      await click(trigger)
      expect(element(menuSelector).contains(document.activeElement)).toBe(true)
      const event = await pressKey(document.activeElement!, key)

      expect(event.defaultPrevented).toBe(key === 'Escape')
      expect(document.querySelector(menuSelector)).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
    }
  )

  it('switches menus without leaving two open', async () => {
    await render()
    const trigger = button(environmentSelector)
    const more = button(moreSelector)
    await click(trigger)
    await act(async () => {
      more.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      more.click()
    })

    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelectorAll(menuSelector)).toHaveLength(1)
  })

  it('disables the environment and split buttons while building is disabled', async () => {
    const onBuild = vi.fn()
    await render({ disabled: true, onBuild })

    for (const selector of [environmentSelector, directSelector, moreSelector]) {
      const control = button(selector)
      expect(control.disabled).toBe(true)
      await click(control)
    }
    expect(document.querySelector(menuSelector)).toBeNull()
    expect(onBuild).not.toHaveBeenCalled()
  })

  it('focuses the more menu itself when there is no enabled item', async () => {
    await render({ planId: '' })
    const more = button(moreSelector)
    await click(more)
    const menu = element(menuSelector)
    expect(button(scheduleSelector).disabled).toBe(true)
    expect(document.activeElement).toBe(menu)
    await pressKey(menu, 'Escape')
    expect(document.querySelector(menuSelector)).toBeNull()
    expect(document.activeElement).toBe(more)
  })

  describe('external Agent', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('zh')
      usePlanBuildAgentStore.getState().setRoute('plan-1', { agentId: 'codex', model: 'gpt-6.1-codex', credentialMode: 'native-login' })
    })

    it('locks to the task worktree, keeps scheduling available, and hands off via the primary button', async () => {
      const onBuild = vi.fn()
      await render({ variant: 'card', graphEnabled: true, onBuild })

      expect(element('[data-plan-build-task-worktree]').textContent).toContain('任务 Worktree')
      expect(document.querySelector(environmentSelector)).toBeNull()
      expect(button(directSelector).textContent).toContain('交给 codex')
      await click(button(moreSelector))
      expect(button(graphSelector).disabled).toBe(true)
      expect(button(scheduleSelector).disabled).toBe(false)
      expect(document.activeElement).toBe(button(scheduleSelector))
      await click(button(graphSelector))
      expect(onBuild).not.toHaveBeenCalled()
      await click(button(directSelector))
      expect(onBuild).toHaveBeenCalledExactlyOnceWith('direct')
      expect(document.querySelector(menuSelector)).toBeNull()
    })

    it('keeps a refused handoff on the card until dismissed', async () => {
      usePlanBuildAgentStore.getState().setFailure('plan-1', { agentId: 'codex', message: 'codex 暂时不可用：未登录。' })
      await render({ variant: 'card' })

      expect(element('[role="alert"][data-plan-build-failure="codex"]').textContent).toContain('codex 没能接手')
      await click(button('[aria-label="关闭"]'))
      expect(document.querySelector('[data-plan-build-failure]')).toBeNull()
    })

    it('shows the handoff state with a way to rebuild', async () => {
      usePlanBuildAgentStore.getState().setHandoff('plan-1', { threadId: 'thread-9', route: { agentId: 'codex', model: 'gpt-6.1-codex' } })
      await render({ variant: 'card' })

      const handoff = element('[data-plan-build-handoff="codex"]')
      expect(handoff.textContent).toContain('已交给')
      expect(handoff.querySelector('[data-plan-build-open-session]')).not.toBeNull()
      expect(document.querySelector(directSelector)).toBeNull()
      const rebuild = Array.from(handoff.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === '重新构建')
      expect(rebuild).toBeDefined()
      await click(rebuild!)
      expect(document.querySelector(directSelector)).not.toBeNull()
    })
  })
})
