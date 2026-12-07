import type { Rectangle } from 'electron'
import { fitWindowToWorkArea } from '../window-mini-mode'
import {
  DAILY_NOTES_EXPANDED_MIN_AREA_WIDTH,
  DAILY_NOTES_EXPANDED_WIDTH,
  dailyNotesWindowModeRequestSchema,
  type DailyNotesWindowMode,
  type DailyNotesWindowModeResult
} from '../../shared/daily-notes-window-mode'
import { DAILY_NOTES_CHANNELS as channels } from '../../shared/daily-notes'

/**
 * Sizing for the standalone quick-note window's two modes.
 *
 * The compact drawer keeps its existing default (416x600) and any size the
 * user resized it to; expanding only widens the *same* window and remembers
 * the size to collapse back to. Every expand records the live compact bounds,
 * so a manual resize between two switches is never replaced by a stale record.
 *
 * Nothing here changes always-on-top, the title bar, the docked workbench view
 * or the editor lifecycle: no second window is created and the draft stays in
 * the same renderer. Displays below a usable two-column width report
 * `unsupported`; displays between that width and the expanded width get the
 * widest layout that still fits their work area.
 */

export const DAILY_NOTES_MIN_WIDTH = 300
export const DAILY_NOTES_MIN_HEIGHT = 280
export const DAILY_NOTES_NOTE_WIDTH = 416
export const DAILY_NOTES_NOTE_HEIGHT = 600
export { DAILY_NOTES_EXPANDED_WIDTH }

export function canExpandDailyNotesWindow(area: Rectangle): boolean {
  return area.width >= DAILY_NOTES_EXPANDED_MIN_AREA_WIDTH
}

export type DailyNotesWindowModePlan = {
  mode: DailyNotesWindowMode
  bounds: Rectangle
  minimumSize: { width: number; height: number }
  /** Size restored when the window collapses back to the quick note. */
  noteBounds: Rectangle
}

export type DailyNotesWindowModeState = {
  mode: DailyNotesWindowMode
  noteBounds: Rectangle | null
}

/** Only the window operations a mode switch is allowed to perform. */
export type DailyNotesModeWindow = {
  isDestroyed(): boolean
  isMinimized(): boolean
  getNormalBounds(): Rectangle
  setBounds(bounds: Rectangle): void
  setMinimumSize(width: number, height: number): void
}

const modeStates = new WeakMap<DailyNotesModeWindow, DailyNotesWindowModeState>()

export function minimumSizeFor(area: Rectangle): { width: number; height: number } {
  return {
    width: Math.min(DAILY_NOTES_MIN_WIDTH, area.width),
    height: Math.min(DAILY_NOTES_MIN_HEIGHT, area.height)
  }
}

/**
 * Pure geometry for one switch. Expanding keeps the current top and right
 * edges (the drawer is docked on the right) and only widens; collapsing
 * returns to the remembered manual size, or to the drawer default when the
 * window was never resized.
 */
export function planDailyNotesWindowMode(input: {
  mode: DailyNotesWindowMode
  current: Rectangle
  noteBounds: Rectangle | null
  /** A second expand keeps the size recorded by the first one. */
  alreadyExpanded: boolean
  area: Rectangle
}): DailyNotesWindowModePlan {
  const { mode, area } = input
  const current = fitWindowToWorkArea(input.current, area)
  const minimumSize = minimumSizeFor(area)
  if (mode === 'note') {
    const bounds = fitWindowToWorkArea(input.noteBounds ?? noteBoundsFor(current, area), area)
    return { mode, bounds, minimumSize, noteBounds: bounds }
  }
  const width = Math.max(minimumSize.width, Math.min(DAILY_NOTES_EXPANDED_WIDTH, area.width))
  const height = Math.max(minimumSize.height, current.height)
  const bounds = fitWindowToWorkArea(
    { width, height, x: current.x + current.width - width, y: current.y },
    area
  )
  return {
    mode,
    bounds,
    minimumSize,
    // The live compact bounds win over the record, so a resize made after the
    // last collapse is kept when the drawer expands again.
    noteBounds: input.alreadyExpanded && input.noteBounds ? input.noteBounds : current
  }
}

function noteBoundsFor(current: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(DAILY_NOTES_NOTE_WIDTH, area.width)
  const height = Math.min(DAILY_NOTES_NOTE_HEIGHT, area.height)
  return { width, height, x: current.x + current.width - width, y: current.y }
}

export function isDailyNotesWindowRect(value: unknown): value is Rectangle {
  if (!value || typeof value !== 'object') return false
  const rect = value as Record<string, unknown>
  return (
    Number.isSafeInteger(rect.x) &&
    Number.isSafeInteger(rect.y) &&
    Number.isSafeInteger(rect.width) &&
    Number.isSafeInteger(rect.height) &&
    (rect.width as number) > 0 &&
    (rect.height as number) > 0
  )
}

/** Restore the mode remembered in `window.json`, or start as a quick note. */
export function seedDailyNotesWindowMode(
  window: DailyNotesModeWindow,
  saved?: { mode?: unknown; noteBounds?: unknown } | null
): void {
  const noteBounds = saved?.noteBounds
  modeStates.set(window, {
    mode: saved?.mode === 'expanded' ? 'expanded' : 'note',
    noteBounds: isDailyNotesWindowRect(noteBounds) ? noteBounds : null
  })
}

export function dailyNotesWindowModeState(window: DailyNotesModeWindow): DailyNotesWindowModeState {
  return modeStates.get(window) ?? { mode: 'note', noteBounds: null }
}

export type DailyNotesWindowModeApplyResult =
  | { status: 'applied'; plan: DailyNotesWindowModePlan }
  /** The window cannot be resized right now (closed or minimized). */
  | { status: 'unavailable' }
  /** This display is too narrow for the expanded layout; nothing changed. */
  | { status: 'narrow-display' }

/**
 * Apply one switch to the existing window. Repeating the current mode is a
 * no-op, so a renderer that calls it twice cannot collapse a manually resized
 * drawer to an old size.
 */
export function applyDailyNotesWindowMode(
  window: DailyNotesModeWindow,
  mode: DailyNotesWindowMode,
  area: Rectangle
): DailyNotesWindowModeApplyResult {
  if (window.isDestroyed() || window.isMinimized()) return { status: 'unavailable' }
  const state = dailyNotesWindowModeState(window)
  const current = window.getNormalBounds()
  if (state.mode === mode) {
    const bounds = fitWindowToWorkArea(current, area)
    return {
      status: 'applied',
      plan: { mode, bounds, minimumSize: minimumSizeFor(area), noteBounds: state.noteBounds ?? bounds }
    }
  }
  if (mode === 'expanded' && !canExpandDailyNotesWindow(area)) return { status: 'narrow-display' }
  const plan = planDailyNotesWindowMode({
    mode,
    current,
    noteBounds: state.noteBounds,
    alreadyExpanded: state.mode === 'expanded',
    area
  })
  window.setMinimumSize(plan.minimumSize.width, plan.minimumSize.height)
  window.setBounds(plan.bounds)
  modeStates.set(window, { mode: plan.mode, noteBounds: plan.noteBounds })
  return { status: 'applied', plan }
}

export type DailyNotesWindowModeSurface = {
  /**
   * Only the standalone quick-note window may resize itself; the docked
   * workbench view is a single column and has no window of its own.
   */
  requireNote(event: unknown): void
  /** The quick-note window, or null when it is closed. */
  window(): DailyNotesModeWindow | null
  /** Work area of the display the window currently belongs to. */
  workArea(window: DailyNotesModeWindow): Rectangle
  /** Persist the new geometry; a failure must not be reported as success. */
  saveState?(window: DailyNotesModeWindow, plan: DailyNotesWindowModePlan): Promise<void> | void
}

export function registerDailyNotesWindowModeIpc(
  registrar: { handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void },
  surface: DailyNotesWindowModeSurface
): void {
  registrar.handle(channels.windowMode, async (event, input): Promise<DailyNotesWindowModeResult> => {
    surface.requireNote(event)
    const parsed = dailyNotesWindowModeRequestSchema.safeParse(input)
    if (!parsed.success) throw new Error('Invalid window mode')
    const window = surface.window()
    // Switching size must never create a second editor window or reopen a
    // closed drawer; the renderer keeps its draft in the existing surface.
    if (!window || window.isDestroyed()) return { status: 'unavailable' }
    const applied = applyDailyNotesWindowMode(window, parsed.data.mode, surface.workArea(window))
    if (applied.status === 'unavailable') return { status: 'unavailable' }
    if (applied.status === 'narrow-display') return { status: 'unsupported', reason: 'narrow-display' }
    await surface.saveState?.(window, applied.plan)
    return { status: 'ok', mode: applied.plan.mode, bounds: applied.plan.bounds }
  })
}
