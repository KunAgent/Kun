import { buildToolCatalogFingerprint, snapshotTool, toolCatalogDigest, type ToolCatalogFingerprint } from '../cache/tool-catalog-fingerprint.js'
import type { ToolHost } from '../ports/tool-host.js'

export type ListedTool = Awaited<ReturnType<ToolHost['listTools']>>[number]
export type ToolCatalogSnapshot = Pick<ToolCatalogFingerprint, 'fingerprint' | 'toolNames' | 'toolHashes'>
export type ToolCatalogDrift =
  | { kind: 'none' }
  | { kind: 'additive'; previous: ToolCatalogSnapshot }
  | { kind: 'breaking'; previous: ToolCatalogSnapshot }

type FrozenTurnToolCatalog = {
  tools: ListedTool[]
  snapshot: ToolCatalogFingerprint
  lastReportedLiveFingerprint?: string
}

export class TurnToolCatalogFreezer {
  private readonly catalogs = new Map<string, FrozenTurnToolCatalog>()

  constructor(private readonly maxCatalogs = 256) {}

  resolve(threadId: string, turnId: string, liveTools: ListedTool[], scopeKey = ''): {
    tools: ListedTool[]
    snapshot: ToolCatalogFingerprint
    pendingDrift: ToolCatalogDrift
    pendingCatalog?: ToolCatalogFingerprint
  } {
    // A turn normally has one stable catalog. Deliberate policy transitions
    // such as `load_skill` can opt into a new scope so newly activated managed
    // tools remain usable without allowing an MCP/provider refresh to mutate
    // an already-advertised schema set.
    const key = JSON.stringify([threadId, turnId, scopeKey])
    const existing = this.catalogs.get(key)
    if (existing) {
      const liveFingerprint = toolCatalogDigest(liveTools)
      this.catalogs.delete(key)
      this.catalogs.set(key, existing)
      if (
        existing.snapshot.fingerprint === liveFingerprint ||
        existing.lastReportedLiveFingerprint === liveFingerprint
      ) {
        return { tools: existing.tools, snapshot: existing.snapshot, pendingDrift: { kind: 'none' } }
      }
      existing.lastReportedLiveFingerprint = liveFingerprint
      const liveCatalog = buildToolCatalogFingerprint(liveTools)
      const pendingDrift = isAdditiveToolCatalogChange(existing.snapshot, liveCatalog)
        ? { kind: 'additive' as const, previous: existing.snapshot }
        : { kind: 'breaking' as const, previous: existing.snapshot }
      return { tools: existing.tools, snapshot: existing.snapshot, pendingDrift, pendingCatalog: liveCatalog }
    }

    const tools = liveTools.map(snapshotTool)
    const snapshot = buildToolCatalogFingerprint(tools)
    this.catalogs.set(key, { tools, snapshot })
    if (this.catalogs.size > this.maxCatalogs) {
      const oldest = this.catalogs.keys().next().value
      if (oldest !== undefined) this.catalogs.delete(oldest)
    }
    return { tools, snapshot, pendingDrift: { kind: 'none' } }
  }
}

export function isAdditiveToolCatalogChange(
  previous: ToolCatalogSnapshot,
  current: ToolCatalogSnapshot
): boolean {
  let added = false
  for (const name of current.toolNames) {
    if (!previous.toolHashes[name]) added = true
  }
  if (!added) return false
  for (const name of previous.toolNames) {
    const previousHash = previous.toolHashes[name]
    const currentHash = current.toolHashes[name]
    if (!previousHash || !currentHash || previousHash !== currentHash) return false
  }
  return true
}
