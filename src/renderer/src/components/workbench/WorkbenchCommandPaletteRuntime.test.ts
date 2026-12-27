// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { selectProjectPreview } from '../../history-reference/project-preview-state'
import { useChatStore } from '../../store/chat-store'
import { closeChatFind, useChatFindStore } from '../chat/chat-find'
import { collectPaletteSources } from '../../palette/palette-sources'
import type { useWorkbenchCommandPalette } from '../../palette/useWorkbenchCommandPalette'
import { WorkbenchCommandPaletteRuntime, type WorkbenchCommandPaletteRuntimeProps } from './WorkbenchCommandPaletteRuntime'

let input: Parameters<typeof useWorkbenchCommandPalette>[0]
vi.mock('../../palette/useWorkbenchCommandPalette', () => ({
  useWorkbenchCommandPalette: (value: typeof input) => { input = value; return { open: false } }
}))
vi.mock('./KeyboardShortcutsModal', () => ({ KeyboardShortcutsModal: () => null }))
vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key })
}))

it.each(['win32', 'darwin'])('scopes shortcuts and previously rendered commands to the visible conversation on %s', async platform => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { platform })
  const initial = useChatStore.getState()
  const root = createRoot(document.createElement('div'))
  const actions = { archiveThread: vi.fn(), pinThread: vi.fn(), setInput: vi.fn(), setComposerModel: vi.fn() }
  const props = {
    sources: { route: 'chat', activeThreadId: 'A', workspaceRoot: '/sample', threads: [], codeWorkspaceRoots: [],
      runtimeReady: true, canCreateNewThread: true, extensionRightRailItems: [], skillCommands: [], composerModelGroups: [] },
    shortcutContext: { composerMode: 'agent', setComposerMode: vi.fn(), handleGuiPlanCommand: vi.fn() }, actions
  } as unknown as WorkbenchCommandPaletteRuntimeProps
  const find = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF',
    ctrlKey: platform === 'win32', metaKey: platform === 'darwin', cancelable: true }))
  const ids = () => collectPaletteSources(input).map(entry => entry.id)
  try {
    useChatStore.setState({ route: 'chat', activeThreadId: 'A', workspaceRoot: '/sample', adeDraftOpen: false })
    await act(async () => { root.render(createElement(WorkbenchCommandPaletteRuntime, props)) })
    const before = input.handlers
    const commands = ['action:archive', 'action:pin', 'cmd:find-in-chat', 'cmd:toggle-plan-mode']
    expect(ids()).toEqual(expect.arrayContaining(commands))
    act(() => selectProjectPreview({ key: 'codex:B', label: 'Codex', provider: 'codex', updatedAtMs: 0,
      session: { sessionId: 'B', path: '/sample.jsonl', title: 'Preview', workspace: '/sample', archived: false, updatedAt: '' } }))
    expect(ids().filter(id => commands.includes(id) || id.startsWith('slash:'))).toEqual([])
    expect(find()).toBe(false)
    before['shortcut-command']('find-in-chat')
    before['shortcut-command']('toggle-plan-mode')
    before['thread-action']('archive', 'A')
    before['thread-action']('pin', 'A')
    before.compose('do not replace the original draft')
    expect(useChatFindStore.getState().openThreadId).toBeNull()
    expect(props.shortcutContext.setComposerMode).not.toHaveBeenCalled()
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled()
    act(() => selectProjectPreview())
    expect(ids()).toEqual(expect.arrayContaining(commands))
    find()
    expect(useChatFindStore.getState().openThreadId).toBe('A')
    input.handlers['thread-action']('pin', 'A')
    expect(actions.pinThread).toHaveBeenCalledWith('A', true)
    act(() => useChatStore.setState({ activeThreadId: 'C' }))
    before['thread-action']('archive', 'A')
    expect(actions.archiveThread).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    closeChatFind()
    selectProjectPreview()
    useChatStore.setState(initial)
    vi.unstubAllGlobals()
  }
})
