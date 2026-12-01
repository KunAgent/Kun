import type { DailyNotesWindowModeBridge, DailyNotesWindowModeResult } from '@shared/daily-notes-window-mode'

/**
 * Pure presentation decisions for the desktop Daily Notes host: layout
 * thresholds, the real window-mode capability, and which chrome actions may be
 * rendered at all.
 *
 * Nothing in this module draws a control the host cannot actually perform, and
 * a failed window-mode switch never reports success.
 */

export type NoteSurface = 'window' | 'docked'
export type NoteLayout = 'wide' | 'medium' | 'compact'
export type NoteWindowMode = 'note' | 'expanded'
/** Mirrors the agreed `api.windowMode.setWindowMode` result. */
export type NoteWindowModeResult = DailyNotesWindowModeResult['status']

export const NOTE_WIDE_MIN_WIDTH = 1024
export const NOTE_MEDIUM_MIN_WIDTH = 720
/** Approved narrow windows; both stay a single column. */
export const NARROW_NOTE_WIDTH = { window: 416, docked: 300 } as const
export const NARROW_NOTE_HEIGHT = { window: 600, docked: 280 } as const

/**
 * `docked` is always one column. A standalone window that reports no usable
 * width keeps the existing narrow body instead of guessing a desktop layout.
 */
export function resolveNoteLayout(width: number, surface: NoteSurface): NoteLayout {
  if (surface === 'docked') return 'compact'
  if (!Number.isFinite(width) || width <= 0) return 'compact'
  if (width >= NOTE_WIDE_MIN_WIDTH) return 'wide'
  if (width >= NOTE_MEDIUM_MIN_WIDTH) return 'medium'
  return 'compact'
}

/**
 * The desktop shell measures its own element when it owns the layout; only the
 * docked column pins the one-column variant.
 */
export function shellLayout(surface: NoteSurface): 'auto' | 'compact' {
  return surface === 'docked' ? 'compact' : 'auto'
}

export type WindowModeBridge =
  | Partial<DailyNotesWindowModeBridge>
  | null
  | undefined

export function windowModeSupported(bridge: WindowModeBridge): boolean {
  return typeof bridge?.setWindowMode === 'function'
}

export type WindowModeStatus = { failure: Exclude<NoteWindowModeResult, 'ok'> | null }

export const INITIAL_WINDOW_MODE_STATUS: WindowModeStatus = { failure: null }

/**
 * Finds the real `setWindowMode` bridge among the surfaces a window may expose:
 * the standalone note preload or the workbench bridge. Anything else is absent,
 * so the caller renders no switch.
 */
export function findWindowModeBridge(...candidates: unknown[]): WindowModeBridge {
  for (const candidate of candidates) {
    if (typeof (candidate as WindowModeBridge)?.setWindowMode === 'function') {
      return candidate as WindowModeBridge
    }
  }
  return undefined
}

/** `unsupported` is terminal: the host stops offering the action. */
export function windowModeStatusAfter(
  _current: WindowModeStatus,
  result: NoteWindowModeResult
): WindowModeStatus {
  return result === 'ok' ? { failure: null } : { failure: result }
}

function windowModeAction(
  bridge: WindowModeBridge,
  status: WindowModeStatus,
  mode: NoteWindowMode,
  onChange: (status: WindowModeStatus) => void
): (() => Promise<boolean>) | undefined {
  const set = bridge?.setWindowMode
  if (typeof set !== 'function' || status.failure === 'unsupported') return undefined
  return async () => {
    let result: NoteWindowModeResult
    try {
      result = (await set({ mode })).status
    } catch {
      result = 'unavailable'
    }
    onChange(windowModeStatusAfter(status, result))
    return result === 'ok'
  }
}

/**
 * `undefined` means the host cannot switch, so no control is rendered. A
 * rejected switch is surfaced through `onChange` instead of a fake state change.
 */
export function collapseToQuickNoteAction(
  bridge: WindowModeBridge,
  status: WindowModeStatus,
  onChange: (status: WindowModeStatus) => void
): (() => Promise<boolean>) | undefined {
  return windowModeAction(bridge, status, 'note', onChange)
}

export function expandWindowAction(
  bridge: WindowModeBridge,
  status: WindowModeStatus,
  onChange: (status: WindowModeStatus) => void
): (() => Promise<boolean>) | undefined {
  return windowModeAction(bridge, status, 'expanded', onChange)
}

export type CompactChromeActions = {
  onDockToWorkbench?: () => void
  onOpenDesktop?: () => void
  onCollapseQuickNote?: () => void
  onTogglePin?: () => void
}

/**
 * Builds the narrow-window action set from real capabilities. A missing
 * capability yields a missing handler, which keeps the toolbar from showing a
 * button whose only outcome would be nothing.
 */
export function compactChromeActions(input: {
  surface: NoteSurface
  canDock: boolean
  onDockToWorkbench?: () => void
  canExpand: boolean
  onOpenDesktop?: () => void
  canCollapse: boolean
  onCollapseQuickNote?: () => void
  canPin: boolean
  onTogglePin?: () => void
}): CompactChromeActions {
  const actions: CompactChromeActions = {}
  if (input.surface === 'window' && input.canDock && input.onDockToWorkbench) {
    actions.onDockToWorkbench = input.onDockToWorkbench
  }
  if (input.canExpand && input.onOpenDesktop) actions.onOpenDesktop = input.onOpenDesktop
  if (input.surface === 'docked' && input.canCollapse && input.onCollapseQuickNote) {
    actions.onCollapseQuickNote = input.onCollapseQuickNote
  }
  if (input.surface === 'window' && input.canPin && input.onTogglePin) {
    actions.onTogglePin = input.onTogglePin
  }
  return actions
}
