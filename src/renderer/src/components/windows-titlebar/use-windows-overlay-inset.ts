import { useEffect, useState } from 'react'

/** Fallback caption button reservation on Windows 10/11 (3 × 46 logical px). */
export const DEFAULT_WINDOWS_CAPTION_WIDTH = 138
const MIN_CAPTION_WIDTH = 96
const MAX_CAPTION_WIDTH = 260

type WindowControlsOverlayLike = EventTarget & {
  visible?: boolean
  getTitlebarAreaRect?: () => DOMRect | { x: number; y: number; width: number; height: number }
}

function getOverlay(): WindowControlsOverlayLike | null {
  if (typeof navigator === 'undefined') return null
  const candidate = (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike })
    .windowControlsOverlay
  return candidate ?? null
}

export function measureWindowsCaptionInset(
  viewportWidth: number,
  overlay: WindowControlsOverlayLike | null
): number {
  if (!overlay?.visible || typeof overlay.getTitlebarAreaRect !== 'function') {
    return DEFAULT_WINDOWS_CAPTION_WIDTH
  }
  const rect = overlay.getTitlebarAreaRect()
  if (!rect || !Number.isFinite(rect.width) || rect.width <= 0 || viewportWidth <= 0) {
    return DEFAULT_WINDOWS_CAPTION_WIDTH
  }
  const trailing = Math.round(viewportWidth - (rect.x + rect.width))
  if (!Number.isFinite(trailing) || trailing < MIN_CAPTION_WIDTH || trailing > MAX_CAPTION_WIDTH) {
    return DEFAULT_WINDOWS_CAPTION_WIDTH
  }
  return trailing
}

/**
 * Tracks the real width occupied by native Windows `titleBarOverlay` caption
 * buttons via `navigator.windowControlsOverlay` (accounting for 125%/150% DPI
 * scaling and OS frame geometry) and mirrors it to `--ds-win-caption-width`.
 */
export function useWindowsOverlayInset(enabled: boolean): number {
  const [captionWidth, setCaptionWidth] = useState(DEFAULT_WINDOWS_CAPTION_WIDTH)

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    const overlay = getOverlay()

    const sync = (): void => {
      const viewportWidth =
        typeof document !== 'undefined' && document.documentElement?.clientWidth
          ? document.documentElement.clientWidth
          : window.innerWidth
      const next = measureWindowsCaptionInset(viewportWidth, overlay)
      setCaptionWidth(next)
      if (typeof document !== 'undefined') {
        document.documentElement.style.setProperty('--ds-win-caption-width', `${next}px`)
      }
    }

    sync()
    window.addEventListener('resize', sync)
    overlay?.addEventListener?.('geometrychange', sync)
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('resize', sync)
      overlay?.removeEventListener?.('geometrychange', sync)
    }
  }, [enabled])

  return captionWidth
}
