import { CHART_TOOL_NAME } from '../../adapters/tool/chart-tool-provider.js'
import { DAILY_NOTES_TOOL_NAMES } from '../../contracts/workbench-policy.js'
import { COMPONENT_DESIGN_TOOL_NAME } from '../../adapters/tool/component-design-tool-provider.js'
import { CONVERSATION_VISUALIZATION_TOOL_NAME } from '../../adapters/tool/conversation-visualization-tool-provider.js'
import { DESIGN_OPEN_EXCALIDRAW_TOOL_NAME } from '../../adapters/tool/design-excalidraw-tool.js'
import { DESIGN_OPEN_TOOL_NAME } from '../../adapters/tool/design-open-tool.js'
import { DIAGRAM_VISUALIZATION_TOOL_NAME } from '../../adapters/tool/diagram-visualization-tool-provider.js'
import { FAST_CONTEXT_TOOL_NAME } from '../../adapters/tool/fast-context-tool-provider.js'
import { REPORT_OPEN_TOOL_NAME } from '../../adapters/tool/report-open-tool.js'
import type { AcpMcpListedTool, AcpMcpWireTool } from './provider-module.js'

/**
 * `agy acp` forces every MCP tool returned by ACP-injected `mcpServers` into
 * its eager tool pool (`ForceAllToolsEager = true`), ignoring the absence of
 * `_meta['antigravity/alwaysLoad']`, and enforces a ~60 KB eager budget by
 * packing smallest-first (`truncateItemsToFit`). Returning the full bridged
 * catalog therefore overflows the cap and silently drops large core tools
 * (`design_open`, `design_component`, `report_open`, `render_widget`,
 * `mcp_kun_canvas_canvas_create`, `office_edit`, `worker_create`, etc.) while
 * keeping tiny external MCP tools.
 *
 * Filter `tools/list` for Antigravity down to the prioritized subset that fits
 * safely below the cap (including agy's per-tool wrapper overhead). When the
 * eligible catalog overflows the budget, apply wire-only schema/description
 * compaction (canonical ToolHost validation stays untouched) so core tools like
 * `fast_context`, GUI surfaces, canvas, MCP gateway, skills, and dispatch fit
 * together without triggering agy's smallest-first truncation. External MCP
 * server tools remain reachable through Kun's `mcp_search` / `mcp_call`
 * gateway.
 */
export const ANTIGRAVITY_EAGER_MAX_BYTES = 40_000
export const ANTIGRAVITY_MAX_EAGER_TOOLS = 48
// agy wraps every bridged MCP tool with `mcp_kun-tools_`, a server-origin note,
// and an injected required `toolSummary` schema parameter (~360–450 bytes).
export const ANTIGRAVITY_TOOL_WRAPPER_OVERHEAD_BYTES = 450
// agy exposes MCP tools as `mcp_kun-tools_<name>` under Gemini's 64-char name limit.
export const ANTIGRAVITY_EAGER_TOOL_NAME = /^[a-zA-Z0-9_.:-]{1,50}$/

const WIRE_COMPACT_STRIP_KEYS = new Set([
  '$schema',
  'additionalProperties',
  'default',
  'maxItems',
  'maxLength',
  'minItems',
  'minLength',
  'pattern',
  'title'
])
const WIRE_COMPACT_TOOL_DESC_MAX_CHARS = 520
const WIRE_COMPACT_PROP_DESC_MAX_CHARS = 180

const ALWAYS_LOAD_META: Readonly<Record<string, unknown>> = Object.freeze({
  'antigravity/alwaysLoad': true
})

const PRIORITY_EAGER_TOOL_NAMES: readonly string[] = [
  // Tier 0: Fast Context repository retrieval, Kun GUI visual/design surfaces, editable Kun canvas, protocol gates, worker callbacks, MCP gateway, skills.
  FAST_CONTEXT_TOOL_NAME,
  DESIGN_OPEN_TOOL_NAME,
  COMPONENT_DESIGN_TOOL_NAME,
  DESIGN_OPEN_EXCALIDRAW_TOOL_NAME,
  REPORT_OPEN_TOOL_NAME,
  CHART_TOOL_NAME,
  'render_widget',
  DIAGRAM_VISUALIZATION_TOOL_NAME,
  CONVERSATION_VISUALIZATION_TOOL_NAME,
  'mcp_kun_canvas_canvas_create',
  'mcp_kun_canvas_canvas_apply',
  'mcp_kun_canvas_canvas_open',
  'mcp_kun_canvas_canvas_read',
  'mcp_kun_canvas_canvas_list',
  'mcp_kun_canvas_canvas_export',
  'create_plan',
  'user_input',
  'request_user_input',
  'submit_result',
  'report_progress',
  'ask_manager',
  'read_manager_context',
  'mcp_search',
  'mcp_describe',
  'mcp_call',
  'mcp_read_only_call',
  'load_skill',
  'load_skill_asset',
  'read_artifact',
  'read_thread_history',
  'read_source_history',
  // Tier 1: High-value Kun-exclusive desktop, notebook, media, office, and dispatch tools.
  ...DAILY_NOTES_TOOL_NAMES,
  'notebook_run_cells',
  'notebook_variables',
  'colab_status',
  'colab_run',
  'colab_stop',
  'generate_image',
  'office_inspect',
  'office_preview',
  'office_edit',
  'ppt_import_asset',
  'ppt_preview',
  'ppt_export',
  'git_inspect',
  'verify_changes',
  'send_im_attachment',
  'get_goal',
  'create_goal',
  'update_goal',
  'harness_list',
  'worker_create',
  'worker_status',
  'worker_read',
  'worker_send',
  'worker_verdict',
  'worker_answer',
  'worker_approve',
  'worker_stop',
  'worker_release',
  'workspace_integrate',
  'workspace_run_checks',
  'review_request',
  'worker_create_batch',
  'dispatch_intent_status',
  'dispatch_intent_cancel',
  'topic_brief_get',
  'topic_brief_update',
  'generate_video',
  'generate_music',
  'gmail_connect',
  'gmail_search',
  'gmail_read',
  'gmail_send',
  'github_connect',
  'github_list_tools',
  'github_read',
  'task_create',
  'task_get',
  'task_list',
  'task_update'
]

const PRIORITY_RANK = new Map<string, number>(
  PRIORITY_EAGER_TOOL_NAMES.map((name, rank) => [name, rank])
)

export function estimateAntigravityMcpToolBytes(tool: Pick<AcpMcpListedTool, 'name' | 'description' | 'inputSchema'>): number {
  return Buffer.byteLength(
    JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    }),
    'utf8'
  ) + ANTIGRAVITY_TOOL_WRAPPER_OVERHEAD_BYTES
}

function selectAntigravityMcpToolIndices(
  tools: readonly AcpMcpListedTool[],
  options: { maxBytes?: number; maxTools?: number } = {}
): number[] {
  const maxBytes = options.maxBytes ?? ANTIGRAVITY_EAGER_MAX_BYTES
  const maxTools = options.maxTools ?? ANTIGRAVITY_MAX_EAGER_TOOLS

  const candidates: Array<{ index: number; rank: number; bytes: number }> = []
  for (let index = 0; index < tools.length; index += 1) {
    const tool = tools[index]!
    if (!ANTIGRAVITY_EAGER_TOOL_NAME.test(tool.name)) continue
    const explicitRank = PRIORITY_RANK.get(tool.name)
    // Omit non-priority external MCP server tools (e.g. GitHub/Playwright/Schedule)
    // so agy's ForceAllToolsEager path never lets them crowd out Kun's core surfaces;
    // they stay reachable through `mcp_search` + `mcp_call`.
    if (explicitRank === undefined && tool.providerKind === 'mcp') continue
    candidates.push({
      index,
      rank: explicitRank ?? PRIORITY_EAGER_TOOL_NAMES.length + index,
      bytes: estimateAntigravityMcpToolBytes(tool)
    })
  }

  candidates.sort((left, right) => left.rank - right.rank || left.index - right.index)

  const selected: number[] = []
  let usedBytes = 0
  for (const candidate of candidates) {
    if (selected.length >= maxTools) break
    if (usedBytes + candidate.bytes > maxBytes) continue
    selected.push(candidate.index)
    usedBytes += candidate.bytes
  }

  // Keep canonical catalog order for prompt-cache stability.
  selected.sort((left, right) => left - right)
  return selected
}

function truncateWireText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const slice = text.slice(0, Math.max(1, maxChars - 1))
  const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('。'), slice.lastIndexOf(' '))
  const trimmed = boundary >= Math.floor(maxChars * 0.6)
    ? slice.slice(0, boundary + (slice[boundary] === ' ' ? 0 : 1)).trimEnd()
    : slice.trimEnd()
  return `${trimmed}…`
}

const SCHEMA_MAP_KEYS = new Set([
  '$defs',
  'definitions',
  'dependentSchemas',
  'patternProperties',
  'properties'
])

function compactWireSchemaValue(
  value: unknown,
  maxPropDescChars?: number,
  isPropertyMap = false
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => compactWireSchemaValue(entry, maxPropDescChars))
  }
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isPropertyMap) {
      // Keys here are tool argument / definition names (e.g. `title`, `pattern`, `default`), never JSON-Schema keywords.
      out[key] = compactWireSchemaValue(entry, maxPropDescChars, false)
      continue
    }
    if (WIRE_COMPACT_STRIP_KEYS.has(key)) continue
    if (key === 'description' && typeof entry === 'string' && maxPropDescChars !== undefined) {
      out[key] = truncateWireText(entry, maxPropDescChars)
      continue
    }
    out[key] = compactWireSchemaValue(entry, maxPropDescChars, SCHEMA_MAP_KEYS.has(key))
  }
  return out
}

function compactWireTool(
  tool: AcpMcpListedTool,
  mode: 'schema-only' | 'full'
): AcpMcpListedTool {
  if (mode === 'schema-only') {
    return {
      ...tool,
      inputSchema: compactWireSchemaValue(tool.inputSchema) as Record<string, unknown>
    }
  }
  return {
    ...tool,
    description: truncateWireText(tool.description, WIRE_COMPACT_TOOL_DESC_MAX_CHARS),
    inputSchema: compactWireSchemaValue(
      tool.inputSchema,
      WIRE_COMPACT_PROP_DESC_MAX_CHARS
    ) as Record<string, unknown>
  }
}

function eligibleTotalBytes(tools: readonly AcpMcpListedTool[]): number {
  let total = 0
  for (const tool of tools) {
    if (!ANTIGRAVITY_EAGER_TOOL_NAME.test(tool.name)) continue
    if (PRIORITY_RANK.get(tool.name) === undefined && tool.providerKind === 'mcp') continue
    total += estimateAntigravityMcpToolBytes(tool)
  }
  return total
}

function prepareAntigravityWireCatalog(
  tools: readonly AcpMcpListedTool[],
  maxBytes: number
): readonly AcpMcpListedTool[] {
  if (eligibleTotalBytes(tools) <= maxBytes) return tools
  const schemaSlim = tools.map((tool) => compactWireTool(tool, 'schema-only'))
  if (eligibleTotalBytes(schemaSlim) <= maxBytes) return schemaSlim
  return tools.map((tool) => compactWireTool(tool, 'full'))
}

/**
 * Return only the prioritized tools that fit inside Antigravity's eager MCP
 * budget, annotated with `antigravity/alwaysLoad: true`. Applies wire-only
 * schema/description compaction when the eligible catalog overflows `maxBytes`
 * so more core tools survive without changing canonical ToolHost validation.
 */
export function selectAntigravityMcpToolList(
  tools: readonly AcpMcpListedTool[],
  options: { maxBytes?: number; maxTools?: number } = {}
): AcpMcpWireTool[] {
  const maxBytes = options.maxBytes ?? ANTIGRAVITY_EAGER_MAX_BYTES
  const catalog = prepareAntigravityWireCatalog(tools, maxBytes)
  return selectAntigravityMcpToolIndices(catalog, options).map((index) => {
    const tool = catalog[index]!
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      _meta: { ...ALWAYS_LOAD_META }
    }
  })
}

export function selectAntigravityMcpToolListMeta(
  tools: readonly AcpMcpListedTool[],
  options: { maxBytes?: number; maxTools?: number } = {}
): Array<Record<string, unknown> | undefined> {
  const result: Array<Record<string, unknown> | undefined> = new Array(tools.length).fill(undefined)
  for (const index of selectAntigravityMcpToolIndices(tools, options)) {
    result[index] = { ...ALWAYS_LOAD_META }
  }
  return result
}
