import { nativeTheme, type BrowserWindow, type TitleBarOverlayOptions } from 'electron'
import type { AppSettingsV1 } from '../shared/app-settings'

export const WINDOWS_FUSED_TITLE_BAR_HEIGHT = 52
export const WINDOWS_MINI_TITLE_BAR_HEIGHT = 36

const OVERLAY_LIGHT_SYMBOL = '#162b45'
const OVERLAY_DARK_SYMBOL = '#e4eeff'
const OVERLAY_TRANSPARENT_BG = '#00000000'

let currentThemePreference: AppSettingsV1['theme'] = 'system'

export function resolveWindowsTitleBarOverlay(options: {
  isDark: boolean
  mini?: boolean
}): Required<TitleBarOverlayOptions> {
  return {
    color: OVERLAY_TRANSPARENT_BG,
    symbolColor: options.isDark ? OVERLAY_DARK_SYMBOL : OVERLAY_LIGHT_SYMBOL,
    height: options.mini ? WINDOWS_MINI_TITLE_BAR_HEIGHT : WINDOWS_FUSED_TITLE_BAR_HEIGHT
  }
}

export function isWindowsOverlayDarkTheme(
  theme: AppSettingsV1['theme'] = currentThemePreference
): boolean {
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return nativeTheme.shouldUseDarkColors
}

type OverlayWindow = Pick<BrowserWindow, 'isDestroyed'> & {
  setTitleBarOverlay?: (options: TitleBarOverlayOptions) => void
}

export function applyWindowsTitleBarOverlay(
  window: OverlayWindow | null | undefined,
  options: {
    theme?: AppSettingsV1['theme']
    mini?: boolean
    platform?: NodeJS.Platform
  } = {}
): void {
  const platform = options.platform ?? process.platform
  if (options.theme) currentThemePreference = options.theme
  if (platform !== 'win32') return
  if (!window || window.isDestroyed() || typeof window.setTitleBarOverlay !== 'function') return
  const overlay = resolveWindowsTitleBarOverlay({
    isDark: isWindowsOverlayDarkTheme(options.theme ?? currentThemePreference),
    mini: options.mini === true
  })
  window.setTitleBarOverlay(overlay)
}

export function resetWindowsTitleBarOverlayThemeForTests(): void {
  currentThemePreference = 'system'
}
