import { describe, expect, it, vi } from 'vitest'
import {
  INITIAL_WINDOW_MODE_STATUS,
  NARROW_NOTE_HEIGHT,
  NARROW_NOTE_WIDTH,
  collapseToQuickNoteAction,
  compactChromeActions,
  expandWindowAction,
  findWindowModeBridge,
  resolveNoteLayout,
  shellLayout,
  windowModeStatusAfter,
  windowModeSupported
} from './capabilities'

describe('note layout thresholds', () => {
  it('keeps 1024 and wider three columns, 720-1023 two columns and everything else compact', () => {
    expect(resolveNoteLayout(1440, 'window')).toBe('wide')
    expect(resolveNoteLayout(1024, 'window')).toBe('wide')
    expect(resolveNoteLayout(1023, 'window')).toBe('medium')
    expect(resolveNoteLayout(720, 'window')).toBe('medium')
    expect(resolveNoteLayout(719, 'window')).toBe('compact')
  })

  it('keeps both approved narrow sizes in one column', () => {
    expect(resolveNoteLayout(NARROW_NOTE_WIDTH.window, 'window')).toBe('compact')
    expect(resolveNoteLayout(NARROW_NOTE_WIDTH.docked, 'docked')).toBe('compact')
    expect(NARROW_NOTE_HEIGHT.window).toBe(600)
    expect(NARROW_NOTE_HEIGHT.docked).toBe(280)
    // The docked column stays single column at any width.
    expect(resolveNoteLayout(1600, 'docked')).toBe('compact')
  })

  it('falls back to the narrow body when no width is measurable', () => {
    expect(resolveNoteLayout(0, 'window')).toBe('compact')
    expect(resolveNoteLayout(Number.NaN, 'window')).toBe('compact')
  })

  it('lets the shell measure a window but pins the docked column', () => {
    expect(shellLayout('window')).toBe('auto')
    expect(shellLayout('docked')).toBe('compact')
  })
})

describe('window mode capability', () => {
  it('finds only a surface that can really switch', () => {
    const bridge = { setWindowMode: async () => ({ status: 'ok', mode: 'expanded', bounds: { x: 0, y: 0, width: 1120, height: 600 } } as const) }
    expect(findWindowModeBridge(undefined, {}, bridge)).toBe(bridge)
    expect(findWindowModeBridge(undefined, {})).toBeUndefined()
  })
  it('renders no switch when the bridge cannot switch', () => {
    expect(windowModeSupported(undefined)).toBe(false)
    expect(windowModeSupported({})).toBe(false)
    const onChange = vi.fn()
    expect(collapseToQuickNoteAction(null, INITIAL_WINDOW_MODE_STATUS, onChange)).toBeUndefined()
    expect(expandWindowAction(null, INITIAL_WINDOW_MODE_STATUS, onChange)).toBeUndefined()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reports a real switch and never fakes one', async () => {
    const setWindowMode = vi.fn(async () => ({ status: 'ok', mode: 'note', bounds: { x: 0, y: 0, width: 416, height: 600 } } as const))
    const onChange = vi.fn()
    const collapse = collapseToQuickNoteAction({ setWindowMode }, INITIAL_WINDOW_MODE_STATUS, onChange)
    await expect(collapse!()).resolves.toBe(true)
    expect(setWindowMode).toHaveBeenCalledWith({ mode: 'note' })
    expect(onChange).toHaveBeenLastCalledWith({ failure: null })

    const unavailable = collapseToQuickNoteAction(
      { setWindowMode: async () => ({ status: 'unavailable' as const }) },
      INITIAL_WINDOW_MODE_STATUS,
      onChange
    )
    await expect(unavailable!()).resolves.toBe(false)
    expect(onChange).toHaveBeenLastCalledWith({ failure: 'unavailable' })
  })

  it('treats a rejection and an unsupported host as visible failures', async () => {
    const onChange = vi.fn()
    const throwing = collapseToQuickNoteAction(
      { setWindowMode: async () => { throw new Error('ipc down') } },
      INITIAL_WINDOW_MODE_STATUS,
      onChange
    )
    await expect(throwing!()).resolves.toBe(false)
    expect(onChange).toHaveBeenLastCalledWith({ failure: 'unavailable' })

    const status = windowModeStatusAfter({ failure: null }, 'unsupported')
    expect(status).toEqual({ failure: 'unsupported' })
    // A host that already said unsupported stops offering the control.
    expect(expandWindowAction({ setWindowMode: async () => ({ status: 'unavailable' }) }, status, onChange)).toBeUndefined()
  })
})

describe('compact chrome actions', () => {
  const base = {
    surface: 'window' as const,
    canDock: true,
    onDockToWorkbench: vi.fn(),
    canExpand: true,
    onOpenDesktop: vi.fn(),
    canCollapse: true,
    onCollapseQuickNote: vi.fn(),
    canPin: true,
    onTogglePin: vi.fn()
  }

  it('keeps only actions the host can perform', () => {
    const actions = compactChromeActions({ ...base, canDock: false, canExpand: false, canPin: false })
    expect(actions.onDockToWorkbench).toBeUndefined()
    expect(actions.onOpenDesktop).toBeUndefined()
    expect(actions.onTogglePin).toBeUndefined()
    // A standalone window never offers the docked-only collapse action.
    expect(actions.onCollapseQuickNote).toBeUndefined()
  })

  it('offers the docked collapse only on the docked surface', () => {
    const docked = compactChromeActions({ ...base, surface: 'docked' })
    expect(docked.onCollapseQuickNote).toBe(base.onCollapseQuickNote)
    expect(docked.onOpenDesktop).toBe(base.onOpenDesktop)
    expect(docked.onDockToWorkbench).toBeUndefined()
    expect(docked.onTogglePin).toBeUndefined()
  })
})
