import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { BUILTIN_RIGHT_PANEL_IDS, workerSessionTabId } from '../../extensions/contribution-ids'
import { rememberWorkerSeats, useWorkerViewStore } from '../workers/worker-view-store'
import { CodeRightPanelTabs } from './CodeRightPanelTabs'
import { emptyCodeRightTabsState, openCodeRightTab } from './code-right-tabs-state'

function textContent(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === 'string' ? child : textContent(child)).join('')
}

describe('CodeRightPanelTabs', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('keeps the worker avatar stable across seat changes and the status dot separate', () => {
    const id = workerSessionTabId('worker-preview')
    const state = openCodeRightTab(emptyCodeRightTabsState(), id)
    let renderer: ReactTestRenderer | undefined
    try {
      act(() => {
        renderer = create(createElement(CodeRightPanelTabs, {
          state, domIdPrefix: 'worker-tabs', titles: { [id]: 'Code review' },
          sideConversationCount: 0, sideConversationRunningCount: 0, extensionItems: [],
          onActivate: vi.fn(), onClose: vi.fn(), onCollapse: vi.fn()
        }))
      })
      const tab = renderer!.root.findByProps({ role: 'tab', 'aria-label': 'Code review' })
      const face = tab.findByProps({ 'data-wf-pack': 'blocks' }).props['data-wf-id']
      expect(face).toMatch(/^blocks\//)
      act(() => rememberWorkerSeats(new Map([['worker-preview', 2]])))
      const avatar = tab.findByProps({ 'data-size': 24 })
      expect(avatar.findByType('svg').props).toMatchObject({ 'data-wf-id': face, width: 24 })
      expect(tab.findByProps({ 'data-worker-tab-dot': 'muted' })).toBeTruthy()
      expect(avatar.findAllByProps({ 'data-worker-tab-dot': 'muted' })).toHaveLength(0)
    } finally {
      act(() => { renderer?.unmount() })
      useWorkerViewStore.setState({ seats: {} })
    }
  })

  it('reveals the active file tab when the shared sidebar becomes narrow', () => {
    const scroll = vi.fn(), disconnect = vi.fn(), observe = vi.fn()
    let resize!: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe = observe
      disconnect = disconnect
    })
    let state = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.browser)
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.file)
    let renderer: ReactTestRenderer
    try {
      act(() => { renderer = create(createElement(CodeRightPanelTabs, {
        state, domIdPrefix: 'narrow-tabs', titles: { [BUILTIN_RIGHT_PANEL_IDS.file]: 'long-saved-artifact-name.txt' },
        sideConversationCount: 0, sideConversationRunningCount: 0, extensionItems: [],
        onActivate: vi.fn(), onClose: vi.fn(), onCollapse: vi.fn()
      }), { createNodeMock: (node) => (node.props as { role?: string }).role === 'tab'
        ? { parentElement: { scrollIntoView: scroll } } : {} }) })
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
      expect(observe).toHaveBeenCalledOnce()
      scroll.mockClear()
      act(() => { resize() })
      expect(scroll).toHaveBeenCalledOnce()
      const tab = renderer!.root.findByProps({ role: 'tab', 'aria-label': 'long-saved-artifact-name.txt' })
      expect(tab.parent!.props.className).toContain('ds-right-tab')
      act(() => { renderer!.unmount() })
      expect(disconnect).toHaveBeenCalledOnce()
      scroll.mockClear()
      act(() => { resize() })
      expect(scroll).not.toHaveBeenCalled()
    } finally { if (renderer!) act(() => renderer.unmount()); vi.unstubAllGlobals() }
  })

  it('renders dynamic titles and activates tabs with Arrow/Home/End navigation', () => {
    let state = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.browser)
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.file)
    const onActivate = vi.fn()
    let renderer: ReactTestRenderer

    act(() => {
      renderer = create(createElement(CodeRightPanelTabs, {
        state,
        domIdPrefix: 'test-tabs',
        titles: {
          [BUILTIN_RIGHT_PANEL_IDS.browser]: 'Kun docs',
          [BUILTIN_RIGHT_PANEL_IDS.file]: 'README.md'
        },
        sideConversationCount: 2,
        sideConversationRunningCount: 1,
        extensionItems: [],
        onActivate,
        onClose: vi.fn(),
        onCollapse: vi.fn()
      }))
    })

    const tabs = renderer!.root.findAll((node) => node.props.role === 'tab')
    expect(tabs.map(textContent)).toEqual(['Kun docs', 'README.md'])

    act(() => tabs[0].props.onKeyDown({ key: 'End', preventDefault: vi.fn() }))
    expect(onActivate).toHaveBeenLastCalledWith(BUILTIN_RIGHT_PANEL_IDS.file)
    act(() => tabs[1].props.onKeyDown({ key: 'Home', preventDefault: vi.fn() }))
    expect(onActivate).toHaveBeenLastCalledWith(BUILTIN_RIGHT_PANEL_IDS.browser)
    act(() => tabs[0].props.onKeyDown({ key: 'ArrowRight', preventDefault: vi.fn() }))
    expect(onActivate).toHaveBeenLastCalledWith(BUILTIN_RIGHT_PANEL_IDS.file)
  })

  it('starts a new selection at the painted pill before scrolling the destination into view', () => {
    const rect = (left: number, width: number) => ({ left, width })
    let scroll = 0
    let reduced = false
    const chip = (left: number, width: number) => ({
      isConnected: true,
      scrollIntoView: () => { scroll = Math.max(0, left - 60) },
      getBoundingClientRect: () => rect(left - scroll, width),
      setAttribute: vi.fn(), removeAttribute: vi.fn()
    })
    const source = chip(10, 60)
    const destination = chip(200, 180)
    const cancel = vi.fn()
    const pill = { getBoundingClientRect: () => rect(30 - scroll, 80), animate: vi.fn(() => ({ cancel })) }
    vi.stubGlobal('CSS', { supports: () => true })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
    const state = openCodeRightTab(openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.file), BUILTIN_RIGHT_PANEL_IDS.browser)
    const props = {
      state, domIdPrefix: 'test-movement', titles: { [BUILTIN_RIGHT_PANEL_IDS.browser]: 'Browser', [BUILTIN_RIGHT_PANEL_IDS.file]: 'very-long-filename.md' },
      sideConversationCount: 0, sideConversationRunningCount: 0, extensionItems: [],
      onActivate: vi.fn(), onClose: vi.fn(), onCollapse: vi.fn()
    }
    let renderer: ReactTestRenderer | undefined
    try {
      act(() => {
        renderer = create(createElement(CodeRightPanelTabs, props), { createNodeMock: (element) => {
          const attributes = element.props as Record<string, unknown>
          if (attributes.className === 'ds-right-tab-highlight') return pill
          if (attributes.role === 'tab') return { parentElement: attributes['aria-label'] === 'Browser' ? source : destination }
          return {}
        } })
      })
      expect(pill.animate).not.toHaveBeenCalled()
      act(() => renderer!.update(createElement(CodeRightPanelTabs, { ...props, state: { ...state, activeId: BUILTIN_RIGHT_PANEL_IDS.file } })))
      expect(scroll).toBe(140)
      expect(pill.animate).toHaveBeenCalledWith([
        { transform: `translateX(-30px) scaleX(${80 / 180})` }, { transform: 'none' }
      ], expect.any(Object))
      reduced = true
      act(() => renderer!.update(createElement(CodeRightPanelTabs, props)))
      expect(cancel).toHaveBeenCalled()
      expect(pill.animate).toHaveBeenCalledTimes(1)
    } finally {
      if (renderer) act(() => renderer!.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('draws one tab per open file and routes select, close and the context menu to the preview', () => {
    let state = openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.changes)
    state = openCodeRightTab(state, BUILTIN_RIGHT_PANEL_IDS.file)
    const readme = { path: '/repo/README.md', workspaceRoot: '/repo' }
    const deck = { path: '/repo/slides/deck.pptx', workspaceRoot: '/repo' }
    const actions = { select: vi.fn(), requestClose: vi.fn(), openMenu: vi.fn(), openInEditor: vi.fn() }
    const onActivate = vi.fn()
    const onClose = vi.fn()
    let renderer: ReactTestRenderer
    act(() => {
      renderer = create(createElement(CodeRightPanelTabs, {
        state,
        domIdPrefix: 'file-tabs',
        titles: { [BUILTIN_RIGHT_PANEL_IDS.file]: 'deck.pptx' },
        sideConversationCount: 0,
        sideConversationRunningCount: 0,
        extensionItems: [],
        onActivate,
        onClose,
        onCollapse: vi.fn(),
        fileTabs: {
          activeKey: 'deck',
          tabs: [
            { key: 'readme', target: readme, label: 'README.md', title: 'README.md', dirty: true, pinned: false },
            { key: 'deck', target: deck, label: 'deck.pptx', title: 'slides/deck.pptx', dirty: false, pinned: true }
          ]
        },
        fileTabActions: { current: actions }
      }))
    })

    const tabs = renderer!.root.findAll((node) => node.props.role === 'tab')
    expect(tabs.map((tab) => tab.props['aria-label'])).toEqual(['Changes', 'README.md', 'deck.pptx'])
    expect(tabs.map((tab) => tab.props['aria-selected'])).toEqual([false, false, true])
    expect(tabs[2]!.props.id).toBe('file-tabs-tab-builtin-right-panel-file')
    expect(tabs[1]!.props.id).not.toBe(tabs[2]!.props.id)
    expect(tabs[1]!.parent!.props['data-kind']).toBe('file')
    expect(tabs[1]!.findAllByProps({ className: 'ds-right-tab__dirty' })).toHaveLength(1)

    act(() => tabs[1]!.props.onClick())
    expect(onActivate).toHaveBeenLastCalledWith(BUILTIN_RIGHT_PANEL_IDS.file)
    expect(actions.select).toHaveBeenLastCalledWith(readme)
    act(() => tabs[2]!.props.onKeyDown({ key: 'ArrowRight', preventDefault: vi.fn() }))
    expect(onActivate).toHaveBeenLastCalledWith(BUILTIN_RIGHT_PANEL_IDS.changes)
    act(() => tabs[2]!.props.onContextMenu({ preventDefault: vi.fn() }))
    expect(actions.openMenu).toHaveBeenCalledWith(expect.anything(), deck)

    const closeReadme = renderer!.root.findByProps({ 'aria-label': 'Close README.md' })
    act(() => closeReadme.props.onClick({ stopPropagation: vi.fn() }))
    expect(actions.requestClose).toHaveBeenCalledWith(readme, true)
    expect(onClose).not.toHaveBeenCalled()
    act(() => renderer!.root.findByProps({ 'aria-label': 'Close Changes' }).props.onClick({ stopPropagation: vi.fn() }))
    expect(onClose).toHaveBeenCalledWith(BUILTIN_RIGHT_PANEL_IDS.changes)
  })

  it('omits the redundant add-tool menu and keeps the collapse control', () => {
    const onCollapse = vi.fn()
    let renderer: ReactTestRenderer
    act(() => {
      renderer = create(createElement(CodeRightPanelTabs, {
        state: openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.canvas),
        domIdPrefix: 'test-no-menu',
        sideConversationCount: 0,
        sideConversationRunningCount: 0,
        extensionItems: [],
        onActivate: vi.fn(),
        onClose: vi.fn(),
        onCollapse
      }))
    })

    expect(renderer!.root.findAllByProps({ 'aria-label': 'Open right workspace tool' })).toHaveLength(0)
    expect(renderer!.root.findAll((node) => node.props.role === 'menu')).toHaveLength(0)
    const collapse = renderer!.root.findByProps({ 'aria-label': 'Collapse right sidebar' })
    act(() => collapse.props.onClick())
    expect(onCollapse).toHaveBeenCalledTimes(1)
  })

  it('keeps empty tab chrome as an Electron no-drag region without an add button', () => {
    let renderer: ReactTestRenderer
    act(() => {
      renderer = create(createElement(CodeRightPanelTabs, {
        state: { ...emptyCodeRightTabsState(), expanded: true },
        domIdPrefix: 'empty-tabs',
        sideConversationCount: 0,
        sideConversationRunningCount: 0,
        extensionItems: [],
        onActivate: vi.fn(),
        onClose: vi.fn(),
        onCollapse: vi.fn()
      }))
    })

    const chrome = renderer!.root.find((node) =>
      typeof node.props.className === 'string' && node.props.className.includes('ds-code-right-tabs'))
    expect(chrome.props.className).toContain('ds-no-drag')
    expect(renderer!.root.findAll((node) => node.props.role === 'tab')).toHaveLength(0)
    expect(renderer!.root.findAllByProps({ 'aria-label': 'Open right workspace tool' })).toHaveLength(0)
  })

  it('treats a stale Agent Perspective tab as unavailable', () => {
    let renderer: ReactTestRenderer
    act(() => {
      renderer = create(createElement(CodeRightPanelTabs, {
        state: openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.agentPerspective),
        domIdPrefix: 'agent-perspective-tabs',
        sideConversationCount: 0,
        sideConversationRunningCount: 0,
        extensionItems: [],
        onActivate: vi.fn(),
        onClose: vi.fn(),
        onCollapse: vi.fn()
      }))
    })
    const tab = renderer!.root.findByProps({ role: 'tab' })
    expect(tab.props['aria-label']).toBe('Unavailable')
    expect(textContent(tab)).toBe('Unavailable')
  })

  it('places a new-branch action beside the active branch workspace tab', () => {
    const onNewSideConversation = vi.fn()
    let renderer: ReactTestRenderer
    act(() => {
      renderer = create(createElement(CodeRightPanelTabs, {
        state: openCodeRightTab(emptyCodeRightTabsState(), BUILTIN_RIGHT_PANEL_IDS.sideConversations),
        domIdPrefix: 'side-tabs',
        titles: {
          [BUILTIN_RIGHT_PANEL_IDS.sideConversations]: 'Branch conversation 1'
        },
        sideConversationCount: 2,
        sideConversationRunningCount: 0,
        extensionItems: [],
        onActivate: vi.fn(),
        onClose: vi.fn(),
        onCollapse: vi.fn(),
        onNewSideConversation
      }))
    })

    const tab = renderer!.root.findByProps({ role: 'tab' })
    expect(textContent(tab)).toBe('Branch conversation 1')
    const add = renderer!.root.findByProps({ 'aria-label': 'New branch conversation' })
    act(() => add.props.onClick())
    expect(onNewSideConversation).toHaveBeenCalledTimes(1)
  })
})
