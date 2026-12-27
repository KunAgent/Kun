import { projectToolSnapshot } from '../cache/tool-catalog-fingerprint.js'
import { isAlwaysDirectMcpServer } from '../contracts/builtin-mcp.js'
import type { AgentToolProfile, ModelToolSpec } from '../ports/model-client.js'

const discoveryTools = ['mcp_search', 'mcp_describe', 'mcp_call']
const fastContextDescription = 'Read-only repository retrieval for broad or unfamiliar code paths. Batch 1-4 independent tasks, passing known hintPaths. One child uses grep, glob and read in adaptive rounds and returns compact file-and-line evidence. Verify partial results when evidencePack.partialReason is set. For a known file, symbol or simple check, use the available local inspection tools directly.'

function hasDiscovery(tools: readonly ModelToolSpec[]): boolean {
  return discoveryTools.every(name => tools.some(tool =>
    tool.name === name && tool.providerKind === 'mcp' && tool.providerId === 'mcp:search'))
}

function canDefer(tool: ModelToolSpec): boolean {
  if (tool.providerKind !== 'mcp' || !tool.providerId?.startsWith('mcp:') ||
      !/^mcp_[a-z0-9_]+$/.test(tool.name)) return false
  const server = tool.providerId.slice(4)
  // Keep the gateways themselves, host-owned canvas and workflow entry points.
  return server !== 'search' && server !== 'facade' && server !== 'gui_schedule' &&
    !isAlwaysDirectMcpServer(server)
}

/** Project the already-authorized catalog, never mutate the host's frozen schemas.
 * Keep the index independent of the user's prompt and prior tool results so the
 * same prefix can be reused across steps. A tool id also works without search. */
export function presentAgentTools(
  tools: ModelToolSpec[], live: readonly ModelToolSpec[], profile?: AgentToolProfile
): ModelToolSpec[] {
  if (!profile || !tools.length) return tools
  const threshold = profile.mcpSchemaThreshold
  const candidates = threshold && tools.length >= threshold && hasDiscovery(tools) && hasDiscovery(live)
    ? tools.filter(canDefer) : []
  const deferred = threshold && candidates.length >= threshold ? new Set(candidates) : undefined
  const direct = profile.directLookups && tools.some(t => ['read', 'grep', 'glob', 'lsp'].includes(t.name))
  if (!deferred && !direct) return tools
  return tools.filter(tool => !deferred?.has(tool)).map(tool => {
    if (direct && tool.name === 'fast_context' && tool.providerId === 'fast-context' && tool.providerKind === 'delegation') {
      return projectToolSnapshot(tool, fastContextDescription, () => ({ ...tool, description: fastContextDescription }))
    }
    if (deferred && tool.name === 'mcp_describe' && tool.providerId === 'mcp:search' && tool.providerKind === 'mcp') {
      // A frozen candidate can be revoked or replaced by a different server
      // between steps. Never advertise it via the discovery index either.
      const available = new Map(live.filter(canDefer).map(t => [t.name, t.providerId]))
      const ids = candidates.filter(t => available.get(t.name) === t.providerId).map(t => t.name).sort().join(', ')
      const index = ids && ids.length <= 4096 ? ` Available ids: ${ids}.` : ''
      const description = 'Get the full schema for a known MCP toolId, or find one with mcp_search. Use mcp_call with that toolId and matching arguments.' + index
      return projectToolSnapshot(tool, description, () => ({ ...tool, description }))
    }
    return tool
  })
}
