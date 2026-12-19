import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usesWindowsFusedTitleBar } from '../shared/desktop-title-bar'

const nativeTheme = vi.hoisted(() => ({ shouldUseDarkColors: false }))
vi.mock('electron', () => ({ nativeTheme }))

import {
  applyWindowsTitleBarOverlay,
  isWindowsOverlayDarkTheme,
  resetWindowsTitleBarOverlayThemeForTests,
  resolveWindowsTitleBarOverlay,
  WINDOWS_FUSED_TITLE_BAR_HEIGHT,
  WINDOWS_MINI_TITLE_BAR_HEIGHT
} from './windows-title-bar-overlay'

describe('windows-title-bar-overlay', () => {
  beforeEach(() => {
    nativeTheme.shouldUseDarkColors = false
    resetWindowsTitleBarOverlayThemeForTests()
  })

  it('enables fused titlebar only on Windows desktop custom mode', () => {
    expect(usesWindowsFusedTitleBar('win32', 'custom')).toBe(true)
    expect(usesWindowsFusedTitleBar('win32', 'system')).toBe(true)
    expect(usesWindowsFusedTitleBar('darwin', 'custom')).toBe(false)
    expect(usesWindowsFusedTitleBar('linux', 'custom')).toBe(false)
    expect(usesWindowsFusedTitleBar('linux', 'system')).toBe(false)
  })

  it('resolves transparent 52px normal and 36px mini overlays for light and dark themes', () => {
    expect(resolveWindowsTitleBarOverlay({ isDark: false, mini: false })).toEqual({
      color: '#00000000',
      symbolColor: '#162b45',
      height: WINDOWS_FUSED_TITLE_BAR_HEIGHT
    })
    expect(resolveWindowsTitleBarOverlay({ isDark: true, mini: false })).toEqual({
      color: '#00000000',
      symbolColor: '#e4eeff',
      height: 52
    })
    expect(resolveWindowsTitleBarOverlay({ isDark: true, mini: true })).toEqual({
      color: '#00000000',
      symbolColor: '#e4eeff',
      height: WINDOWS_MINI_TITLE_BAR_HEIGHT
    })
  })

  it('applies titleBarOverlay only on win32 live windows and tracks theme preference', () => {
    const setTitleBarOverlay = vi.fn()
    const win = { isDestroyed: () => false, setTitleBarOverlay }

    applyWindowsTitleBarOverlay(win, { theme: 'dark', platform: 'darwin' })
    expect(setTitleBarOverlay).not.toHaveBeenCalled()

    applyWindowsTitleBarOverlay(win, { theme: 'dark', platform: 'win32' })
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#e4eeff',
      height: 52
    })

    // Switching to mini mode preserves remembered dark theme while shrinking height to 36px.
    applyWindowsTitleBarOverlay(win, { mini: true, platform: 'win32' })
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#e4eeff',
      height: 36
    })

    // System theme tracks nativeTheme.shouldUseDarkColors dynamically.
    nativeTheme.shouldUseDarkColors = false
    applyWindowsTitleBarOverlay(win, { theme: 'system', mini: false, platform: 'win32' })
    expect(isWindowsOverlayDarkTheme()).toBe(false)
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#162b45',
      height: 52
    })

    nativeTheme.shouldUseDarkColors = true
    applyWindowsTitleBarOverlay(win, { mini: false, platform: 'win32' })
    expect(setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#00000000',
      symbolColor: '#e4eeff',
      height: 52
    })
  })

  it('ignores destroyed or null windows safely', () => {
    const setTitleBarOverlay = vi.fn()
    applyWindowsTitleBarOverlay({ isDestroyed: () => true, setTitleBarOverlay }, { platform: 'win32' })
    applyWindowsTitleBarOverlay(null, { platform: 'win32' })
    expect(setTitleBarOverlay).not.toHaveBeenCalled()
  })
})
