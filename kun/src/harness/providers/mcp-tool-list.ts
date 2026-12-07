import { projectAnthropicToolInputSchema } from '../../adapters/model/anthropic-tool-schema-projection.js'
import { providerModule } from './registry.js'
import type { AcpMcpListedTool, AcpMcpWireTool } from './provider-module.js'

export type BridgedMcpToolInput = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  providerId?: string
  providerKind?: string
}

const DEFAULT_EMPTY_SCHEMA: Record<string, unknown> = { type: 'object', properties: {} }

/**
 * Project Kun's bridged tool catalog into the exact wire `tools/list` response
 * served by `/mcp/kun` for a given ACP harness. Shared by the MCP route and
 * ACP preflight gates so availability checks never diverge from wire delivery.
 */
export function projectKunToolsMcpList(
  tools: readonly BridgedMcpToolInput[],
  harnessId: string
): { tools: AcpMcpWireTool[] } {
  const acp = providerModule(harnessId)?.acp
  const project = acp?.projectToolInputSchema ?? ((schema: Record<string, unknown>) => schema)
  const projected: AcpMcpListedTool[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    // Downstream gateways (Anthropic-format) reject top-level oneOf/anyOf/allOf.
    inputSchema: project(projectAnthropicToolInputSchema(tool.inputSchema ?? DEFAULT_EMPTY_SCHEMA)),
    ...(tool.providerId ? { providerId: tool.providerId } : {}),
    ...(tool.providerKind ? { providerKind: tool.providerKind } : {})
  }))
  if (acp?.selectMcpToolList) {
    return { tools: [...acp.selectMcpToolList(projected)] }
  }
  const metas = acp?.mcpToolListMeta?.(projected)
  return {
    tools: projected.map((tool, index) => {
      const meta = metas?.[index]
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(meta ? { _meta: meta } : {})
      }
    })
  }
}
