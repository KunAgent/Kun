import { snapshotTool, toolCatalogDigest } from '../cache/tool-catalog-fingerprint.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootstrapThread, makeHarness } from '../../tests/loop-test-harness.js'
import { CompatModelClient } from '../adapters/model/compat-model-client.js'
import { MultiProviderModelClient } from '../adapters/model/multi-provider-model-client.js'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { buildMcpToolProviders } from '../adapters/tool/mcp-tool-provider.js'
import { McpCapabilityConfig } from '../contracts/capabilities.js'
import type { ModelToolSpec } from '../ports/model-client.js'
import { buildToolPreferenceInstruction } from '../prompt/kun-system-prompt.js'
import { presentAgentTools } from './agent-tool-profile.js'

const profile = { directLookups: true, mcpSchemaThreshold: 24 }
const route = { model: 'gpt-6.2-sol', turnId: 'turn' }
const config = {
  apiKey: 'fixture-key', model: route.model, baseUrl: 'https://chatgpt.com/backend-api/codex/responses',
  headers: { 'ChatGPT-Account-ID': 'fixture-account' }, endpointFormat: 'custom_endpoint' as const,
  presetSource: 'codex', authType: 'oauth' as const, codexTransport: 'http' as const
}
const mcp = (name: string, server = 'search'): ModelToolSpec => ({
  name, providerId: 'mcp:' + server, providerKind: 'mcp', description: name, inputSchema: { type: 'object' }
})
const gateways = ['mcp_search', 'mcp_describe', 'mcp_call'].map(name => mcp(name))
const candidates = Array.from({ length: 24 }, (_, i) => mcp('mcp_docs_lookup' + i, 'docs'))
const catalog = [...gateways, ...candidates]

afterEach(() => vi.unstubAllGlobals())

describe('Codex subscription tool presentation', () => {
  it('selects by the actual provider, not an endpoint or model name alone', () => {
    const subscription = new CompatModelClient(config)
    const key = new CompatModelClient({ ...config, authType: 'api-key' })
    const router = new MultiProviderModelClient({ default: key, providers: new Map([['sub', subscription]]) })
    expect(router.agentToolProfile(route)).toBeUndefined()
    expect(router.agentToolProfile({ ...route, providerId: 'sub' })).toEqual(profile)
    expect(router.agentToolProfile({ ...route, providerId: 'unknown' })).toBeUndefined()
    expect(new CompatModelClient({ ...config, fetchImpl: vi.fn() }).agentToolProfile(route)).toBeUndefined()
    expect(new CompatModelClient({ ...config, baseUrl: 'https://example.org/v1/responses' }).agentToolProfile(route)).toBeUndefined()
    expect(new CompatModelClient({ ...config, codexMcpSchemaThreshold: false }).agentToolProfile(route)?.mcpSchemaThreshold).toBe(false)
  })

  it('keeps all signatures for direct, small, non-subscription and incomplete discovery catalogs', () => {
    expect(presentAgentTools(catalog, catalog)).toBe(catalog)
    expect(presentAgentTools(catalog, catalog, { ...profile, mcpSchemaThreshold: false })).toBe(catalog)
    const small = catalog.slice(0, -1)
    expect(presentAgentTools(small, small, profile)).toBe(small)
    for (const entry of gateways) {
      const limited = catalog.filter(tool => tool !== entry)
      expect(presentAgentTools(catalog, limited, profile)).toBe(catalog)
      expect(presentAgentTools(limited, catalog, profile)).toBe(limited)
    }
    const spoofed = catalog.map(t => t.name === 'mcp_call' ? { ...t, providerId: 'mcp:other' } : t)
    expect(presentAgentTools(spoofed, spoofed, profile)).toBe(spoofed)
  })

  it('reuses only an unchanged authorized index; removes revoked or replaced MCP ids', () => {
    const frozen = catalog.map(snapshotTool)
    const before = presentAgentTools(frozen, catalog, profile)
    const repeated = presentAgentTools([...frozen], [...catalog].reverse(), profile)
    const describeTool = (list: ModelToolSpec[]) => list.find(t => t.name === 'mcp_describe')!
    expect(describeTool(before)).toBe(describeTool(repeated))
    const live = [...gateways, ...candidates.slice(2), mcp(candidates[1].name, 'replacement')]
    const revoked = presentAgentTools(frozen, live, profile)
    expect(describeTool(revoked).description).not.toMatch(/mcp_docs_lookup[01]\b/)
    expect(describeTool(revoked).description).toContain('mcp_docs_lookup2')
    expect(toolCatalogDigest(before)).not.toEqual(toolCatalogDigest(revoked))
    expect(describeTool(presentAgentTools(frozen, gateways, profile)).description).not.toContain('Available ids:')
    expect(presentAgentTools(frozen, catalog, profile)).toEqual(before)
  })

  it('preserves host workflows, frozen input, and broad retrieval instructions', () => {
    const preserved = [mcp('mcp_kun_canvas_open', 'kun_canvas'), mcp('mcp_gui_schedule_list_workflows', 'gui_schedule')]
    const fast: ModelToolSpec = { ...mcp('fast_context'), description: 'always first', providerId: 'fast-context', providerKind: 'delegation' }
    const read: ModelToolSpec = { name: 'read', description: 'Read', inputSchema: {} }
    const original = [...catalog, ...preserved, fast, read]
    const clone = structuredClone(original)
    const projected = presentAgentTools(original, original, profile)
    expect(original).toEqual(clone)
    expect(projected).toEqual(expect.arrayContaining([...preserved, read]))
    expect(projected.find(t => t.name === 'fast_context')?.description).toContain('known file')
    expect(projected.find(t => t.name === 'mcp_describe')?.description).toContain('mcp_docs_lookup0')
    expect(projected).toEqual(presentAgentTools(original, original, profile))
    expect(buildToolPreferenceInstruction(projected, profile)).toContain('first for broad')
    expect(buildToolPreferenceInstruction(original)).toContain('first tool for all')
  })

  it('reduces the real Agent request while retaining lookup, execution and blocked-server checks', async () => {
    const callTool = vi.fn(async () => ({ answer: 'found' }))
    const built = await buildMcpToolProviders(McpCapabilityConfig.parse({
      enabled: true, servers: { docs: { transport: 'streamable-http', url: 'https://docs.example.org/mcp', trustScope: 'user' } }
    }), { clientFactory: async () => ({
      callTool, close: async () => {}, listTools: async () => ({ tools: candidates.map((_, i) => ({
        name: `lookup${i}`, description: `Look up article ${i}`, inputSchema: { type: 'object',
          properties: { title: { type: 'string', description: 'The exact article title' } }, required: ['title'] }
      })) })
    }) })
    try {
      const registry = new CapabilityRegistry(built.providers)
      const toolHost = new LocalToolHost({ registry })
      const requests: Array<Array<{ name: string; description: string }>> = []
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)).tools)
        const completed = { type: 'response.completed', response: { id: 'r', status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }] } }
        return new Response(`data: ${JSON.stringify(completed)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
      }))
      for (const threshold of [false, 24] as const) {
        const h = makeHarness(new CompatModelClient({ ...config, codexMcpSchemaThreshold: threshold }), { toolHost })
        await bootstrapThread(h, { request: { prompt: 'Look up an article', model: route.model } })
        expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
      }
      const [full, compact] = requests
      const toolId = 'mcp_docs_lookup0'
      expect(full.map(t => t.name)).toContain(toolId)
      expect(compact.map(t => t.name)).not.toContain(toolId)
      expect(compact.find(t => t.name === 'mcp_describe')?.description).toContain(toolId)
      expect(compact.length).toBe(full.length - candidates.length)
      expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThan(Buffer.byteLength(JSON.stringify(full)))
      const context = { threadId: 't', turnId: 'u', workspace: '/tmp', approvalPolicy: 'auto' as const,
        abortSignal: new AbortController().signal, awaitApproval: vi.fn() }
      expect((await toolHost.listTools(context)).map(t => t.name)).toContain(toolId)
      const describe = registry.resolveTool('mcp_describe', context).tool
      const call = registry.resolveTool('mcp_call', context).tool
      const args = { toolId, arguments: { title: 'Example' } }
      expect(call.policy).toBe('on-request')
      expect(JSON.stringify((await describe.execute({ toolId }, context)).output)).toContain('The exact article title')
      expect((await call.execute(args, { ...context, blockedProviderIds: ['mcp:docs'] })).isError).toBe(true)
      expect(callTool).not.toHaveBeenCalled()
      expect((await call.execute(args, context)).output).toMatchObject({ result: { answer: 'found' } })
      expect(callTool).toHaveBeenCalledOnce()
    } finally { await built.close() }
  })
})
