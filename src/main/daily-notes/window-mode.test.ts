import { describe, expect, it, vi } from 'vitest'
import type { Rectangle } from 'electron'
import {
  applyDailyNotesWindowMode,
  canExpandDailyNotesWindow,
  dailyNotesWindowModeState,
  planDailyNotesWindowMode,
  registerDailyNotesWindowModeIpc,
  seedDailyNotesWindowMode,
  type DailyNotesModeWindow,
  type DailyNotesWindowModeSurface
} from './window-mode'
import { DAILY_NOTES_CHANNELS as channels } from '../../shared/daily-notes'
import type { NoteWindowState } from './store'

vi.mock('electron', () => ({
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }) }
}))

const AREA: Rectangle = { x: 0, y: 0, width: 1600, height: 1000 }
const NOTE_BOUNDS: Rectangle = { x: 1144, y: 32, width: 416, height: 600 }
const EXPANDED_BOUNDS: Rectangle = { x: 440, y: 32, width: 1120, height: 600 }

function createWindow(bounds: Rectangle) {
  let current = { ...bounds }
  const calls: { bounds: Rectangle[]; minimumSizes: [number, number][] } = { bounds: [], minimumSizes: [] }
  const window: DailyNotesModeWindow = {
    isDestroyed: () => false,
    isMinimized: () => false,
    getNormalBounds: () => ({ ...current }),
    setBounds: (next) => {
      current = { ...next }
      calls.bounds.push({ ...next })
    },
    setMinimumSize: (width, height) => calls.minimumSizes.push([width, height])
  }
  return {
    window,
    calls,
    get bounds() {
      return current
    },
    /** Simulates the user dragging the window edges. */
    resize: (next: Rectangle) => {
      current = { ...next }
    }
  }
}

/** `window.json` written before window modes existed: no mode, no drawer size. */
function oldWindowState(): NoteWindowState {
  return { bounds: NOTE_BOUNDS, pinned: true }
}

function expandedWindowState(): NoteWindowState & { mode: 'expanded'; noteBounds: Rectangle } {
  return {
    bounds: EXPANDED_BOUNDS,
    pinned: true,
    mode: 'expanded',
    noteBounds: { x: 880, y: 32, width: 720, height: 600 }
  }
}

describe('Daily Notes window modes', () => {
  it('expands to the desktop width while keeping the docked right edge', () => {
    const plan = planDailyNotesWindowMode({
      mode: 'expanded',
      current: NOTE_BOUNDS,
      noteBounds: null,
      alreadyExpanded: false,
      area: AREA
    })
    expect(plan.bounds).toEqual(EXPANDED_BOUNDS)
    expect(plan.noteBounds).toEqual(NOTE_BOUNDS)
    expect(plan.minimumSize).toEqual({ width: 300, height: 280 })
  })

  it('collapses back to the manual size instead of resetting the drawer', () => {
    const manual: Rectangle = { x: 880, y: 32, width: 720, height: 600 }
    const plan = planDailyNotesWindowMode({
      mode: 'note',
      current: EXPANDED_BOUNDS,
      noteBounds: manual,
      alreadyExpanded: true,
      area: AREA
    })
    expect(plan.bounds).toEqual(manual)
    expect(plan.noteBounds).toEqual(manual)
  })

  it('falls back to the 416x600 drawer when it was never resized', () => {
    const plan = planDailyNotesWindowMode({
      mode: 'note',
      current: EXPANDED_BOUNDS,
      noteBounds: null,
      alreadyExpanded: true,
      area: AREA
    })
    expect(plan.bounds).toEqual({ x: 1144, y: 32, width: 416, height: 600 })
  })

  it('records the live compact bounds, not a stale record, on every expand', () => {
    const stale: Rectangle = { x: 1184, y: 32, width: 416, height: 600 }
    const manual: Rectangle = { x: 880, y: 32, width: 720, height: 600 }
    const plan = planDailyNotesWindowMode({
      mode: 'expanded',
      current: manual,
      noteBounds: stale,
      alreadyExpanded: false,
      area: AREA
    })
    expect(plan.noteBounds).toEqual(manual)
    expect(plan.bounds).toEqual({ x: 480, y: 32, width: 1120, height: 600 })
    // The expanded window keeps the manual right edge (880 + 720 = 1600).
    expect(plan.bounds.x + plan.bounds.width).toBe(manual.x + manual.width)
    expect(plan.bounds.y).toBe(manual.y)
  })

  it('keeps the first record when an already expanded window is expanded again', () => {
    const plan = planDailyNotesWindowMode({
      mode: 'expanded',
      current: EXPANDED_BOUNDS,
      noteBounds: NOTE_BOUNDS,
      alreadyExpanded: true,
      area: AREA
    })
    expect(plan.noteBounds).toEqual(NOTE_BOUNDS)
    expect(plan.bounds).toEqual(EXPANDED_BOUNDS)
  })

  it('fits a narrower supported display instead of the expanded width', () => {
    const wideEnough = planDailyNotesWindowMode({
      mode: 'expanded',
      current: { x: 600, y: 40, width: 416, height: 600 },
      noteBounds: null,
      alreadyExpanded: false,
      area: { x: 0, y: 0, width: 1280, height: 800 }
    })
    expect(wideEnough.bounds).toEqual({ x: 0, y: 40, width: 1120, height: 600 })

    const twoColumn = planDailyNotesWindowMode({
      mode: 'expanded',
      current: { x: 300, y: 40, width: 416, height: 600 },
      noteBounds: null,
      alreadyExpanded: false,
      area: { x: 0, y: 0, width: 720, height: 800 }
    })
    expect(twoColumn.bounds).toEqual({ x: 0, y: 40, width: 720, height: 600 })

    const midWidth = planDailyNotesWindowMode({
      mode: 'expanded',
      current: { x: 300, y: 40, width: 416, height: 600 },
      noteBounds: null,
      alreadyExpanded: false,
      area: { x: 0, y: 0, width: 900, height: 800 }
    })
    expect(midWidth.bounds).toEqual({ x: 0, y: 40, width: 900, height: 600 })
  })

  it('expands exactly at the two-column boundary and never below it', () => {
    expect(canExpandDailyNotesWindow({ x: 0, y: 0, width: 719, height: 800 })).toBe(false)
    expect(canExpandDailyNotesWindow({ x: 0, y: 0, width: 720, height: 800 })).toBe(true)
    expect(canExpandDailyNotesWindow({ x: 0, y: 0, width: 1120, height: 800 })).toBe(true)

    const boundary = createWindow({ x: 280, y: 32, width: 416, height: 600 })
    seedDailyNotesWindowMode(boundary.window)
    const tooNarrow = applyDailyNotesWindowMode(boundary.window, 'expanded', {
      x: 0,
      y: 0,
      width: 719,
      height: 800
    })
    expect(tooNarrow).toEqual({ status: 'narrow-display' })
    expect(boundary.calls.bounds).toEqual([])

    const atBoundary = applyDailyNotesWindowMode(boundary.window, 'expanded', {
      x: 0,
      y: 0,
      width: 720,
      height: 800
    })
    expect(atBoundary).toMatchObject({ status: 'applied', plan: { bounds: { width: 720, x: 0 } } })
  })

  it('never grows past the work area or its own minimum size', () => {
    const plan = planDailyNotesWindowMode({
      mode: 'note',
      current: { x: 0, y: 0, width: 200, height: 200 },
      noteBounds: null,
      alreadyExpanded: false,
      area: { x: 0, y: 0, width: 200, height: 200 }
    })
    expect(plan.bounds).toEqual({ x: 0, y: 0, width: 200, height: 200 })
    expect(plan.minimumSize).toEqual({ width: 200, height: 200 })
  })

  it('resizes the existing window and remembers the size to restore', () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    expect(dailyNotesWindowModeState(fake.window)).toEqual({ mode: 'note', noteBounds: null })

    const expanded = applyDailyNotesWindowMode(fake.window, 'expanded', AREA)
    expect(expanded).toMatchObject({ status: 'applied', plan: { mode: 'expanded', bounds: EXPANDED_BOUNDS } })
    expect(fake.bounds).toEqual(EXPANDED_BOUNDS)
    expect(fake.calls.minimumSizes).toEqual([[300, 280]])
    expect(dailyNotesWindowModeState(fake.window)).toEqual({ mode: 'expanded', noteBounds: NOTE_BOUNDS })

    const collapsed = applyDailyNotesWindowMode(fake.window, 'note', AREA)
    expect(collapsed).toMatchObject({ status: 'applied', plan: { mode: 'note', bounds: NOTE_BOUNDS } })
    expect(fake.bounds).toEqual(NOTE_BOUNDS)
    // Same window instance throughout: no second editor window is created.
    expect(fake.calls.bounds).toHaveLength(2)
  })

  it('keeps a manual resize made between two switches', () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const manual: Rectangle = { x: 880, y: 32, width: 720, height: 640 }

    applyDailyNotesWindowMode(fake.window, 'expanded', AREA)
    applyDailyNotesWindowMode(fake.window, 'note', AREA)
    fake.resize(manual)

    const expandedAgain = applyDailyNotesWindowMode(fake.window, 'expanded', AREA)
    expect(expandedAgain).toMatchObject({ status: 'applied' })
    expect(dailyNotesWindowModeState(fake.window).noteBounds).toEqual(manual)

    applyDailyNotesWindowMode(fake.window, 'note', AREA)
    expect(fake.bounds).toEqual(manual)
  })

  it('treats repeating the current mode as a no-op', () => {
    const fake = createWindow(EXPANDED_BOUNDS)
    seedDailyNotesWindowMode(fake.window, { mode: 'expanded', noteBounds: NOTE_BOUNDS })
    const again = applyDailyNotesWindowMode(fake.window, 'expanded', AREA)
    expect(again).toMatchObject({ status: 'applied', plan: { bounds: EXPANDED_BOUNDS } })
    expect(fake.calls.bounds).toEqual([])
    expect(dailyNotesWindowModeState(fake.window)).toEqual({ mode: 'expanded', noteBounds: NOTE_BOUNDS })

    const drawer = createWindow({ x: 880, y: 32, width: 720, height: 600 })
    seedDailyNotesWindowMode(drawer.window)
    const sameDrawer = applyDailyNotesWindowMode(drawer.window, 'note', AREA)
    expect(sameDrawer).toMatchObject({ status: 'applied' })
    expect(drawer.calls.bounds).toEqual([])
    expect(drawer.bounds).toEqual({ x: 880, y: 32, width: 720, height: 600 })
  })

  it('refuses to expand on a display narrower than the two-column layout', () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const result = applyDailyNotesWindowMode(fake.window, 'expanded', { x: 0, y: 0, width: 640, height: 800 })
    expect(result).toEqual({ status: 'narrow-display' })
    expect(fake.calls.bounds).toEqual([])
    expect(fake.calls.minimumSizes).toEqual([])
    expect(dailyNotesWindowModeState(fake.window)).toEqual({ mode: 'note', noteBounds: null })
  })

  it('restores the saved layout after a restart and fits it onto another display', () => {
    const fake = createWindow(EXPANDED_BOUNDS)
    seedDailyNotesWindowMode(fake.window, {
      mode: 'expanded',
      noteBounds: { x: 880, y: 32, width: 720, height: 600 }
    })
    expect(dailyNotesWindowModeState(fake.window)).toEqual({
      mode: 'expanded',
      noteBounds: { x: 880, y: 32, width: 720, height: 600 }
    })
    // A second display at another origin, narrower than the first one.
    const other: Rectangle = { x: 1600, y: 0, width: 1200, height: 900 }
    applyDailyNotesWindowMode(fake.window, 'note', other)
    expect(fake.bounds).toEqual({ x: 1600, y: 32, width: 720, height: 600 })
  })

  it('ignores an old state file and a corrupted saved layout', () => {
    const old = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(old.window, oldWindowState())
    expect(dailyNotesWindowModeState(old.window)).toEqual({ mode: 'note', noteBounds: null })

    const corrupt = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(corrupt.window, {
      mode: 'huge',
      noteBounds: { x: 0, y: 0, width: 0, height: 600 }
    })
    expect(dailyNotesWindowModeState(corrupt.window)).toEqual({ mode: 'note', noteBounds: null })
  })

  it('reopens an expanded state and collapses to its recorded drawer size', () => {
    const saved = expandedWindowState()
    const fake = createWindow(saved.bounds)
    seedDailyNotesWindowMode(fake.window, saved)
    expect(dailyNotesWindowModeState(fake.window)).toEqual({
      mode: 'expanded',
      noteBounds: saved.noteBounds
    })
    // Reopening must not move the window.
    expect(fake.calls.bounds).toEqual([])
    applyDailyNotesWindowMode(fake.window, 'note', AREA)
    expect(fake.bounds).toEqual(saved.noteBounds)
  })

  it('leaves a minimized or destroyed window alone', () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const minimized: DailyNotesModeWindow = { ...fake.window, isMinimized: () => true }
    expect(applyDailyNotesWindowMode(minimized, 'expanded', AREA)).toEqual({ status: 'unavailable' })
    const destroyed: DailyNotesModeWindow = { ...fake.window, isDestroyed: () => true }
    expect(applyDailyNotesWindowMode(destroyed, 'expanded', AREA)).toEqual({ status: 'unavailable' })
    expect(fake.calls.bounds).toEqual([])
  })
})

function createIpcHarness(window: DailyNotesModeWindow | null) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const saved: unknown[] = []
  const trusted = { surface: 'note' }
  const surface: DailyNotesWindowModeSurface = {
    requireNote(event) {
      if (event !== trusted) throw new Error('Untrusted daily notes window')
    },
    window: () => window,
    workArea: () => AREA,
    saveState: (_window, plan) => {
      saved.push(plan)
    }
  }
  const registrar = { handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, listener) }
  registerDailyNotesWindowModeIpc(registrar, surface)
  const invoke = (arg: unknown, event: unknown = trusted): Promise<any> =>
    handlers.get(channels.windowMode)!(event, arg) as Promise<any>
  return { invoke, saved }
}

describe('Daily Notes window mode IPC', () => {
  it('switches the quick-note window and persists the new layout', async () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const { invoke, saved } = createIpcHarness(fake.window)
    const result = await invoke({ mode: 'expanded' })
    expect(result).toEqual({ status: 'ok', mode: 'expanded', bounds: EXPANDED_BOUNDS })
    expect(saved).toHaveLength(1)
    expect(fake.bounds).toEqual(EXPANDED_BOUNDS)

    const collapsed = await invoke({ mode: 'note' })
    expect(collapsed).toEqual({ status: 'ok', mode: 'note', bounds: NOTE_BOUNDS })
    expect(saved).toHaveLength(2)
    expect(fake.bounds).toEqual(NOTE_BOUNDS)
  })

  it('rejects untrusted frames and unknown modes', async () => {
    const fake = createWindow(NOTE_BOUNDS)
    const { invoke, saved } = createIpcHarness(fake.window)
    await expect(invoke({ mode: 'expanded' }, { surface: 'workbench' })).rejects.toThrow(
      'Untrusted daily notes window'
    )
    await expect(invoke({ mode: 'huge' })).rejects.toThrow('Invalid window mode')
    await expect(invoke({ mode: 'expanded', width: 4000 })).rejects.toThrow('Invalid window mode')
    expect(saved).toEqual([])
    expect(fake.calls.bounds).toEqual([])
  })

  it('reports the closed drawer as unavailable instead of opening another window', async () => {
    const { invoke, saved } = createIpcHarness(null)
    expect(await invoke({ mode: 'expanded' })).toEqual({ status: 'unavailable' })
    expect(saved).toEqual([])
  })

  it('reports a narrow display without pretending to expand', async () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    registerDailyNotesWindowModeIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        requireNote: () => undefined,
        window: () => fake.window,
        workArea: () => ({ x: 0, y: 0, width: 640, height: 800 }),
        saveState: () => undefined
      }
    )
    const result = await handlers.get(channels.windowMode)!({}, { mode: 'expanded' })
    expect(result).toEqual({ status: 'unsupported', reason: 'narrow-display' })
    expect(fake.calls.bounds).toEqual([])
  })

  it('expands to a mid width on a 1024-wide display', async () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const saved: unknown[] = []
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    registerDailyNotesWindowModeIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        requireNote: () => undefined,
        window: () => fake.window,
        workArea: () => ({ x: 0, y: 0, width: 1024, height: 800 }),
        saveState: (_window, plan) => {
          saved.push(plan)
        }
      }
    )
    const result = await handlers.get(channels.windowMode)!({}, { mode: 'expanded' })
    expect(result).toMatchObject({ status: 'ok', mode: 'expanded' })
    expect(saved).toHaveLength(1)
    expect(fake.bounds).toEqual({ x: 0, y: 32, width: 1024, height: 600 })
  })

  it('does not report success when the layout cannot be persisted', async () => {
    const fake = createWindow(NOTE_BOUNDS)
    seedDailyNotesWindowMode(fake.window)
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    registerDailyNotesWindowModeIpc(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      {
        requireNote: () => undefined,
        window: () => fake.window,
        workArea: () => AREA,
        saveState: async () => {
          throw new Error('disk full')
        }
      }
    )
    await expect(
      handlers.get(channels.windowMode)!({}, { mode: 'expanded' }) as Promise<unknown>
    ).rejects.toThrow('disk full')
  })
})
