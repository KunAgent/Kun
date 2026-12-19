export const DEV_PREVIEW_COOKIE_MENU_CHANNEL = 'dev-preview:cookie-menu'

// Only Main's native menu can select a source or authorize a change. No file
// paths, browser profiles or cookie contents cross this bridge.
export type DevPreviewCookieMenuRequest = {
  guestWebContentsId: number
  origin: string
  x: number
  y: number
}

export type DevPreviewCookieResult =
  | { status: 'imported' | 'cleared'; count: number }
  | { status: 'cancelled' | 'changed' | 'empty' | 'locked' | 'invalidFile' | 'failed' | 'partial' }
