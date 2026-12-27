import { rendererRuntimeClient } from '../agent/runtime-client'
import type { CoreThreadSummaryJson } from '../agent/kun-contract'
import type { CoreTurnJson } from '../agent/kun-contract-runtime'
import { chatBlockFromItem, mergeChatBlocks } from '../agent/kun-mapper'
import type { ChatBlock } from '../agent/types'

export type HistorySourceProvider = 'codex' | 'claude-code' | 'opencode'
export type HistorySession = {
  sourceKind?: 'sqlite' | 'legacy' | 'export'
  sessionId: string; path: string; title: string; workspace: string; updatedAt: string; archived: boolean
}
export type HistoryReference = {
  provider?: HistorySourceProvider
  id: string; sessionId: string; title: string; workspace: string; cutoffTurnId: string
  source?: { kind: 'sqlite' | 'legacy' | 'export'; path: string; sessionId: string }
  files: Array<{ path: string }>; warnings: string[]
}
export type HistoryPage = {
  turns: CoreTurnJson[]; nextCursor?: string; hasMore: boolean; itemBytes?: number
  status: 'available' | 'missing' | 'changed' | 'partial' | 'disabled'; warnings: string[]
  content?: { itemId: string; field: 'text' | 'arguments' | 'output'; text: string; offset: number; nextOffset?: number; totalChars: number }
}
export type HistoryCutoff = { turnId: string; createdAt: string; label: string; workspace?: string; version?: string }
export type HistoryPreview = {
  session: HistorySession
  previewId?: string
  cutoffTotal?: number
  cutoffStart?: number
  cutoffs: HistoryCutoff[]
  warnings: string[]
  page: HistoryPage
}
export type ReferenceBranchInput = {
  sourceProvider?: HistorySourceProvider
  sourceKind?: 'sqlite' | 'legacy' | 'export'
  sessionId?: string
  path?: string; referenceId?: string; cutoffTurnId?: string; cutoffVersion?: string; workspace?: string
  model?: string; providerId?: string; idempotencyKey: string
}

export async function historyRequest<T>(path: string, body?: unknown, signal?: AbortSignal, priority?: 'background' | 'foreground'): Promise<T> {
  const response = await rendererRuntimeClient.runtimeRequest(
    path, body === undefined ? 'GET' : 'POST',
    body === undefined ? undefined : JSON.stringify(body), { signal, priority }
  )
  let result: any
  try { result = JSON.parse(response.body) } catch { result = null }
  if (!response.ok) throw Object.assign(new Error(result?.message || result?.error?.message || `HTTP ${response.status}`), {
    code: result?.code ?? result?.error?.code, status: response.status
  })
  if (!result) throw new Error('Invalid history response')
  return result as T
}

export function createReferenceBranch(input: ReferenceBranchInput): Promise<{
  thread: CoreThreadSummaryJson; reference: HistoryReference
}> {
  return historyRequest('/v1/threads/reference-branches', input)
}

/** Rebind a freshly-branched thread onto the selected harness. */
export async function updateThreadHarness(threadId: string, harnessId: string): Promise<void> {
  const response = await rendererRuntimeClient.runtimeRequest(
    `/v1/threads/${encodeURIComponent(threadId)}`, 'PATCH', JSON.stringify({ harnessId })
  )
  if (!response.ok) {
    let message = `HTTP ${response.status}`
    try { message = JSON.parse(response.body)?.message ?? message } catch { /* keep status */ }
    throw new Error(message)
  }
}

export function historyBlocks(turn: CoreTurnJson): ChatBlock[] {
  return mergeChatBlocks((turn.items ?? []).map((item) => chatBlockFromItem(item))
    .filter((block): block is ChatBlock => block !== null))
}

export function isSourceHistoryTurn(turn: { turnId?: string }): boolean {
  return /^(codex|claude-code|opencode):/u.test(turn.turnId ?? '') === true
}
