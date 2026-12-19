import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  DailyNotesDidaSyncBridge,
  DidaCompleteOAuthManualRequest,
  DidaConnectApiTokenRequest,
  DidaResolveConflictRequest,
  DidaStartOAuthRequest,
  DidaSyncConfigPatch,
  DidaSyncStatus
} from '@shared/daily-notes-dida365'

export type DidaSyncController = {
  available: boolean
  status: DidaSyncStatus | null
  busy: boolean
  error: string | null
  clearError: () => void
  refresh: () => Promise<void>
  connectApiToken: (input: Omit<DidaConnectApiTokenRequest, 'scope'>) => Promise<boolean>
  startOAuth: (input: Omit<DidaStartOAuthRequest, 'scope'>) => Promise<boolean>
  completeOAuthManual: (input: Omit<DidaCompleteOAuthManualRequest, 'scope'>) => Promise<boolean>
  cancelOAuth: () => Promise<boolean>
  updateConfig: (patch: DidaSyncConfigPatch) => Promise<boolean>
  refreshProjects: () => Promise<boolean>
  syncNow: () => Promise<boolean>
  resolveConflict: (input: Omit<DidaResolveConflictRequest, 'scope'>) => Promise<boolean>
  disconnect: () => Promise<boolean>
}

export function useDidaSync(
  bridge: DailyNotesDidaSyncBridge | undefined,
  scope: string | null
): DidaSyncController {
  const [status, setStatus] = useState<DidaSyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scopeVersionRef = useRef(0)
  const refreshSeqRef = useRef(0)
  const inFlightActionsRef = useRef(0)

  const refresh = useCallback(async () => {
    if (!bridge || !scope) return
    const scopeVersion = scopeVersionRef.current
    const seq = ++refreshSeqRef.current
    try {
      const next = await bridge.getStatus(scope)
      if (scopeVersionRef.current === scopeVersion && refreshSeqRef.current === seq) {
        setStatus(next)
      }
    } catch (cause) {
      if (scopeVersionRef.current === scopeVersion && refreshSeqRef.current === seq) {
        setError(cause instanceof Error ? cause.message : 'Unable to read Dida365 sync status')
      }
    }
  }, [bridge, scope])

  useEffect(() => {
    scopeVersionRef.current += 1
    refreshSeqRef.current += 1
    inFlightActionsRef.current = 0
    setStatus(null)
    setBusy(false)
    setError(null)
    if (!bridge || !scope) return
    void refresh()
    const off = bridge.onStatusChanged(event => {
      if (event.scope === scope) void refresh()
    })
    return () => {
      scopeVersionRef.current += 1
      off()
    }
  }, [bridge, scope, refresh])

  const runAction = useCallback(
    async (task: (activeScope: string) => Promise<DidaSyncStatus>): Promise<boolean> => {
      if (!bridge || !scope) return false
      const scopeVersion = scopeVersionRef.current
      inFlightActionsRef.current += 1
      setBusy(true)
      setError(null)
      try {
        const next = await task(scope)
        if (scopeVersionRef.current === scopeVersion) {
          refreshSeqRef.current += 1
          setStatus(next)
        }
        return true
      } catch (cause) {
        if (scopeVersionRef.current === scopeVersion) {
          setError(cause instanceof Error ? cause.message : 'Operation failed')
        }
        return false
      } finally {
        if (scopeVersionRef.current === scopeVersion) {
          inFlightActionsRef.current = Math.max(0, inFlightActionsRef.current - 1)
          if (inFlightActionsRef.current === 0) setBusy(false)
        }
      }
    },
    [bridge, scope]
  )

  return {
    available: Boolean(bridge && scope),
    status,
    busy,
    error,
    clearError: () => setError(null),
    refresh,
    connectApiToken: input => runAction(activeScope => bridge!.connectApiToken({ ...input, scope: activeScope })),
    startOAuth: input => runAction(activeScope => bridge!.startOAuth({ ...input, scope: activeScope })),
    completeOAuthManual: input =>
      runAction(activeScope => bridge!.completeOAuthManual({ ...input, scope: activeScope })),
    cancelOAuth: () => runAction(activeScope => bridge!.cancelOAuth(activeScope)),
    updateConfig: patch => runAction(activeScope => bridge!.updateConfig({ scope: activeScope, patch })),
    refreshProjects: () => runAction(activeScope => bridge!.refreshProjects(activeScope)),
    syncNow: () => runAction(activeScope => bridge!.syncNow(activeScope)),
    resolveConflict: input => runAction(activeScope => bridge!.resolveConflict({ ...input, scope: activeScope })),
    disconnect: () => runAction(activeScope => bridge!.disconnect(activeScope))
  }
}
