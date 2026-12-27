import {
  documentLanguageForAppLocale,
  DEFAULT_CURSOR_SPOTLIGHT_COLOR,
  normalizeDarkUiColors,
  normalizeChatContentMaxWidth,
  normalizeStreamingTextEffect,
  normalizeUiFontScale,
  writeFontStackFor,
  type ChatContentMaxWidthPx,
  type DarkUiColorsPatchV1,
  type StreamingTextEffect,
  type UiFontScale,
  type WriteTypographySettingsV1
} from '@shared/app-settings'
import type { AppLocale } from '@shared/app-locales'
import { readBrowserStorageItem, writeBrowserStorageItem } from './browser-storage'

export type ThemePreference = 'system' | 'light' | 'dark'
export type { ChatContentMaxWidthPx, UiFontScale }

/** The theme the user last saw, so the next launch paints it before settings can be read. */
const THEME_CACHE_KEY = 'kun.theme.cache'

let removeSystemListener: (() => void) | null = null
let themeOverride: { mode: 'light' | 'dark'; underlying: string | null } | undefined

/** A temporary desktop palette must not replace the stored preference. Keep tracking
 * system and settings changes underneath it until the palette is disabled. */
export function overrideThemeMode(mode: 'light' | 'dark'): () => void {
  const root = document.documentElement
  const override = { mode, underlying: themeOverride ? themeOverride.underlying : root.getAttribute('data-theme') }
  themeOverride = override
  root.setAttribute('data-theme', mode)
  return () => {
    if (themeOverride !== override) return
    themeOverride = undefined
    if (root.getAttribute('data-theme') !== mode) return
    if (override.underlying === null) root.removeAttribute('data-theme')
    else root.setAttribute('data-theme', override.underlying)
  }
}

function readCachedTheme(): ThemePreference | null {
  const cached = readBrowserStorageItem(THEME_CACHE_KEY)
  return cached === 'system' || cached === 'light' || cached === 'dark' ? cached : null
}

function resolvedMode(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/**
 * Applies `data-theme` on `<html>` for Tailwind `dark:` variants and CSS variables,
 * and remembers the choice for the next launch's first paint.
 */
export function applyTheme(pref: ThemePreference): void {
  applyThemeToDocument(pref)
  writeBrowserStorageItem(THEME_CACHE_KEY, pref)
}

function applyThemeToDocument(pref: ThemePreference): void {
  removeSystemListener?.()
  removeSystemListener = null

  const root = document.documentElement
  const apply = (): void => {
    const mode = resolvedMode(pref)
    if (themeOverride) themeOverride.underlying = mode
    root.setAttribute('data-theme', themeOverride?.mode ?? mode)
  }

  if (pref === 'system') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => {
      apply()
    }
    mq.addEventListener('change', onChange)
    removeSystemListener = (): void => {
      mq.removeEventListener('change', onChange)
    }
  }

  apply()
}

/**
 * Gives the renderer a theme before the workbench store boots: the one last
 * applied, else the system preference. Settings live behind IPC that the main
 * process registers only after its services are up, so they are not read here;
 * the workbench applies the saved theme once the desktop is ready.
 */
export function initializeStartupTheme(): void {
  applyThemeToDocument(readCachedTheme() ?? 'system')
}

export function applyDarkUiColors(colors?: DarkUiColorsPatchV1 | null): void {
  const normalized = normalizeDarkUiColors(colors)
  const root = document.documentElement.style
  root.setProperty('--kun-dark-ui-background', normalized.background)
  root.setProperty('--kun-dark-ui-border', normalized.border)
  root.setProperty('--kun-dark-ui-panel', normalized.panel)
}

export function applyUiFontScale(scale: UiFontScale): void {
  const root = document.documentElement
  root.style.setProperty('--ds-ui-scale', String(normalizeUiFontScale(scale)))
}

export function applyChatContentMaxWidth(widthPx: ChatContentMaxWidthPx): void {
  const root = document.documentElement
  root.style.setProperty('--ds-chat-content-max-width', `${normalizeChatContentMaxWidth(widthPx)}px`)
}

export function applyCursorSpotlight(enabled: boolean): void {
  document.documentElement.dataset.cursorSpotlight = enabled ? 'on' : 'off'
}

export function applyStreamingTextEffect(effect?: StreamingTextEffect | null): void {
  document.documentElement.dataset.streamingTextEffect = normalizeStreamingTextEffect(effect)
}

type Rgb = { r: number; g: number; b: number }

const CURSOR_SPOTLIGHT_RGB_PROPS = [
  '--ds-cursor-spotlight-rgb',
  '--ds-cursor-spotlight-edge-rgb',
  '--ds-cursor-spotlight-dark-rgb',
  '--ds-cursor-spotlight-dark-edge-rgb'
] as const

export function applyCursorSpotlightColor(color: string | null | undefined): void {
  const rootStyle = document.documentElement.style
  const normalized = normalizeHexColor(color)
  if (normalized === DEFAULT_CURSOR_SPOTLIGHT_COLOR) {
    for (const prop of CURSOR_SPOTLIGHT_RGB_PROPS) rootStyle.removeProperty(prop)
    return
  }

  const rgb = parseHexColor(normalized)
  rootStyle.setProperty('--ds-cursor-spotlight-rgb', rgbString(rgb))
  rootStyle.setProperty('--ds-cursor-spotlight-edge-rgb', rgbString(mixRgb(rgb, { r: 0, g: 0, b: 0 }, 0.16)))
  rootStyle.setProperty('--ds-cursor-spotlight-dark-rgb', rgbString(mixRgb(rgb, { r: 0, g: 0, b: 0 }, 0.12)))
  rootStyle.setProperty('--ds-cursor-spotlight-dark-edge-rgb', rgbString(mixRgb(rgb, { r: 255, g: 255, b: 255 }, 0.24)))
}

function normalizeHexColor(value: string | null | undefined): string {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return /^#[0-9a-f]{6}$/.test(color) ? color : DEFAULT_CURSOR_SPOTLIGHT_COLOR
}

function parseHexColor(color: string): Rgb {
  return {
    r: Number.parseInt(color.slice(1, 3), 16),
    g: Number.parseInt(color.slice(3, 5), 16),
    b: Number.parseInt(color.slice(5, 7), 16)
  }
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  return {
    r: Math.round(from.r + (to.r - from.r) * amount),
    g: Math.round(from.g + (to.g - from.g) * amount),
    b: Math.round(from.b + (to.b - from.b) * amount)
  }
}

function rgbString(rgb: Rgb): string {
  return `${rgb.r} ${rgb.g} ${rgb.b}`
}

/**
 * Pushes the Write editor typography onto CSS variables consumed by the rich
 * editor, the CodeMirror live appearance, and the markdown preview. Setting the
 * variables on `<html>` keeps chat surfaces untouched (only `.write-*` and the
 * editor theme read them) and live-updates open editors without a rebuild.
 */
export function applyWriteTypography(typography: WriteTypographySettingsV1): void {
  const root = document.documentElement.style
  root.setProperty('--write-editor-font-family', writeFontStackFor(typography.fontPreset, typography.customFontFamily))
  root.setProperty('--write-editor-font-size', `${typography.fontSizePx}px`)
  root.setProperty('--write-editor-line-height', String(typography.lineHeight))
}

/**
 * Mirrors the active i18n locale onto `<html lang>` so screen readers,
 * browser spellcheck, and CSS `:lang()` selectors match the visible UI.
 */
export function applyDocumentLocale(locale: AppLocale): void {
  const lang = documentLanguageForAppLocale(locale)
  if (document.documentElement.getAttribute('lang') !== lang) {
    document.documentElement.setAttribute('lang', lang)
  }
}
