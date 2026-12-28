import { create } from 'zustand'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'

const key = 'kun.work.reader.v1'
export const minReadSize = 14
export const maxReadSize = 28

type Preferences = { font: 'sans' | 'serif'; size: number; soft: boolean }

function normalize(value: Partial<Preferences> | null): Preferences {
  const size = value?.size
  return {
    font: value?.font === 'serif' ? 'serif' : 'sans',
    size: typeof size === 'number' && Number.isFinite(size)
      ? Math.min(maxReadSize, Math.max(minReadSize, Math.round(size))) : 18,
    soft: value?.soft === true
  }
}

export function readWorkReadPreferences(): Preferences {
  try {
    return normalize(JSON.parse(readBrowserStorageItem(key) ?? 'null'))
  } catch {
    return normalize(null)
  }
}

// Shared by split readers and the immersive toolbar, never the editing surface.
export const useWorkReadPreferences = create<{
  preferences: Preferences
  update: (patch: Partial<Preferences>) => void
}>((set, get) => ({
  preferences: readWorkReadPreferences(),
  update: (patch) => {
    const preferences = normalize({ ...get().preferences, ...patch })
    set({ preferences })
    writeBrowserStorageItem(key, JSON.stringify(preferences))
  }
}))
