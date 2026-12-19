import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { AppSettingsV1 } from '@shared/app-settings'
import type { KundiveSelection } from '@shared/kundive'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { localKundivePlatform } from './platform'

type Snapshot = AppSettingsV1 | null

// The panel has already persisted these three fields. Replacing the entire form
// (or emitting the full settings event) would also discard unrelated edits.
function withSelection(settings: AppSettingsV1, selection: KundiveSelection): AppSettingsV1 {
  const { agents } = settings
  const { kun } = agents
  const { lab } = kun
  const kundive = { ...lab.kundive, ...selection }
  return { ...settings, agents: { ...agents, kun: { ...kun, lab: { ...lab, kundive } } } }
}

export function useKundiveSettingsSync(
  persisted: RefObject<Snapshot>, pending: RefObject<Snapshot>, draftVersion: RefObject<number>,
  setForm: Dispatch<SetStateAction<Snapshot>>
) {
  const last = useRef<{ selection: KundiveSelection; version: number } | null>(null)
  useEffect(() => {
    if (!localKundivePlatform()) return
    return window.kundiveLauncher?.onSelection(selection => {
      last.current = { selection, version: draftVersion.current }
      rendererRuntimeClient.invalidateSettings()
      if (persisted.current) persisted.current = withSelection(persisted.current, selection)
      if (pending.current) pending.current = withSelection(pending.current, selection)
      setForm(current => current && withSelection(current, selection))
    })
  }, [persisted, pending, draftVersion, setForm])

  // A debounce timer, initial read or queued save may still hold the pre-event
  // snapshot. A *later* explicit edit in Labs must be allowed to win normally.
  return useCallback((settings: AppSettingsV1, version: number) => {
    const event = last.current
    return event && version <= event.version ? withSelection(settings, event.selection) : settings
  }, [])
}
