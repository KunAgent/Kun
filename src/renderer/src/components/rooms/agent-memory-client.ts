import { agentPath } from './agent-client'
import { roomsRequest } from './rooms-client'

export type MemoryImports = {
  projects: { id: string; name: string }[]
  threads: { id: string; title: string; projectId: string; updatedAt: string }[]
  imports: { id: string; projectId: string; status: string; count: number; revision: number }[]
}
export type MemoryMaintenance = {
  stopOnly?: { projectId: string }[]
  policies: { projectId: string; enabled: boolean; mode?: 'review' | 'reinforce'; lastRunAt?: string; status?: string }[]
}
export type ImportReceipt = { operationId: string; status: string; count: number }
export type MemoryImpact = { previewToken: string; affectedIds: string[]; affectedCount: number }
export type MemoryExtent = 'record_and_descendants' | 'fact_chain'
export type MemoryAction = 'forget' | 'erase'

export function codeMemoryClient(agentId: string, conversationId: string) {
  const base = agentPath(agentId)
  const query = '?conversationId=' + encodeURIComponent(conversationId)
  return {
    importsPath: (days: number) => `${base}/memory-imports${query}&days=${days}`,
    maintenancePath: `${base}/memory-maintenance${query}`,
    importThreads: (clientRequestId: string, projectId: string, threadIds: string[]) =>
      roomsRequest<ImportReceipt>(`${base}/memory-imports`, 'POST', {
        clientRequestId, conversationId, projectId, threadIds, mode: 'review'
      }),
    revoke: (clientRequestId: string, id: string, expectedRevision: number) =>
      roomsRequest(`${base}/memory-imports/${encodeURIComponent(id)}/revoke`, 'POST', {
        clientRequestId, conversationId, expectedRevision
      }),
    setMaintenance: (clientRequestId: string, projectId: string, enabled: boolean, mode?: 'review' | 'reinforce') =>
      roomsRequest(`${base}/memory-maintenance`, 'POST', { clientRequestId, conversationId, projectId, enabled, ...(mode && { mode }) })
  }
}

export function memoryImpactClient(agentId: string, memoryId: string, conversationId?: string) {
  const base = agentPath(agentId)
  const scope = conversationId ? { conversationId } : {}
  return {
    preview: (action: MemoryAction, extent: MemoryExtent) =>
      roomsRequest<MemoryImpact>(`${base}/memories/${encodeURIComponent(memoryId)}/impact-preview`, 'POST', {
        ...scope, action, extent
      }),
    confirm: (clientRequestId: string, previewToken: string) =>
      roomsRequest<{ status?: string; cleanupPending?: boolean }>(`${base}/memory-operations/confirm`, 'POST', {
        ...scope, clientRequestId, previewToken, confirmation: { memoryId, irreversible: true }
      })
  }
}
