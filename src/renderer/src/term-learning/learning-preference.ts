import { useSyncExternalStore } from 'react'

// This is a device preference, independent of the provider and of each project's book.
// Every re-enable starts a fresh consent period: an old queued reference cannot revive.
const key = 'kun.termLearning.v1'
const changed = 'kun:term-learning-changed'

export function learningSession(): string | null {
  try {
    if (!globalThis.localStorage) return null
    const value = localStorage.getItem(key)
    if (value === null) return 'initial'
    return value.startsWith('on:') ? value : null
  } catch {
    return null
  }
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined' || !window.addEventListener) return () => {}
  const sync = (event: StorageEvent): void => {
    if (event.key === null || event.key === key) listener()
  }
  window.addEventListener('storage', sync)
  window.addEventListener(changed, listener)
  return () => {
    window.removeEventListener('storage', sync)
    window.removeEventListener(changed, listener)
  }
}

export function useLearningSession(): string | null {
  return useSyncExternalStore(subscribe, learningSession, () => null)
}

export function persistLearningPreference(enabled: boolean): boolean {
  try {
    localStorage.setItem(key, enabled ? `on:${crypto.randomUUID()}` : 'off')
  } catch {
    return false
  }
  window.dispatchEvent(new Event(changed))
  return true
}
