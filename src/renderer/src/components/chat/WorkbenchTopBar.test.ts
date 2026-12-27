import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create as createRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { WorkbenchSideRail, WorkbenchTopActions } from './WorkbenchTopBar'
import { ExtensionContributionsSchema } from '@kun/extension-api'
import {
  ContributionRegistry,
  ExtensionWorkbenchSnapshotSchema
} from '../../extensions/contribution-registry'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'

describe('WorkbenchTopActions', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders editor, terminal, right workspace, and More for the top bar', () => {
    const html = renderToStaticMarkup(
      createElement(WorkbenchTopActions, {
        terminalOpen: false,
        onToggleTerminal: vi.fn(),
        rightWorkspaceExpanded: false,
        onToggleRightWorkspace: vi.fn()
      })
    )

    expect(html).not.toContain('Restart desktop Runtime')
    expect(html).toContain('aria-label="More actions"')
    expect(html).not.toContain('rounded-full bg-amber-500')
    expect(html).toContain(`data-tooltip="Choose default editor"`)
    expect(html).toContain(`aria-label="Choose default editor"`)
    expect(html).toContain(`data-tooltip="Terminal"`)
    expect(html).toContain(`aria-label="Terminal"`)
    expect(html).toContain(`data-tooltip="Toggle right workspace"`)
    expect(html).toContain(`aria-label="Toggle right workspace"`)
    expect(html).not.toContain(`title="Choose default editor"`)
    expect(html).not.toContain(`title="Toggle right workspace"`)
    expect(html.indexOf('data-tooltip="Choose default editor"')).toBeLessThan(
      html.indexOf('data-tooltip="Terminal"')
    )
    expect(html.indexOf('data-tooltip="Terminal"')).toBeLessThan(
      html.indexOf('data-tooltip="Toggle right workspace"')
    )
    expect(html.indexOf('data-tooltip="Toggle right workspace"')).toBeLessThan(
      html.indexOf('aria-label="More actions"')
    )
  })

  it('wraps the detailed restart tooltip on hover and keyboard focus', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const shellCss = await readFile(
      new URL('../../styles/base-shell/session-sidebar-shell.css', import.meta.url),
      'utf8'
    )
    const wrappedRule = shellCss.match(
      /\.ds-topbar-action-button\[data-tooltip-wrap='true'\]::after\s*\{([^}]*)\}/u
    )?.[1] ?? ''

    expect(wrappedRule).toContain('width: min(360px, calc(100vw - 2rem))')
    expect(wrappedRule).toContain('white-space: normal')
    expect(shellCss).toMatch(
      /\.ds-topbar-action-button:focus-visible::after\s*\{[^}]*opacity:\s*1;/su
    )
  })

  it('shows waiting for input, but not a plain running turn, left of the top actions', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const stageSource = await readFile(new URL('../workbench/WorkbenchChatStage.tsx', import.meta.url), 'utf8')
    const actionsStart = stageSource.indexOf('<div className="chat-topbar-actions')
    const actionsSource = stageSource.slice(actionsStart, stageSource.indexOf('</div>', actionsStart))

    expect(actionsSource).not.toContain("{t('running')}")
    expect(actionsSource.indexOf("{t('awaitingYourInput')}")).toBeGreaterThan(-1)
    expect(actionsSource.indexOf("{t('awaitingYourInput')}")).toBeLessThan(actionsSource.indexOf('<WorkbenchTopActions'))
  })
})

describe('WorkbenchSideRail', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('offers collaboration by default without live worker counts', async () => {
    await i18n.changeLanguage('en')
    let renderer!: ReturnType<typeof createRenderer>
    const onToggleRightPanelMode = vi.fn()
    await act(async () => {
      renderer = createRenderer(createElement(WorkbenchSideRail, {
        rightPanelMode: null, onToggleRightPanelMode
      }))
    })
    const button = renderer.root.findByProps({ 'aria-label': i18n.t('common:rightPanelWorkers') })
    await act(async () => button.props.onClick())
    expect(onToggleRightPanelMode).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.workers)
    act(() => renderer.unmount())
  })
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('keeps branch activity and the unfinished collaboration count visible outside More', () => {
    const html = renderToStaticMarkup(createElement(WorkbenchSideRail, {
      rightPanelMode: null, onToggleRightPanelMode: vi.fn(), onOpenSideChat: vi.fn(),
      sideChatRunningCount: 1, workersRunning: true, workersUnfinished: 2
    }))
    expect(html.match(/animate-pulse/g)).toHaveLength(2)
    expect(html).toContain('data-rail-count="2"')
    expect(html.indexOf('data-rail-count="2"')).toBeLessThan(html.indexOf('data-rail-entry="more"'))
  })

  it('renders visible tooltip labels for right rail icon buttons', () => {
    const registry = new ContributionRegistry()
    registry.replaceExtensions(ExtensionWorkbenchSnapshotSchema.parse({
      schemaVersion: 1,
      revision: 1,
      extensions: [{
        id: 'acme.issues',
        version: '1.0.0',
        workspaceTrusted: true,
        grantedPermissions: ['ui.views', 'webview'],
        contributes: ExtensionContributionsSchema.parse({
          'views.rightSidebar': [{
            id: 'issues',
            title: 'Issues',
            entry: 'dist/index.html',
            icon: 'assets/issues.svg',
            order: 20
          }, {
            id: 'summary',
            title: 'Summary',
            entry: 'dist/summary.html',
            order: 10
          }],
          'views.fullPage': [{
            id: 'dashboard',
            title: 'Dashboard',
            entry: 'dist/dashboard.html'
          }]
        })
      }]
    }))
    const html = renderToStaticMarkup(
      createElement(WorkbenchSideRail, {
        rightPanelMode: 'extension:acme.issues/issues',
        onToggleRightPanelMode: vi.fn(),
        planPanelEnabled: true,
        canvasEnabled: true,
        graphEnabled: false,
        sideChatRunningCount: 0,
        sideChatOpen: false,
        sideChatEnabled: true,
        fileTreeOpen: false,
        fileTreeEnabled: true,
        onToggleFileTree: vi.fn(),
        onOpenSideChat: vi.fn(),
        extensionItems: registry.list('views.rightSidebar').filter((item) => item.owner.kind === 'extension')
      })
    )

    for (const label of [
      'Open branch conversation',
      'Plan',
      'Changes',
      'Preview',
      'Collaboration',
      'More panels',
      'Files'
    ]) {
      expect(html).toContain(`data-tooltip="${label}"`)
      expect(html).toContain(`aria-label="${label}"`)
      expect(html).not.toContain(`title="${label}"`)
    }

    expect(html).not.toContain('data-tooltip="Todo"')
    for (const label of ['Whiteboard', 'Subagents', 'Tasks', 'Graph']) {
      expect(html).not.toContain(`data-tooltip="${label}"`)
    }

    expect(html).toContain('data-tooltip="Usage &amp; quota"')
    expect(html).toContain('aria-label="Usage &amp; quota"')
    expect(html).toContain('data-tooltip="Issues"')
    expect(html).toContain('data-tooltip="MCP &amp; Skills"')
    expect(html).toContain('aria-label="MCP &amp; Skills"')
    expect(html).toContain('data-contribution-id="extension:acme.issues/issues"')
    expect(html).toContain(
      'src="kun-extension://acme.issues/assets/issues.svg?kunHostResource=icon"'
    )
    expect(html).toContain('data-tooltip="Summary"')
    expect(html).toContain('data-contribution-id="extension:acme.issues/summary"')
    expect(html.indexOf('data-contribution-id="extension:acme.issues/summary"')).toBeLessThan(
      html.indexOf('data-contribution-id="extension:acme.issues/issues"')
    )
    expect(html.indexOf('data-tooltip="MCP &amp; Skills"')).toBeLessThan(
      html.indexOf('data-tooltip="Usage &amp; quota"')
    )
    expect(html.indexOf('data-tooltip="Usage &amp; quota"')).toBeLessThan(
      html.indexOf('data-contribution-id="extension:acme.issues/summary"')
    )
    // Workspace tools lead, collaboration follows, tools and status sit at the bottom.
    const order = ['Files', 'Changes', 'Plan', 'Preview', 'Open branch conversation', 'Collaboration', 'More panels', 'MCP &amp; Skills']
      .map((label) => html.indexOf(`data-tooltip="${label}"`))
    expect(order).toEqual([...order].sort((left, right) => left - right))
    expect(html.match(/ds-side-rail-divider/g)).toHaveLength(3)
    expect(html).toContain('ds-extension-side-rail-group')
    expect(html).not.toContain('data-tooltip="Extension Views"')
    expect(html).not.toContain('aria-label="Open extension Views"')
    expect(html).not.toContain('data-contribution-id="extension:acme.issues/dashboard"')

    expect(html).not.toContain(`data-tooltip="Choose default editor"`)
    expect(html).not.toContain(`data-tooltip="Terminal"`)

    expect(html.match(/ds-side-rail-button/g)?.length).toBeGreaterThanOrEqual(8)
  })

  it('lists available tools directly in the mobile sheet without nesting another More menu', () => {
    const render = (graphEnabled: boolean) => renderToStaticMarkup(createElement(WorkbenchSideRail, {
      rightPanelMode: null, onToggleRightPanelMode: vi.fn(), presentation: 'sheet', sheetOpen: true,
      graphEnabled, canvasEnabled: true
    }))
    expect(render(false)).not.toContain('>Graph<')
    const html = render(true)
    for (const label of ['Subagents', 'Tasks', 'Graph', 'Whiteboard']) {
      expect(html).toContain(`>${label}<`)
    }
    expect(html).not.toContain('More panels')
  })

  it('opens the plugins panel from a desktop-only rail button', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const kunGui = { orcaPlugins: vi.fn(), isRemoteWeb: false }
    vi.stubGlobal('window', { kunGui })
    const onToggleRightPanelMode = vi.fn()
    const render = () => createElement(WorkbenchSideRail, { rightPanelMode: null, onToggleRightPanelMode })
    let renderer!: ReturnType<typeof createRenderer>
    act(() => { renderer = createRenderer(render()) })
    const button = renderer.root.findByProps({ 'data-rail-entry': BUILTIN_RIGHT_PANEL_IDS.orca })
    expect(button.props['aria-label']).toBe('Plugins')
    act(() => button.props.onClick())
    expect(onToggleRightPanelMode).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.orca)
    expect(kunGui.orcaPlugins).not.toHaveBeenCalled()
    act(() => renderer.unmount())
    kunGui.isRemoteWeb = true
    expect(renderToStaticMarkup(render())).not.toContain(BUILTIN_RIGHT_PANEL_IDS.orca)
  })

  it('does not expose the migrated Agent Perspective right-rail entry', () => {
    const html = renderToStaticMarkup(createElement(WorkbenchSideRail, {
      rightPanelMode: null,
      onToggleRightPanelMode: vi.fn()
    }))
    expect(html).not.toContain('Agent Perspective')
  })

  it('keeps the branch rail launcher free of a numeric count badge', () => {
    let renderer!: ReturnType<typeof createRenderer>
    act(() => {
      renderer = createRenderer(createElement(WorkbenchSideRail, {
        rightPanelMode: null,
        onToggleRightPanelMode: vi.fn(),
        onOpenSideChat: vi.fn(),
        sideChatRunningCount: 0
      }))
    })

    const button = renderer.root.findByProps({ 'aria-label': 'Open branch conversation' })
    expect(button.findAllByType('span')).toHaveLength(0)
    act(() => renderer.unmount())
  })

  it('routes an untrusted rail launcher to permission review without opening a panel', () => {
    const registry = new ContributionRegistry()
    registry.replaceExtensions(ExtensionWorkbenchSnapshotSchema.parse({
      schemaVersion: 1,
      revision: 1,
      extensions: [{
        id: 'acme.review',
        version: '1.0.0',
        workspaceTrusted: false,
        grantedPermissions: [],
        contributes: ExtensionContributionsSchema.parse({}),
        rightRailDiscovery: {
          views: [{ id: 'review', title: 'Review me', order: 20 }],
          containers: []
        }
      }]
    }))
    const entry = registry.listRightRailViewEntries()[0]!
    const onSelectExtension = vi.fn()
    const onToggleRightPanelMode = vi.fn()
    let renderer!: ReturnType<typeof createRenderer>
    act(() => {
      renderer = createRenderer(createElement(WorkbenchSideRail, {
        rightPanelMode: null,
        onToggleRightPanelMode,
        extensionItems: [entry],
        onSelectExtension
      }))
    })
    const button = renderer.root.find((node) =>
      node.type === 'button' &&
      node.props['data-contribution-id'] === 'extension:acme.review/review')
    expect(button.props['data-extension-trusted']).toBe('false')
    expect(button.props['aria-label']).toBe('Review permissions to open Review me')
    act(() => button.props.onClick())
    expect(onSelectExtension).toHaveBeenCalledWith(entry)
    expect(onToggleRightPanelMode).not.toHaveBeenCalled()
    act(() => renderer.unmount())
  })

  it('omits the wardrobe from the desktop rail without removing other tabs', () => {
    const html = renderToStaticMarkup(createElement(WorkbenchSideRail, {
      rightPanelMode: null,
      onToggleRightPanelMode: vi.fn()
    }))
    expect(html).toContain(`data-rail-entry="${BUILTIN_RIGHT_PANEL_IDS.changes}"`)
    expect(html).not.toContain(`data-rail-entry="${BUILTIN_RIGHT_PANEL_IDS.wardrobe}"`)
  })

  it('opens the remote wardrobe rail entry without an unread badge', async () => {
    vi.stubGlobal('window', { kunGui: { isRemoteWeb: true } })
    const onToggleRightPanelMode = vi.fn()
    let renderer!: ReturnType<typeof createRenderer>
    act(() => {
      renderer = createRenderer(createElement(WorkbenchSideRail, {
        rightPanelMode: null,
        onToggleRightPanelMode
      }))
    })
    const wardrobe = renderer.root.find((node) =>
      node.type === 'button' && node.props['aria-label'] === 'Wardrobe')
    expect(wardrobe.findAll((node) => node.props['data-rail-badge'] !== undefined)).toHaveLength(0)
    expect(wardrobe.props['data-rail-badge']).toBeUndefined()
    act(() => wardrobe.props.onClick())
    expect(onToggleRightPanelMode).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.wardrobe)
    act(() => renderer.unmount())
    vi.unstubAllGlobals()
  })
})
