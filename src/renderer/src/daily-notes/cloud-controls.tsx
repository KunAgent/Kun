import { clearRemovedNotebookDrafts } from './use-note-draft'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DailyCloudStatus, DailyCloudAction, DailyNotesApi } from '@shared/daily-notes'

export function useCloudNotebook(api: DailyNotesApi) {
  const [status, set] = useState<DailyCloudStatus | null>(null)
  const [error, setError] = useState('')
  const scopeVersion = useRef(0)
  const statusRequest = useRef(0)
  const refreshing = useCallback(async (dismissError = false) => {
    if (!api.cloudStatus) return
    const version = scopeVersion.current
    const request = ++statusRequest.current
    const current = () => version === scopeVersion.current && request === statusRequest.current
    try {
      const next = await api.cloudStatus()
      if (!current()) return
      clearRemovedNotebookDrafts(next.removedDraftScopes)
      set(next)
      if (dismissError) setError('')
    } catch (cause) {
      if (current()) setError(cause instanceof Error ? cause.message : 'Unable to read sync status')
    }
  }, [api])
  useEffect(() => {
    void refreshing(true)
    const unsubscribe = api.onCloudScopeChanged?.(() => {
      scopeVersion.current++
      setError('')
      set(null)
      void refreshing(true)
    })
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshing()
    }, 5000)
    return () => {
      scopeVersion.current++
      clearInterval(timer)
      unsubscribe?.()
    }
  }, [api, refreshing])
  const configuring = useRef(false)
  async function configure(action: DailyCloudAction, identity = status?.identity) {
    if (!api.configureCloud || !identity || identity !== status?.identity || configuring.current) return
    const version = scopeVersion.current
    configuring.current = true
    try {
      await api.configureCloud(action, identity)
      if (version === scopeVersion.current) await refreshing(true)
    } catch (cause) {
      if (version === scopeVersion.current) setError(cause instanceof Error ? cause.message : 'Unable to configure sync')
    } finally {
      configuring.current = false
    }
  }
  return { status, configure, error, refresh: () => refreshing(true) }
}
