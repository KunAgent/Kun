// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { useWorkPaperSearchMode } from '../../write/work-paper-search-mode'
import { WorkHomeFixture } from './WorkHome.test'

const home = vi.hoisted(() => ({
  focus: false,
  workspace: {
    workspaceRoot: '/work', workspaceRoots: ['/work', '/other'], defaultWorkspaceRoot: '/work',
    whiteboards: {}, openFile: vi.fn(), createWhiteboard: vi.fn()
  },
  session: { id: 'last', title: 'Review notes', anchor: { kind: 'space' } },
  counts: { unread: 2, total: 5 },
  mountWorkSpace: vi.fn(), createWorkDraftDocument: vi.fn(), openPaperImport: vi.fn(),
  openWorkSession: vi.fn(), openPaperView: vi.fn()
}))

vi.mock('../../store/focus-mode-store', () => ({ useFocusModeStore: () => home.focus }))
vi.mock('../../write/write-workspace-store', () => ({
  useWriteWorkspaceStore: Object.assign(
    (select: (state: typeof home.workspace) => unknown) => select(home.workspace),
    { getState: () => home.workspace }
  ),
  writeBasenameFromPath: (path: string) => path.split('/').pop()
}))
vi.mock('../../write/work-session-actions', () => ({
  ...home,
  ensureWorkSpaceMounted: async () => true,
  startWorkPaperSearch: async () => useWorkPaperSearchMode.getState().start()
}))
vi.mock('../../store/chat-store', () => ({ useChatStore: () => [] }))
vi.mock('../../paper/paper-mode-store', () => ({ usePaperModeStore: () => home.counts }))
vi.mock('../../write/write-thread-registry', () => ({ readWriteThreadRegistry: () => ({}) }))
vi.mock('../../write/work-sessions-model', () => ({ buildWorkSessions: () => [home.session] }))
vi.mock('../../write/work-recent-documents', () => ({
  readWorkRecentDocuments: () => [{ path: '/work/report.md', at: Date.now() }]
}))
vi.mock('../../write/work-whiteboard', () => ({ workWhiteboardThreadIds: () => [] }))
vi.mock('../rooms/RoomAvatar', () => ({ RoomAvatarPortrait: () => null }))
vi.mock('../../whiteboard/excalidraw-surface', () => ({ CanvasEngineSwitcher: () => null }))

let mount: HTMLDivElement
let root: Root
function renderHome(): void {
  act(() => root.render(createElement(WorkHomeFixture)))
}
function click(selector: string): void {
  act(() => document.querySelector<HTMLButtonElement>(selector)!.click())
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  home.focus = false
  home.counts = { unread: 2, total: 5 }
  useWorkPaperSearchMode.setState({ enabled: false, depth: 'quick', focusRequest: 0 })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  renderHome()
})

afterEach(() => {
  act(() => root.unmount())
  mount.remove()
  vi.unstubAllGlobals()
})

describe('Work home', () => {
  it('keeps space switching available without the mascot in focus mode', () => {
    expect(mount.querySelector('.work-home-art')).not.toBeNull()
    home.focus = true
    renderHome()
    expect(mount.querySelector('.work-home-art')).toBeNull()
    click('.work-home-space-trigger')
    click('[role="dialog"] button[title="/other"]')
    expect(home.mountWorkSpace).toHaveBeenCalledWith('/other')
  })

  it('routes shortcuts to draft, paper import and title-first whiteboard creation', async () => {
    expect(mount.querySelectorAll('[data-work-home-action]')).toHaveLength(4)
    click('[data-work-home-action="document"]')
    expect(home.createWorkDraftDocument).toHaveBeenCalledOnce()
    click('[data-work-home-action="import"]')
    expect(home.openPaperImport).toHaveBeenCalledOnce()
    await act(async () => { mount.querySelector<HTMLButtonElement>('[data-work-home-action="whiteboard"]')!.click() })
    expect(document.activeElement).toBe(document.querySelector('[data-work-whiteboard-title-input]'))
    expect(home.workspace.createWhiteboard).not.toHaveBeenCalled()
  })

  it('replaces the single find action with research depth controls and restores focus on exit', () => {
    click('[data-work-home-action="search"]')
    expect(document.activeElement).toBe(mount.querySelector('textarea'))
    expect(mount.querySelector('[data-work-home-action="search"]')).toBeNull()
    click('[data-work-paper-search="quick"] button[aria-pressed]')
    expect(useWorkPaperSearchMode.getState().depth).toBe('deep')
    click('.work-paper-search-remove')
    expect(useWorkPaperSearchMode.getState()).toMatchObject({ enabled: false, depth: 'quick' })
    expect(document.activeElement).toBe(mount.querySelector('[data-work-home-action="search"]'))
  })

  it('reopens the session and document and distinguishes library from first import', () => {
    click('[data-work-home-card="continue-session"]')
    expect(home.openWorkSession).toHaveBeenCalledWith(home.session)
    click('[data-work-home-card="recent-document"]')
    expect(home.workspace.openFile).toHaveBeenCalledWith('/work', '/work/report.md')
    click('[data-work-home-card="papers"]')
    expect(home.openPaperView).toHaveBeenCalledWith('library')
    home.counts = { unread: 0, total: 0 }
    renderHome()
    click('[data-work-home-card="papers"]')
    expect(home.openPaperImport).toHaveBeenCalledOnce()
  })
})
