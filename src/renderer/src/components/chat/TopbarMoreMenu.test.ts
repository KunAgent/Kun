// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { useWatchStore } from '../rooms/session-watch'
import { WorkbenchTopActions } from './WorkbenchTopBar'

const bridge = vi.hoisted(() => ({ sendThreadToBot: vi.fn(async () => undefined), watchThreadWithBot: vi.fn(async () => undefined) }))
vi.mock('../rooms/workbench-bridge-actions', () => bridge)

const initial = useChatStore.getState()
const thread = { id: 'thread-1', title: 'Fold rare actions', updatedAt: '2026-12-23T00:00:00.000Z', model: 'm', mode: 'agent', workspace: '/w' }

describe('TopbarMoreMenu', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    useChatStore.setState({ threads: [thread] as never, activeThreadId: thread.id, route: 'chat', busy: false, blocks: [] })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    useChatStore.setState(initial)
    Reflect.deleteProperty(window, 'kunGui')
    vi.clearAllMocks()
  })

  const mount = async (kunGui: Record<string, unknown> = {}): Promise<void> => {
    Object.assign(window, { kunGui })
    await act(async () => root.render(createElement(WorkbenchTopActions, {})))
  }
  const trigger = (): HTMLButtonElement => host.querySelector('button[aria-haspopup="menu"][aria-label="More actions"], button[aria-label="Restarting…"]')!
  const open = async (): Promise<void> => { await act(async () => trigger().click()) }
  const items = (): string[] => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((node) => node.dataset.action ?? '')
  const pick = async (id: string): Promise<void> => {
    await act(async () => document.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!.click())
  }

  it('moves actions into More in two stages and restores the desktop controls', async () => {
    Object.assign(window, { kunGui: { getSettings: async () => ({}) } })
    const onOpenCommandPalette = vi.fn()
    const onToggleTerminal = vi.fn()
    const resize = async (availableWidth: number) => act(async () => {
      root.render(createElement(WorkbenchTopActions, { availableWidth, onOpenCommandPalette, onToggleTerminal }))
    })
    await resize(560)
    await open()
    expect(items()).toEqual(expect.arrayContaining(['palette', 'editor']))
    expect(items()).not.toContain('terminal')
    await pick('palette')
    expect(onOpenCommandPalette).toHaveBeenCalledOnce()
    await resize(360)
    await open()
    expect(items()).toContain('terminal')
    await pick('terminal')
    expect(onToggleTerminal).toHaveBeenCalledOnce()
    await resize(960)
    await open()
    expect(items().filter(id => ['terminal', 'palette', 'editor'].includes(id))).toEqual([])
    expect(host.querySelector('[aria-label="Terminal"]')).not.toBeNull()
  })

  it.each([false, true])('exposes CLI handoff only in desktop chat (remote=%s)', async isRemoteWeb => {
    const runtimeRequest = vi.fn()
    await mount({ runtimeRequest, isRemoteWeb })
    await open()
    expect(items().includes('cli-handoff')).toBe(!isRemoteWeb)
    if (!isRemoteWeb) expect(document.querySelector('[data-action="cli-handoff"]')?.textContent).toContain('Chat ↔ CLI handoff')
    expect(runtimeRequest).not.toHaveBeenCalled()
  })

  it('opens the current chat handoff and requests only that binding before selecting a CLI', async () => {
    const runtimeRequest = vi.fn().mockResolvedValue({ ok: false, status: 409, body: '{}' })
    useChatStore.setState({ workspaceRoot: '/w' })
    const prototype = HTMLDialogElement.prototype
    const methods = { showModal: prototype.showModal, close: prototype.close }
    Object.assign(prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false }
    })
    try {
      await mount({ runtimeRequest })
      await open(); await pick('cli-handoff')
      await act(async () => { await import('../../history-reference/AgentHistoryDialog') })
      expect(runtimeRequest).toHaveBeenCalledOnce()
      expect(runtimeRequest.mock.calls[0].slice(0, 3)).toEqual(['/v1/agent-history/terminal', 'POST',
        JSON.stringify({ threadId: thread.id, workspace: '/w' })])
      expect(document.querySelector('dialog')?.textContent).toContain('No eligible completed session')
      expect(document.querySelector('dialog select')?.textContent).toContain('Claude Code → Kun')
      await act(async () => document.querySelector<HTMLButtonElement>('dialog header button')!.click())
    } finally { Object.assign(prototype, methods) }
  })

  it('lists the occasional session actions by name and offers Watch only while running', async () => {
    await mount({ restartKunServe: vi.fn() })
    await open()
    expect(items()).toEqual(['session-watch', 'send-to-bot', 'task-settings', 'export', 'restart-runtime'])
    await pick('send-to-bot')
    expect(bridge.sendThreadToBot).toHaveBeenCalledWith(expect.objectContaining({ id: 'thread-1' }))
    expect(items()).toEqual([])

    await act(async () => useChatStore.setState({ busy: true }))
    await open()
    expect(items().slice(0, 2)).toEqual(['watch', 'session-watch'])
    await pick('session-watch')
    expect(useWatchStore.getState().intent).toEqual({ threadId: thread.id })
    expect(bridge.watchThreadWithBot).not.toHaveBeenCalled()
    useWatchStore.setState({ intent: null })
    expect(items()).toEqual([])
  })

  it('opens the existing export formats from the menu', async () => {
    await mount()
    await open()
    await pick('export')
    expect(document.querySelector('.kun-export-menu')?.textContent).toContain('Markdown')
  })

  it('keeps the full restart scope in the menu and restarts through the preload bridge', async () => {
    let finish!: (value: { accepted: boolean; error?: string }) => void
    const restartKunServe = vi.fn(() => new Promise<{ accepted: boolean; error?: string }>((resolve) => { finish = resolve }))
    await mount({ restartKunServe })
    await open()
    expect(document.querySelector<HTMLElement>('[data-action="restart-runtime"]')!.title).toContain('Running tasks will be interrupted')
    await pick('restart-runtime')
    expect(restartKunServe).toHaveBeenCalledOnce()
    expect(trigger().getAttribute('aria-label')).toBe('Restarting…')

    await act(async () => finish({ accepted: true, error: 'cleanup failed' }))
    expect(trigger().getAttribute('data-tooltip')).toBe('cleanup failed')
  })
})
