import { createHash } from 'node:crypto'
import type { ModelToolSpec } from '../ports/model-client.js'

export type ToolCatalogFingerprint = {
  fingerprint: string
  toolCount: number
  toolNames: string[]
  toolHashes: Record<string, string>
}

// Only snapshots we own are safe to memoize. A live provider can mutate
// any nested property without changing the schema object identity.
const snapshots = new WeakMap<ModelToolSpec, string | undefined>()

export function snapshotTool<T extends ModelToolSpec>(source: T): T {
  const tool = { ...source, inputSchema: structuredClone(source.inputSchema) }
  freezeTree(tool.inputSchema)
  Object.freeze(tool)
  snapshots.set(tool, undefined)
  return tool
}

export function isToolSnapshot(tool: ModelToolSpec): boolean {
  return snapshots.has(tool)
}

function freezeTree(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const child of Object.values(value)) freezeTree(child)
}

function canonicalTool(tool: ModelToolSpec): string {
  const saved = snapshots.get(tool)
  if (saved !== undefined) return saved
  const text = JSON.stringify({ name: tool.name, description: tool.description,
    inputSchema: canonicalizeSchema(tool.inputSchema) })
  if (snapshots.has(tool)) snapshots.set(tool, text)
  return text
}

// At most the last projection per owned first tool. A caller can replace
// elements in the array, so never key the digest on array identity alone.
const catalogDigests = new WeakMap<ModelToolSpec, { tools: ModelToolSpec[]; hash: string }>()

// The loader index and MCP description are computed from *current* admission.
// Only reuse a projection after the complete derived key matches again.
const projections = new WeakMap<ModelToolSpec, { key: string; tool: ModelToolSpec }>()
export function projectToolSnapshot(
  source: ModelToolSpec, key: string, build: () => ModelToolSpec
): ModelToolSpec {
  if (!isToolSnapshot(source)) return build()
  const cached = projections.get(source)
  if (cached?.key === key) return cached.tool
  const tool = snapshotTool(build())
  projections.set(source, { key, tool })
  return tool
}

function serializedCatalog(tools: readonly ModelToolSpec[]): string[] {
  return [...tools].sort((a, b) => a.name.localeCompare(b.name)).map(canonicalTool)
}

// This is byte-for-byte JSON.stringify(canonicalTools). Prompt partitioning
// doesn't need the individual tool hashes used by catalog drift diagnostics.
export function toolCatalogDigest(tools: readonly ModelToolSpec[]): string {
  const first = tools[0]
  const cached = first && catalogDigests.get(first)
  if (cached && cached.tools.length === tools.length && cached.tools.every((tool, i) => tool === tools[i])) {
    return cached.hash
  }
  const hash = digest(`[${serializedCatalog(tools).join(',')}]`)
  if (first && tools.every(isToolSnapshot)) catalogDigests.set(first, { tools: [...tools], hash })
  return hash
}

export function buildToolCatalogFingerprint(
  tools: readonly ModelToolSpec[]
): ToolCatalogFingerprint {
  const ordered = [...tools].sort((a, b) => a.name.localeCompare(b.name))
  const serialized = ordered.map(canonicalTool)
  return {
    fingerprint: digest(`[${serialized.join(',')}]`),
    toolCount: ordered.length,
    toolNames: ordered.map(tool => tool.name),
    toolHashes: Object.fromEntries(ordered.map((tool, i) => [tool.name, digest(serialized[i])]))
  }
}

function canonicalizeSchema(value: unknown): Record<string, unknown> {
  const canonical = canonicalize(value)
  return canonical && typeof canonical === 'object' && !Array.isArray(canonical)
    ? canonical as Record<string, unknown>
    : {}
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = canonicalize((value as Record<string, unknown>)[key])
  }
  return out
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}
