import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_EAGER_MAX_BYTES,
  ANTIGRAVITY_MAX_EAGER_TOOLS,
  estimateAntigravityMcpToolBytes,
  selectAntigravityMcpToolList,
  selectAntigravityMcpToolListMeta
} from './antigravity-mcp-eager.js'
import type { AcpMcpListedTool } from './provider-module.js'

function tool(
  name: string,
  opts: { description?: string; providerKind?: string; providerId?: string; inputSchema?: Record<string, unknown> } = {}
): AcpMcpListedTool {
  return {
    name,
    description: opts.description ?? `Tool ${name}`,
    inputSchema: opts.inputSchema ?? { type: 'object', properties: {} },
    ...(opts.providerKind ? { providerKind: opts.providerKind } : {}),
    ...(opts.providerId ? { providerId: opts.providerId } : {})
  }
}

describe('selectAntigravityMcpToolList', () => {
  it('filters external MCP tools out of the wire list while keeping design_open, Kun canvas, and MCP gateway tools within budget', () => {
    const externalTools = Array.from({ length: 80 }, (_, idx) =>
      tool(`mcp_playwright_action_${idx}`, {
        providerKind: 'mcp',
        providerId: 'mcp:playwright',
        description: 'x'.repeat(400)
      })
    )
    const kunCanvasCreate = tool('mcp_kun_canvas_canvas_create', {
      providerKind: 'mcp',
      providerId: 'mcp:kun_canvas',
      description: 'Create an editable Kun canvas'
    })
    const oversizedBuiltin = tool('browser_use', {
      providerKind: 'built-in',
      description: 'b'.repeat(9_000)
    })
    const designOpen = tool('design_open', {
      providerKind: 'built-in',
      description: 'd'.repeat(3_400)
    })
    const designComponent = tool('design_component', {
      providerKind: 'built-in',
      description: 'c'.repeat(2_200)
    })
    const mcpCall = tool('mcp_call', {
      providerKind: 'mcp',
      providerId: 'mcp:search',
      description: 'Call a connected MCP tool'
    })
    const smallSecondary = Array.from({ length: 40 }, (_, idx) =>
      tool(`notes_helper_${idx}`, {
        providerKind: 'built-in',
        description: 'n'.repeat(1_500)
      })
    )

    const catalog = [
      ...externalTools,
      kunCanvasCreate,
      oversizedBuiltin,
      ...smallSecondary,
      mcpCall,
      designComponent,
      designOpen
    ]
    const wire = selectAntigravityMcpToolList(catalog)
    const names = wire.map((entry) => entry.name)
    const totalBytes = wire.reduce((sum, entry) => sum + estimateAntigravityMcpToolBytes(entry), 0)

    expect(names).toContain('design_open')
    expect(names).toContain('design_component')
    expect(names).toContain('mcp_kun_canvas_canvas_create')
    expect(names).toContain('mcp_call')
    expect(names.some((name) => name.startsWith('mcp_playwright_'))).toBe(false)
    expect(wire.every((entry) => entry._meta?.['antigravity/alwaysLoad'] === true)).toBe(true)
    expect(wire.length).toBeLessThanOrEqual(ANTIGRAVITY_MAX_EAGER_TOOLS)
    expect(totalBytes).toBeLessThanOrEqual(ANTIGRAVITY_EAGER_MAX_BYTES)
    // Canonical catalog order is preserved for prompt-cache stability.
    expect(names.indexOf('mcp_kun_canvas_canvas_create')).toBeLessThan(names.indexOf('mcp_call'))
    expect(names.indexOf('mcp_call')).toBeLessThan(names.indexOf('design_component'))
    expect(names.indexOf('design_component')).toBeLessThan(names.indexOf('design_open'))
  })

  it('drops tools whose names exceed Gemini 64-char limit after mcp_kun-tools_ prefixing', () => {
    const longName = 'tool_name_exceeding_fifty_characters_for_gemini_limit'
    const catalog = [tool('design_open'), tool(longName)]
    const wire = selectAntigravityMcpToolList(catalog)
    expect(wire.map((entry) => entry.name)).toEqual(['design_open'])
    expect(wire[0]?._meta).toEqual({ 'antigravity/alwaysLoad': true })
  })
})

describe('selectAntigravityMcpToolListMeta', () => {
  it('prioritizes design_open and core GUI/MCP gateway tools over external MCP tools and enforces the byte budget', () => {
    const externalTools = Array.from({ length: 80 }, (_, idx) =>
      tool(`mcp_playwright_action_${idx}`, {
        providerKind: 'mcp',
        providerId: 'mcp:playwright',
        description: 'x'.repeat(400)
      })
    )
    const oversizedBuiltin = tool('browser_use', {
      providerKind: 'built-in',
      description: 'b'.repeat(9_000)
    })
    const designOpen = tool('design_open', {
      providerKind: 'built-in',
      description: 'd'.repeat(3_400)
    })
    const mcpCall = tool('mcp_call', {
      providerKind: 'mcp',
      providerId: 'mcp:search',
      description: 'Call a connected MCP tool'
    })
    const smallSecondary = Array.from({ length: 40 }, (_, idx) =>
      tool(`notes_helper_${idx}`, {
        providerKind: 'built-in',
        description: 'n'.repeat(1_500)
      })
    )

    const catalog = [...externalTools, oversizedBuiltin, ...smallSecondary, mcpCall, designOpen]
    const metas = selectAntigravityMcpToolListMeta(catalog)

    const eagerNames = catalog.filter((_, index) => metas[index]?.['antigravity/alwaysLoad'] === true).map((entry) => entry.name)
    const eagerBytes = catalog
      .filter((_, index) => metas[index]?.['antigravity/alwaysLoad'] === true)
      .reduce((sum, entry) => sum + estimateAntigravityMcpToolBytes(entry), 0)

    expect(eagerNames).toContain('design_open')
    expect(eagerNames).toContain('mcp_call')
    expect(eagerNames.some((name) => name.startsWith('mcp_playwright_'))).toBe(false)
    expect(eagerBytes).toBeLessThanOrEqual(ANTIGRAVITY_EAGER_MAX_BYTES)
    expect(metas.some((entry) => entry === undefined)).toBe(true)
  })

  it('skips tools whose names exceed Gemini 64-char limit after mcp_kun-tools_ prefixing', () => {
    const longName = 'tool_name_exceeding_fifty_characters_for_gemini_limit'
    const catalog = [tool('design_open'), tool(longName)]
    const metas = selectAntigravityMcpToolListMeta(catalog)
    expect(metas[0]).toEqual({ 'antigravity/alwaysLoad': true })
    expect(metas[1]).toBeUndefined()
  })

  it('respects custom maxBytes and maxTools limits while prioritizing Tier 0 over Tier 2', () => {
    const catalog = [
      tool('custom_filler_a', { description: 'a'.repeat(500) }),
      tool('custom_filler_b', { description: 'b'.repeat(500) }),
      tool('design_open', { description: 'd'.repeat(500) }),
      tool('report_open', { description: 'r'.repeat(500) })
    ]
    const budget = estimateAntigravityMcpToolBytes(catalog[2]!) + estimateAntigravityMcpToolBytes(catalog[3]!)
    const metas = selectAntigravityMcpToolListMeta(catalog, { maxBytes: budget, maxTools: 2 })
    expect(metas[0]).toBeUndefined()
    expect(metas[1]).toBeUndefined()
    expect(metas[2]).toEqual({ 'antigravity/alwaysLoad': true })
    expect(metas[3]).toEqual({ 'antigravity/alwaysLoad': true })
  })
})
