import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AgentDispatchAction, AgentDispatchIntentView, AgentDispatchRecommendationEdit } from '@shared/agent-dispatch'
import { agentDispatchCache, agentDispatchClient, publishAgentDispatchIntent } from '../../agent/agent-dispatch-client'

export function useAgentDispatchIntent(intentId: string, initial?: AgentDispatchIntentView) {
  const intent = useSyncExternalStore(agentDispatchCache.subscribe,
    () => agentDispatchCache.get(intentId) ?? initial)
  // A refused action keeps its reason until the next action; reloads only own the load error.
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const refresh = useCallback(async () => {
    try { publishAgentDispatchIntent(await agentDispatchClient.get(intentId)); setLoadError('') }
    catch (cause) { setLoadError(cause instanceof Error ? cause.message : String(cause)) }
  }, [intentId])
  useEffect(() => { void refresh() }, [refresh])
  const intentState = intent?.state
  useEffect(() => {
    // Events update immediately; a bounded poll repairs missed events after a
    // reconnect without depending on the originating turn still streaming.
    if (!intentState || ['completed', 'failed', 'cancelled'].includes(intentState)) return
    const timer = setInterval(() => { void refresh() }, 3000)
    return () => clearInterval(timer)
  }, [intentState, refresh])
  const act = useCallback(async (action: AgentDispatchAction,
    changes?: { recommendation?: AgentDispatchRecommendationEdit }, startAfter = false): Promise<AgentDispatchIntentView | undefined> => {
    if (!intent || busyRef.current) return undefined
    busyRef.current = true
    setBusy(true)
    setActionError('')
    try {
      const next = await agentDispatchClient.act(intent, action, changes)
      publishAgentDispatchIntent(next)
      // Confirm only the revision returned by this edit, never a newer cached plan.
      if (startAfter && (action === 'update' || action === 'resume') &&
        (next.state === 'countdown' || next.state === 'pending_confirmation')) {
        const started = await agentDispatchClient.act(next, 'start_now')
        publishAgentDispatchIntent(started)
        return started
      }
      return next
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
      await refresh()
      return undefined
    } finally { busyRef.current = false; setBusy(false) }
  }, [intent, refresh])
  return { intent, error: actionError || loadError, loadError, busy, act, refresh }
}
