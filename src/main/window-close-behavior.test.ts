import { describe, expect, it } from 'vitest'
import { resolveMainWindowCloseDecision } from './window-close-behavior'

describe('window close behavior', () => {
  it('quits on main window close when closeAction is quit', () => {
    expect(resolveMainWindowCloseDecision({
      closeAction: 'quit', isQuitting: false, isUpdateInstallQuitting: false
    })).toBe('quit-app')
  })

  it('hides to tray when closeAction is tray and tray is available', () => {
    expect(resolveMainWindowCloseDecision({
      closeAction: 'tray', isQuitting: false, isUpdateInstallQuitting: false, trayAvailable: true
    })).toBe('hide-to-tray')
  })

  it('prompts when closeAction is ask or undefined', () => {
    expect(resolveMainWindowCloseDecision({
      closeAction: 'ask', isQuitting: false, isUpdateInstallQuitting: false, trayAvailable: true
    })).toBe('prompt')
    expect(resolveMainWindowCloseDecision({
      closeAction: undefined, isQuitting: false, isUpdateInstallQuitting: false, trayAvailable: true
    })).toBe('prompt')
  })

  it('falls back to prompt when closeAction is tray but the system tray is unavailable', () => {
    expect(resolveMainWindowCloseDecision({
      closeAction: 'tray', isQuitting: false, isUpdateInstallQuitting: false, trayAvailable: false
    })).toBe('prompt')
  })

  it.each([
    { isQuitting: true, isUpdateInstallQuitting: false, isStorageRelocationQuitting: false },
    { isQuitting: false, isUpdateInstallQuitting: true, isStorageRelocationQuitting: false },
    { isQuitting: false, isUpdateInstallQuitting: false, isStorageRelocationQuitting: true }
  ])('allows closing after a quit, update install, or relocation quit has been requested', (state) => {
    expect(resolveMainWindowCloseDecision({ closeAction: 'tray', trayAvailable: true, ...state })).toBe('allow')
  })
})
