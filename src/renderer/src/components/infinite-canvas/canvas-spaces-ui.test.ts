// @vitest-environment jsdom
import { act, createElement as h, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InfiniteCanvas } from './InfiniteCanvas'
import { CanvasTerminal } from './CanvasTerminal'
import type { CanvasWorkspace } from './CanvasWorkspace'
import { addCard, newBoard, updateCard } from './canvas-model'
import { loadBoard, loadCatalog, saveBoard } from './canvas-storage'
import { loadSpaces } from './canvas-spaces'

const project = '/demo'
const state = { workspaceRoot: project, codeWorkspaceRoots: ['/another/demo'], activeThreadId: 'chat' }
const terminal = { dispose: vi.fn(), setActive: vi.fn(), selection: vi.fn() }
const start = vi.fn(() => terminal)
vi.mock('./canvas-terminal-session', () => ({ openCanvasTerminal: () => start() }))
vi.mock('../../store/chat-store', () => ({ useChatStore: (select: (s: typeof state) => unknown) => select(state) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('../../i18n', () => ({ default: { t: (key: string) => key, language: 'en' } }))
vi.mock('../chat/WorkspaceModeTabs', () => ({ WorkspaceModeTabs: () => null }))
vi.mock('../sidebar/SidebarPrimitives', () => ({
  SidebarFrame: ({ children }: { children: ReactNode }) => children,
  SidebarSectionHeader: () => null,
  SidebarTreeRow: ({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) =>
    h('button', { title, onClick }, children)
}))
vi.mock('../workbench/UsageQuotaPanel', () => ({ UsageQuotaPanel: ({ activeThreadId }: { activeThreadId: string }) => `Quota: ${activeThreadId}` }))
// Replace the gesture layer with a deterministic edit, retaining the real
// terminal lifecycle and the same active/hidden contract as CanvasWorkspace.
vi.mock('./CanvasWorkspace', () => ({
  CanvasWorkspace: ({ board, change, active, rail, spaces }: ComponentProps<typeof CanvasWorkspace>) =>
    h('main', { hidden: !active }, rail?.(), spaces,
      h('button', { title: 'Edit', onClick: () => change(b => {
        const next = addCard(b, 'agent', 'draft', { width: 800, height: 600 })
        return updateCard(next, 'draft', { draft: 'new text', x: 725 })
      }) }, 'Edit'),
      board.cards.map(card => card.kind === 'terminal'
        ? h(CanvasTerminal, { key: card.id, root: board.root, id: card.id, active, onTitle: vi.fn() })
        : h('span', { key: card.id }, card.draft)))
}))

let host: HTMLDivElement
let root: Root
function mount(collapsed = true): void {
  root = createRoot(host)
  act(() => root.render(h(InfiniteCanvas, {
    active: true, width: 200, collapsed, fused: true, toggleSidebar: vi.fn(), beginResize: vi.fn(),
    onCodeOpen: vi.fn(), onWriteOpen: vi.fn(), onOpenThread: vi.fn()
  })))
}
function click(title: string): void {
  const button = host.querySelector<HTMLButtonElement>(`main:not([hidden]) button[title="${title}"]`)
  expect(button, title).toBeTruthy()
  act(() => button!.click())
}
function submit(name: string): void {
  const input = host.querySelector('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals()
})

it('keeps the old terminal mounted, flushes the outgoing board and reloads only the selected space', () => {
  const area = { width: 800, height: 600 }
  const legacy = addCard(addCard(newBoard(project), 'terminal', 'shell', area), 'agent', 'draft', area)
  saveBoard(updateCard({ ...legacy, name: 'Legacy' }, 'draft', { draft: 'old text', x: 45 }))
  mount()
  expect(start).toHaveBeenCalledTimes(1)
  click('Add workspace'); submit('Experiment')
  const id = loadSpaces(project).current
  expect(terminal.setActive).toHaveBeenLastCalledWith(false)
  expect(host.querySelector('main:not([hidden])')?.textContent).not.toContain('old text')
  click('Edit'); click('Rename workspace'); submit('Design')
  expect(loadSpaces(project).current).toBe(id)
  click('Default workspace')
  expect(terminal.setActive).toHaveBeenLastCalledWith(true)
  expect(terminal.dispose).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledTimes(1)
  expect(loadBoard(project, id).cards[0]).toMatchObject({ draft: 'new text', x: 725 })
  expect(loadBoard(project).cards[1]).toMatchObject({ draft: 'old text', x: 45 })
  expect(loadCatalog([]).folders[0]).toEqual({ root: project, name: 'Legacy', count: 2 })
  click('Design')
  act(() => root.unmount())
  expect(terminal.dispose).toHaveBeenCalledTimes(1)
  mount()
  expect(host.querySelector('nav [aria-current]')?.textContent).toBe('Design')
  expect(host.textContent).toContain('new text')
  expect(start).toHaveBeenCalledTimes(1)
})

it('returns to the selected workspace in each folder without changing chat or adding synthetic folder paths', () => {
  mount(false)
  click('Add workspace'); submit('One')
  click('/another/demo')
  expect(host.querySelector('.ic-spaces [aria-current]')?.textContent).toBe('Default workspace')
  click('Add workspace'); submit('Two')
  click(project)
  expect(host.querySelector('.ic-spaces [aria-current]')?.textContent).toBe('One')
  click('/another/demo')
  expect(host.querySelector('.ic-spaces [aria-current]')?.textContent).toBe('Two')
  expect(loadCatalog([]).folders.map(folder => folder.root)).toEqual([project, '/another/demo'])
  expect(state.workspaceRoot).toBe(project)
  expect(state.activeThreadId).toBe('chat')
})

it('keeps the current board and the entered name when saving the index fails', () => {
  mount()
  click('Add workspace')
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
  submit('Unsaved')
  expect(host.querySelector('input')?.value).toBe('Unsaved')
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not save')
  expect(host.querySelector('nav [aria-current]')?.textContent).toBe('Default workspace')
})

it('opens quota on demand and only queries account computers for a signed-in owner', async () => {
  const list = vi.fn().mockResolvedValue({ devices: [] })
  const getState = vi.fn().mockResolvedValue({ status: 'anonymous', user: null })
  vi.stubGlobal('kunGui', { mobileLink: { accountComputers: { list } }, kunAccount: { getState, onState: () => () => {} } })
  mount()
  click('Quota and usage')
  expect(host.textContent).toContain('Quota: chat')
  const close = () => act(() => host.querySelector<HTMLButtonElement>('[aria-label=Close]')!.click())
  close()
  await act(async () => { click('Manage devices') })
  expect(host.textContent).toContain('Sign in')
  expect(list).not.toHaveBeenCalled()
  close()
  getState.mockResolvedValue({ status: 'authenticated', user: { id: 'owner' } })
  await act(async () => { click('Manage devices') })
  expect(list).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('Account remote computers')
})
