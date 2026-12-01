import { z } from 'zod'

/**
 * The quick-note window has exactly two sizes: the compact note drawer and the
 * expanded desktop view. Arbitrary sizes, positions or extra window styles are
 * deliberately not part of the contract; the main process fits the chosen mode
 * into the current display work area.
 */
export const DAILY_NOTES_WINDOW_MODES = ['note', 'expanded'] as const
export type DailyNotesWindowMode = (typeof DAILY_NOTES_WINDOW_MODES)[number]

/** Design width of the expanded desktop view, clamped to the work area. */
export const DAILY_NOTES_EXPANDED_WIDTH = 1120

/**
 * Expanding needs at least a usable two-column width. Narrower displays keep
 * the drawer as-is and the main process reports `unsupported` instead of
 * pretending to expand; displays between this width and the expanded width get
 * the widest layout that still fits their work area.
 */
export const DAILY_NOTES_EXPANDED_MIN_AREA_WIDTH = 720

export const dailyNotesWindowModeSchema = z.enum(DAILY_NOTES_WINDOW_MODES)
export const dailyNotesWindowModeRequestSchema = z.strictObject({
  mode: dailyNotesWindowModeSchema
})

export type DailyNotesWindowModeRequest = z.infer<typeof dailyNotesWindowModeRequestSchema>

export type DailyNotesWindowRect = { x: number; y: number; width: number; height: number }

export type DailyNotesWindowModeResult =
  | { status: 'ok'; mode: DailyNotesWindowMode; bounds: DailyNotesWindowRect }
  /** The quick-note window is closed; switching never opens or replaces it. */
  | { status: 'unavailable' }
  /** This display is too narrow for the expanded layout; nothing changed. */
  | { status: 'unsupported'; reason: 'narrow-display' }

export interface DailyNotesWindowModeBridge {
  /** Expand the desktop view or collapse back to the quick note. */
  setWindowMode(request: DailyNotesWindowModeRequest): Promise<DailyNotesWindowModeResult>
}
