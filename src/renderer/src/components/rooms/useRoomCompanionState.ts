import { useCallback, useEffect, useState } from 'react'
import { agentPath } from './agent-client'
import { listRoomApps } from './room-apps-client'
import { roomsRequest } from './rooms-client'
import type { InlineMemoryCandidateEntry } from './RoomInlineMemoryBar'

export function emitAgentMemoryUpdated(agentId: string): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new CustomEvent('kun-agent-memory-updated', { detail: { agentId } }))
}

export function useRoomCompanionState({
  roomId,
  agentId,
  enabled,
  appsEnabled,
  refreshKey
}: {
  roomId?: string
  agentId?: string
  enabled: boolean
  appsEnabled: boolean
  refreshKey: string
}): {
  candidates: InlineMemoryCandidateEntry[]
  memoryCount: number
  appsStatus: { connected: number; needsAuth: number } | undefined
  refreshMemory: () => void
  refreshApps: () => void
} {
  const [candidates, setCandidates] = useState<InlineMemoryCandidateEntry[]>([])
  const [memoryCount, setMemoryCount] = useState(0)
  const [appsStatus, setAppsStatus] = useState<{ connected: number; needsAuth: number } | undefined>()
  const [memoryNonce, setMemoryNonce] = useState(0)
  const [appsNonce, setAppsNonce] = useState(0)

  const refreshMemory = useCallback(() => setMemoryNonce((n) => n + 1), [])
  const refreshApps = useCallback(() => setAppsNonce((n) => n + 1), [])

  useEffect(() => {
    if (!enabled || !agentId) {
      setCandidates([])
      setMemoryCount(0)
      return undefined
    }
    let cancelled = false
    void roomsRequest<{ candidates?: InlineMemoryCandidateEntry[] }>(`${agentPath(agentId)}/memory-candidates`)
      .then((res) => { if (!cancelled) setCandidates(res.candidates ?? []) })
      .catch(() => { if (!cancelled) setCandidates([]) })
    void roomsRequest<{ memories?: unknown[]; available?: boolean }>(`${agentPath(agentId)}/memories?limit=20&include_deleted=false`)
      .then((res) => { if (!cancelled) setMemoryCount(res.memories?.length ?? 0) })
      .catch(() => { if (!cancelled) setMemoryCount(0) })
    return () => { cancelled = true }
  }, [agentId, enabled, roomId, refreshKey, memoryNonce])

  useEffect(() => {
    if (!enabled || !agentId || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string }>).detail
      if (!detail?.agentId || detail.agentId === agentId) refreshMemory()
    }
    window.addEventListener('kun-agent-memory-updated', onUpdated)
    return () => window.removeEventListener('kun-agent-memory-updated', onUpdated)
  }, [agentId, enabled, refreshMemory])

  useEffect(() => {
    if (!appsEnabled || !roomId) {
      setAppsStatus(undefined)
      return undefined
    }
    let cancelled = false
    void listRoomApps()
      .then((inventory) => {
        if (cancelled) return
        let connected = 0
        let needsAuth = 0
        for (const server of inventory.servers) {
          const status = inventory.statuses[server.id] ?? (server.enabled ? 'not_connected' : 'disabled')
          if (status === 'connected') connected++
          else if (status === 'authorization_required') needsAuth++
        }
        setAppsStatus({ connected, needsAuth })
      })
      .catch(() => { if (!cancelled) setAppsStatus(undefined) })
    return () => { cancelled = true }
  }, [appsEnabled, roomId, appsNonce])

  return { candidates, memoryCount, appsStatus, refreshMemory, refreshApps }
}
