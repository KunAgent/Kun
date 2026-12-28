import { randomUUID } from 'node:crypto'
import type { DesktopHostDisplay } from './session-service'

// Not an OS display. Never use a physical display token for a window or vice versa.
export const WINDOW_DISPLAY = -17001234
export const WINDOW_LABEL = 'Kun · Window only / 单窗口（只读）'

/** Local policy, independent of the downloaded runtime and remote scopes. While restricted,
 * losing the picker, restarting the engine or changing monitors cannot expose the screen. */
export class WindowShare {
  private nonce?: string
  get enabled() { return !!this.nonce }
  restrict(value: boolean) { this.nonce = value ? randomUUID() : undefined }
  sources(displays: DesktopHostDisplay[]): DesktopHostDisplay[] {
    if (!this.nonce) return displays
    if (!displays.length || displays.some(d => d.id === WINDOW_DISPLAY)) return []
    return [{ id: WINDOW_DISPLAY, primary: true, label: WINDOW_LABEL, rotation: 0,
      fingerprint: this.nonce, pixelWidth: 1280, pixelHeight: 800 }]
  }
}

export function windowChoices<T extends { id: string; name: string }>(sources: T[], own: string[]) {
  const excluded = new Set(own.map(id => id.split(':')[1]))
  return sources.filter(s => /^window:\d+:\d+$/.test(s.id) && !excluded.has(s.id.split(':')[1]) && s.name.trim())
}

/** Selection is by index into the original list, never by a non-unique title. Recheck
 * against a fresh enumeration before handing the source to Chromium. No screen fallback. */
export async function pickWindow<T extends { id: string; name: string }>(list: () => Promise<T[]>,
  choose: (windows: T[]) => Promise<number>, current: () => boolean) {
  if (!current()) return
  const windows = await list()
  if (!windows.length || !current()) return
  const picked = windows[await choose(windows)]
  if (!picked || !current()) return
  const fresh = (await list()).find(s => s.id === picked.id && s.name === picked.name)
  if (fresh && current() && /^window:\d+:\d+$/.test(fresh.id)) return fresh
}
