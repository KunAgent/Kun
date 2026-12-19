import { useEffect, useRef } from 'react'
import {
  type AppSettingsV1
} from '@shared/app-settings'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { emitRendererSettingsChanged } from '../lib/keyboard-shortcut-settings'
import { isRemoteWeb, readRemoteLocaleOverride } from '../lib/remote-mobile'
import {
  expandSettingsHomePathsForUse
} from '../lib/settings-home-paths'
import {
  coerceRendererSettings,
  diffSettingsPatch,
  hasValidPort
} from './settings-utils'
import { parseSettingsSaveIssue } from './settings-save-error'

export function useSettingsPersistence(scope: Record<string, any>): Record<string, any> {
  const { closeSettings, openInitialSetup, applyI18n, reloadUiSettings, probeRuntime, form, setForm, setSaveStatus, setSaveError, setSaveIssue, saveTimer, statusTimer, draftVersion, pendingSnapshotRef, persistedSettingsRef, flushOnUnmountRef, settingsPlatform, settingsHomeDir } = scope
  const { rebaseKundive = (snapshot: AppSettingsV1) => snapshot } = scope
  const inFlight = useRef<Promise<boolean> | null>(null)
  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    if (statusTimer.current) clearTimeout(statusTimer.current)
    // Leaving settings must flush the latest edit, including one still waiting for debounce.
    flushOnUnmountRef.current()
  }, [saveTimer, statusTimer, flushOnUnmountRef])
  const saveSnapshot = async (snapshot: AppSettingsV1, version: number): Promise<boolean> => {
    snapshot = rebaseKundive(snapshot, version)
    if (!hasValidPort(snapshot)) return false
    setSaveStatus('saving')
    setSaveError(null)
    setSaveIssue(null)

    try {
      const expandedSnapshot = expandSettingsHomePathsForUse(snapshot, settingsHomeDir, settingsPlatform)
      const expandedBase = expandSettingsHomePathsForUse(
        persistedSettingsRef.current ?? snapshot,
        settingsHomeDir,
        settingsPlatform
      )
      const patch = diffSettingsPatch(expandedBase, expandedSnapshot)
      // A Remote client's language is per-device browser storage; persisting
      // it would relabel the host UI, and re-applying the host locale would
      // clobber the device pick.
      if (isRemoteWeb()) delete patch.locale
      const saved = coerceRendererSettings(
        Object.keys(patch).length > 0
          ? await rendererRuntimeClient.setSettings(patch)
          : await rendererRuntimeClient.getSettings({ forceRefresh: true })
      )
      const next = rebaseKundive(saved, version)
      persistedSettingsRef.current = next
      if (version !== draftVersion.current) return false
      setForm(next)
      emitRendererSettingsChanged(next)
      await applyI18n(readRemoteLocaleOverride() ?? next.locale)
      void reloadUiSettings()
      void probeRuntime('background')
      if (version !== draftVersion.current) return false

      setSaveStatus('saved')
      if (statusTimer.current) window.clearTimeout(statusTimer.current)
      statusTimer.current = window.setTimeout(() => {
        if (version === draftVersion.current) setSaveStatus('idle')
        statusTimer.current = null
      }, 1500)
      return true
    } catch (e) {
      if (version !== draftVersion.current) return false
      const message = e instanceof Error ? e.message : String(e)
      setSaveError(message)
      setSaveIssue(parseSettingsSaveIssue(message, snapshot))
      setSaveStatus('error')
      pendingSnapshotRef.current = rebaseKundive(snapshot, version)
      void window.kunGui?.logError?.('settings', 'Failed to apply settings', { message }).catch(() => undefined)
      return false
    }
  }

  const persistSettings = (snapshot: AppSettingsV1, version: number): Promise<boolean> => {
    const previous = inFlight.current
    const task = (async () => {
      if (previous) await previous
      return saveSnapshot(snapshot, version)
    })()
    inFlight.current = task
    void task.finally(() => { if (inFlight.current === task) inFlight.current = null })
    return task
  }

  const scheduleSave = (next: AppSettingsV1): void => {
    draftVersion.current += 1
    const version = draftVersion.current

    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    if (statusTimer.current) window.clearTimeout(statusTimer.current)
    statusTimer.current = null
    setSaveError(null)
    setSaveIssue(null)

    if (!hasValidPort(next)) {
      pendingSnapshotRef.current = null
      setSaveStatus('idle')
      return
    }

    pendingSnapshotRef.current = next
    setSaveStatus('saving')
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      pendingSnapshotRef.current = null
      void persistSettings(next, version)
    }, 450)
  }

  const flushPendingDraft = async (): Promise<boolean> => {
    const snapshot = pendingSnapshotRef.current as AppSettingsV1 | null
    pendingSnapshotRef.current = null
    if (!snapshot) return inFlight.current ?? true
    if (!hasValidPort(snapshot)) return false
    draftVersion.current += 1
    const version = draftVersion.current

    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    if (statusTimer.current) {
      window.clearTimeout(statusTimer.current)
      statusTimer.current = null
    }

    return persistSettings(snapshot, version)
  }

  const flushPendingSave = async (reconcileRuntime = false): Promise<boolean> => {
    if (!await flushPendingDraft()) return false
    if (reconcileRuntime) {
      const sync = await window.kunGui.getRuntimeSettingsSyncStatus()
      if (sync.state === 'idle' || sync.state === 'failed' || sync.state === 'unavailable') {
        // Retry application of the latest durable settings, never overwrite a
        // newer snapshot with the render closure's form just to trigger sync.
        await rendererRuntimeClient.setSettings({})
      }
    }
    return true
  }

  // Recomputed every render so the unmount cleanup always sees current values.
  // Persists the pending snapshot directly over IPC (no React state writes,
  // since the component is unmounting) and broadcasts the change so other
  // surfaces stay in sync.
  flushOnUnmountRef.current = (): void => {
    const snapshot = pendingSnapshotRef.current
    pendingSnapshotRef.current = null
    if (!snapshot || !hasValidPort(snapshot)) return
    const previous = inFlight.current
    const persist = async (): Promise<AppSettingsV1> => {
      if (previous) await previous
      const expandedSnapshot = expandSettingsHomePathsForUse(snapshot, settingsHomeDir, settingsPlatform)
      const expandedBase = expandSettingsHomePathsForUse(
        persistedSettingsRef.current ?? snapshot, settingsHomeDir, settingsPlatform
      )
      const patch = diffSettingsPatch(expandedBase, expandedSnapshot)
      if (isRemoteWeb()) delete patch.locale
      return rendererRuntimeClient.setSettings(patch)
    }
    void persist()
      .then((saved) => {
        const next = coerceRendererSettings(saved)
        persistedSettingsRef.current = next
        emitRendererSettingsChanged(next)
        // App-wide effects the normal save path runs, so a last-moment locale or
        // UI-token edit still takes effect immediately rather than on next start.
        void applyI18n(readRemoteLocaleOverride() ?? next.locale)
        void reloadUiSettings()
      })
      .catch((e) => {
        const message = e instanceof Error ? e.message : String(e)
        void window.kunGui?.logError?.('settings', 'Failed to flush settings on unmount', { message }).catch(
          () => undefined
        )
      })
  }

  const goBack = (): void => {
    void (async () => {
      await flushPendingSave()
      await reloadUiSettings()
      closeSettings()
    })()
  }

  const openOnboardingPreview = (): void => {
    void (async () => {
      await flushPendingSave()
      openInitialSetup('preview')
    })()
  }
  return { scheduleSave, flushPendingSave, goBack, openOnboardingPreview }
}
