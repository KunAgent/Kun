import { createElement } from 'react'
import { act, create as createRenderer, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { useChatStore } from '../../store/chat-store'
import { selectProjectPreview } from '../../history-reference/project-preview-state'
import { useTrajectoryUiStore } from '../../store/trajectory-ui-store'
import { readStylesheetBundle } from '../../testing/stylesheet-bundle'
import {
  DEFAULT_WINDOWS_CAPTION_WIDTH,
  measureWindowsCaptionInset
} from './use-windows-overlay-inset'
import { WindowsFusedTopBar, type WindowsFusedTopBarProps } from './WindowsFusedTopBar'

const initialChatState = useChatStore.getState()

function baseProps(overrides: Partial<WindowsFusedTopBarProps> = {}): WindowsFusedTopBarProps {
  return {
    leftSidebarCollapsed: false,
    leftSidebarWidth: 304,
    onToggleLeftSidebar: vi.fn(),
    activeView: 'chat',
    onCodeOpen: vi.fn(),
    onWriteOpen: vi.fn(),
    isChatSurface: true,
    busy: true,
    terminalOpen: false,
    onToggleTerminal: vi.fn(),
    rightWorkspaceExpanded: false,
    onToggleRightWorkspace: vi.fn(),
    onOpenCommandPalette: vi.fn(),
    measuredContentWidthOverride: 976,
    ...overrides
  }
}

describe('WindowsFusedTopBar', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh')
    useTrajectoryUiStore.setState({ byThread: {} })
    vi.stubGlobal('window', {
      innerWidth: 1280,
      kunGui: {
        platform: 'win32',
        desktopTitleBarMode: 'custom',
        getSettings: vi.fn().mockResolvedValue({}),
        runDesktopCommand: vi.fn().mockResolvedValue(undefined),
        restartKunServe: vi.fn().mockResolvedValue({ accepted: true }),
        openEditorPath: vi.fn().mockResolvedValue({ ok: true }),
        listEditors: vi.fn().mockResolvedValue({
          defaultEditorId: 'vscode',
          editors: [
            { id: 'vscode', label: 'VS Code', kind: 'editor', available: true, supportsLine: true },
            { id: 'cursor', label: 'Cursor', kind: 'editor', available: true, supportsLine: true }
          ]
        }),
        getGitBranches: vi.fn().mockResolvedValue({
          ok: true,
          repositoryRoot: '/workspace/DeepSeek-GUI',
          primaryRepositoryRoot: '/workspace/DeepSeek-GUI',
          currentBranch: 'develop',
          branches: [],
          dirtyCount: 0
        })
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1 }
    })
    useChatStore.setState({
      ...initialChatState,
      workspaceLabel: 'DeepSeek-GUI',
      workspaceRoot: '/workspace/DeepSeek-GUI',
      activeThreadId: 'thread-1',
      busy: true,
      blocks: [
        { kind: 'user', id: 'u1', turnId: 't1', text: 'Contrast designs' }
      ],
      threads: [{
        id: 'thread-1',
        title: '对比参考案例与现有设计稿的功能，寻找优化方向',
        updatedAt: '2026-12-18T10:00:00.000Z',
        model: 'deepseek-chat',
        mode: 'chat',
        workspace: '/workspace/DeepSeek-GUI'
      }]
    })
  })

  afterEach(() => {
    selectProjectPreview()
    useChatStore.setState(initialChatState)
    useTrajectoryUiStore.setState({ byThread: {} })
    vi.unstubAllGlobals()
  })

  it('renders regular 1280px layout with sidebar alignment, primary title + meta, tools, mini pane and native caption spacer', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(WindowsFusedTopBar, baseProps({ measuredContentWidthOverride: 976 })))
    })

    const header = renderer.root.findByProps({ 'data-windows-fused-topbar': true })
    expect(header.props['data-compact']).toBe('false')
    expect(header.props['data-ultra-narrow']).toBe('false')

    const left = renderer.root.findByProps({ 'data-win-fused-left': true })
    expect(left.props.style).toEqual({ width: '304px' })

    const json = JSON.stringify(renderer.toJSON())
    expect(json).toContain('对比参考案例与现有设计稿的功能，寻找优化方向')
    expect(json).toContain('DeepSeek-GUI')
    expect(json).toContain('develop')
    expect(renderer.root.findByProps({ 'data-win-drag-spacer': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-status-pill': 'running' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-editor-btn': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-terminal-btn': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-workspace-btn': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-more-trigger': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-mini-btn': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-caption-spacer': true })).toBeTruthy()

    // Clicking Running pill opens Trajectory view.
    act(() => renderer.root.findByProps({ 'data-win-status-pill': 'running' }).props.onClick())
    expect(useTrajectoryUiStore.getState().byThread['thread-1']?.view).toBe('trajectory')

    act(() => renderer.unmount())
  })

  it('replaces the title and hides all background session controls during a history preview', async () => {
    useChatStore.setState({ route: 'chat' })
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = createRenderer(createElement(WindowsFusedTopBar, baseProps())) })
    const run = renderer.root.findByProps({ 'data-win-status-pill': 'running' }).props.onClick
    act(() => selectProjectPreview({ key: 'codex:B', label: 'Codex', provider: 'codex', updatedAtMs: 0, session: {
      path: '/sample.jsonl', title: 'Preview B', workspace: '/workspace/DeepSeek-GUI', sessionId: 'B', updatedAt: '', archived: false
    } }))
    const json = JSON.stringify(renderer.toJSON())
    expect(json).toContain('Preview B')
    expect(json).not.toContain('对比参考案例')
    expect(json).not.toContain('data-active-thread-id')
    expect(json).not.toContain('data-win-status-pill')
    act(() => run())
    expect(useTrajectoryUiStore.getState().byThread['thread-1']).toBeUndefined()
    act(() => renderer.root.findByProps({ 'data-win-more-trigger': true }).props.onClick())
    for (const name of ['trajectory', 'watch-session', 'send-to-bot', 'task-settings', 'export-session']) {
      expect(renderer.root.findAllByProps({ 'data-more-item': name })).toHaveLength(0)
    }
    expect(renderer.root.findByProps({ 'data-more-item': 'command-palette' })).toBeTruthy()
    act(() => selectProjectPreview())
    expect(renderer.root.findByProps({ 'data-win-status-pill': 'running' })).toBeTruthy()
    act(() => renderer.unmount())
  })

  it('folds Editor into More and hides Mini Pane below 760px content width (960px window)', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(WindowsFusedTopBar, baseProps({ measuredContentWidthOverride: 656 })))
    })

    expect(renderer.root.findByProps({ 'data-windows-fused-topbar': true }).props['data-compact']).toBe('true')
    expect(renderer.root.findAllByProps({ 'data-win-editor-btn': true })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ 'data-win-mini-btn': true })).toHaveLength(0)
    expect(renderer.root.findByProps({ 'data-win-terminal-btn': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-workspace-btn': true })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-win-caption-spacer': true })).toBeTruthy()

    // Open More menu -> verify all 3 grouped sections & folded Editor item.
    act(() => renderer.root.findByProps({ 'data-win-more-trigger': true }).props.onClick())
    expect(renderer.root.findByProps({ 'data-more-item': 'trajectory' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'watch-session' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'send-to-bot' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'task-settings' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'export-session' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'open-in-editor' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'command-palette' })).toBeTruthy()
    expect(renderer.root.findByProps({ 'data-more-item': 'restart-runtime' })).toBeTruthy()
    expect(JSON.stringify(renderer.toJSON())).toContain('会中断运行中的任务，需再次确认')

    act(() => renderer.unmount())
  })

  it('folds Right Workspace into More and collapses mode switcher at ultra-narrow width (< 540px)', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(WindowsFusedTopBar, baseProps({ measuredContentWidthOverride: 500 })))
    })

    expect(renderer.root.findByProps({ 'data-windows-fused-topbar': true }).props['data-ultra-narrow']).toBe('true')
    expect(renderer.root.findAllByProps({ 'data-win-workspace-btn': true })).toHaveLength(0)
    expect(renderer.root.findByProps({ 'data-workspace-mode-compact': 'true' })).toBeTruthy()

    act(() => renderer.root.findByProps({ 'data-win-more-trigger': true }).props.onClick())
    expect(renderer.root.findByProps({ 'data-more-item': 'right-workspace' })).toBeTruthy()
    act(() => renderer.unmount())
  })

  it('keeps mode switcher and expand toggle when sidebar is collapsed', async () => {
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(WindowsFusedTopBar, baseProps({ leftSidebarCollapsed: true })))
    })

    expect(renderer.root.findByProps({ 'data-windows-fused-topbar': true }).props['data-sidebar-collapsed']).toBe('true')
    expect(renderer.root.findByProps({ 'data-workspace-mode-trigger': true })).toBeTruthy()
    const toggle = renderer.root.findByProps({ 'data-win-sidebar-toggle': true })
    expect(toggle.props['aria-label']).toBe('展开侧边栏')
    act(() => renderer.unmount())
  })

  it('shows amber waiting-for-input pill that leaves trajectory and focuses pending question', async () => {
    const focus = vi.fn()
    const scrollIntoView = vi.fn()
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '[data-composer-stack-item="user-input"]'
          ? { scrollIntoView, focus, querySelector: () => null }
          : null,
      documentElement: { clientWidth: 1280, style: { setProperty: vi.fn() } }
    })
    useChatStore.setState({
      blocks: [
        {
          kind: 'user_input',
          id: 'ui-1',
          requestId: 'req-1',
          status: 'pending',
          live: true,
          questions: [{ id: 'q1', header: 'Choice', question: 'Next?', options: [] }]
        }
      ]
    })
    useTrajectoryUiStore.getState().update('thread-1', { view: 'trajectory' })

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = createRenderer(createElement(WindowsFusedTopBar, baseProps()))
    })

    const pill = renderer.root.findByProps({ 'data-win-status-pill': 'waiting' })
    expect(JSON.stringify(renderer.toJSON())).toContain('等待输入')

    act(() => pill.props.onClick())
    expect(useTrajectoryUiStore.getState().byThread['thread-1']?.view).toBe('chat')
    expect(scrollIntoView).toHaveBeenCalledOnce()
    expect(focus).toHaveBeenCalledOnce()
    act(() => renderer.unmount())
  })

  it('measures real Windows titleBarOverlay inset and falls back to 138px', () => {
    expect(measureWindowsCaptionInset(1280, null)).toBe(DEFAULT_WINDOWS_CAPTION_WIDTH)
    expect(measureWindowsCaptionInset(1280, {
      visible: true,
      getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1126, height: 52 })
    } as never)).toBe(154)
    expect(measureWindowsCaptionInset(1280, {
      visible: false,
      getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 1100, height: 52 })
    } as never)).toBe(DEFAULT_WINDOWS_CAPTION_WIDTH)
  })

  it('ships 52px fused height, 88px minimum drag spacer, and caption width variable in base-shell CSS', async () => {
    const css = await readStylesheetBundle(new URL('../../styles/base-shell.css', import.meta.url))
    expect(css).toContain('height: 52px;')
    expect(css).toContain('min-width: 88px;')
    expect(css).toContain('--ds-win-caption-width: 138px;')
  })
})
