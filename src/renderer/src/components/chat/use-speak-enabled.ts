/**
 * Keeps the Speak answer action in sync with its settings toggle.
 *
 * Every assistant bubble renders a Speak button, so the settings read is shared
 * through one module-level subscription instead of one IPC call per bubble.
 */
import { useEffect } from 'react'
import { stopSpeaking } from './speak-controller'
import type { AppSettingsV1 } from '@shared/app-settings'
import { speakSettingsFromApp } from './speak-assets'
import { ensureSpeakTrackKeys } from '../../stores/speak-track-store'
import { SETTINGS_CHANGED_EVENT } from '../../lib/keyboard-shortcut-settings'
import { useSpeakStore } from '../../stores/speak-store'

export function speakEnabledFromApp(settings: AppSettingsV1): boolean {
  return speakSettingsFromApp(settings).enabled
}

let watching = false

/**
 * Start the single settings subscription behind the Speak action. Repeat calls
 * are ignored, so mounting any number of bubbles costs one read.
 */
export function ensureSpeakEnabledWatcher(): void {
  if (watching || typeof window === 'undefined') return
  watching = true
  const apply = (settings: AppSettingsV1 | undefined): void => {
    if (!settings) return
    const next = speakSettingsFromApp(settings)
    if (!next.enabled) stopSpeaking()
    else if (typeof window.kunGui?.exportLocalSanottsTrack === 'function') ensureSpeakTrackKeys()
    useSpeakStore.getState().setSettings(next)
  }
  let settingsRevision = 0
  if (typeof window.kunGui?.getSettings === 'function') {
    void window.kunGui.getSettings().then(settings => {
      if (settingsRevision === 0) apply(settings)
    }).catch(() => undefined)
  }
  window.addEventListener(SETTINGS_CHANGED_EVENT, (event) => {
    settingsRevision += 1
    apply((event as CustomEvent<AppSettingsV1>).detail)
  })
}

/** `null` while the first settings read is still in flight. */
export function useSpeakEnabled(): boolean | null {
  const enabled = useSpeakStore((state) => state.settings?.enabled ?? null)
  useEffect(() => {
    ensureSpeakEnabledWatcher()
  }, [])
  return enabled
}
