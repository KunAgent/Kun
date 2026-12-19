import { createElement } from 'react'
import { act, create as createRenderer, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { buildWindowsTitleBarMenuSections, type WindowsTitleBarActions } from '../WindowsTitleBar'
import { WindowsAppMenu } from './WindowsAppMenu'

function createActions(): WindowsTitleBarActions {
  return {
    createThread: vi.fn(),
    chooseWorkspace: vi.fn(),
    openSettings: vi.fn(),
    runDesktopCommand: vi.fn(),
    openLogDir: vi.fn(),
    showAbout: vi.fn()
  }
}

describe('WindowsAppMenu', () => {
  const listeners = new Map<string, Set<(event: any) => void>>()

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    listeners.clear()
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: (event: any) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: (event: any) => void) => {
        listeners.get(type)?.delete(fn)
      }
    })
    vi.stubGlobal('document', {
      querySelector: () => null
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const emitWindow = (type: string, event: Record<string, unknown>) => {
    for (const fn of listeners.get(type) ?? []) fn(event)
  }

  it('opens all 5 menu groups on click and runs Window -> Mini pane', () => {
    const actions = createActions()
    const menus = buildWindowsTitleBarMenuSections((key) => i18n.t(`common:${key}`), actions)
    let renderer!: ReactTestRenderer

    act(() => {
      renderer = createRenderer(createElement(WindowsAppMenu, { menus }))
    })

    const trigger = renderer.root.findByProps({ 'data-win-app-menu-trigger': true })
    expect(trigger.props['aria-expanded']).toBe(false)

    act(() => trigger.props.onClick())
    expect(trigger.props['aria-expanded']).toBe(true)

    for (const sectionId of ['file', 'edit', 'view', 'window', 'help']) {
      expect(renderer.root.findByProps({ 'data-menu-section': sectionId })).toBeTruthy()
    }

    // Hover Window section to open its submenu, then invoke toggle-mini.
    const windowSection = renderer.root.findByProps({ 'data-menu-section': 'window' })
    act(() => windowSection.props.onMouseEnter())

    const miniItem = renderer.root.findByProps({ 'data-menu-item': 'toggle-mini' })
    act(() => miniItem.props.onClick())

    expect(actions.runDesktopCommand).toHaveBeenCalledWith('toggleMini')
    expect(renderer.root.findAllByProps({ 'data-win-app-menu-popover': true })).toHaveLength(0)
    act(() => renderer.unmount())
  })

  it('toggles on standalone Alt tap, ignores Alt+F4 combo, and steps back on Escape', () => {
    const actions = createActions()
    const menus = buildWindowsTitleBarMenuSections((key) => i18n.t(`common:${key}`), actions)
    let renderer!: ReactTestRenderer

    act(() => {
      renderer = createRenderer(createElement(WindowsAppMenu, { menus }))
    })

    // Alt+F4 combo should NOT open the app menu.
    act(() => {
      emitWindow('keydown', { key: 'Alt', ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false })
      emitWindow('keydown', { key: 'F4', altKey: true, isComposing: false })
      emitWindow('keyup', { key: 'Alt', defaultPrevented: false, preventDefault: vi.fn() })
    })
    expect(renderer.root.findAllByProps({ 'data-win-app-menu-popover': true })).toHaveLength(0)

    // Standalone Alt tap opens the app menu with File submenu open.
    const preventDefault = vi.fn()
    act(() => {
      emitWindow('keydown', { key: 'Alt', ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false })
      emitWindow('keyup', { key: 'Alt', defaultPrevented: false, preventDefault })
    })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(renderer.root.findByProps({ 'data-menu-submenu': 'file' })).toBeTruthy()

    // First Escape closes only the submenu; top-level menu remains open.
    const newChatItem = renderer.root.findByProps({ 'data-menu-item': 'new-chat' })
    act(() => {
      newChatItem.props.onKeyDown({
        key: 'Escape',
        preventDefault: vi.fn(),
        stopPropagation: vi.fn()
      })
    })
    expect(renderer.root.findAllByProps({ 'data-menu-submenu': 'file' })).toHaveLength(0)
    expect(renderer.root.findByProps({ 'data-win-app-menu-popover': true })).toBeTruthy()

    // Second Escape closes the top-level menu.
    const fileSection = renderer.root.findByProps({ 'data-menu-section': 'file' })
    act(() => {
      fileSection.props.onKeyDown({
        key: 'Escape',
        preventDefault: vi.fn(),
        stopPropagation: vi.fn()
      })
    })
    expect(renderer.root.findAllByProps({ 'data-win-app-menu-popover': true })).toHaveLength(0)
    act(() => renderer.unmount())
  })
})
