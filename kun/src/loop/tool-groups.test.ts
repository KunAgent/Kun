import { snapshotTool, toolCatalogDigest } from '../cache/tool-catalog-fingerprint.js'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { bootstrapThread, makeHarness } from '../../tests/loop-test-harness.js'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { LocalToolHost, defaultLocalTools } from '../adapters/tool/local-tool-host.js'
import { buildPptDeckTools } from '../adapters/tool/ppt-deck-tools.js'
import { buildOfficeCliLocalTools } from '../adapters/tool/office-cli-tool-provider.js'
import { buildChartToolProvider } from '../adapters/tool/chart-tool-provider.js'
import { buildConversationVisualizationToolProvider } from '../adapters/tool/conversation-visualization-tool-provider.js'
import { toolGroupProvider } from '../adapters/tool/tool-group-provider.js'
import { summarizeReplayEvents } from '../benchmark/replay-benchmark.js'
import { makeToolResultItem } from '../domain/item.js'
import type { ModelRequest, ModelStreamChunk } from '../ports/model-client.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import { buildToolPreferenceInstruction } from '../prompt/kun-system-prompt.js'
import { GROUP_LOADER, GROUP_PROVIDER, presentToolGroups } from './tool-groups.js'

const context: ToolHostContext = {
  clientSurface: 'gui', threadMode: 'agent', agentSurface: 'code', threadId: 't', turnId: 'u', workspace: '/tmp',
  approvalPolicy: 'auto', abortSignal: new AbortController().signal, awaitApproval: async () => 'allow'
}
const scope = { turnId: 'u', history: [], prompt: '修复登录页面的 TypeScript 报错' }
function fixture(grouped = true) {
  const run = vi.fn()
  const registry = new CapabilityRegistry([
    { id: 'builtin', kind: 'built-in', enabled: true, available: true, tools: defaultLocalTools },
    { id: 'officecli', kind: 'built-in', enabled: true, available: true, tools: buildOfficeCliLocalTools({ run }) },
    { id: 'ppt-deck', kind: 'built-in', enabled: true, available: true, tools: buildPptDeckTools() },
    ...buildChartToolProvider(() => ({ enabled: true })),
    ...buildConversationVisualizationToolProvider(() => ({ enabled: true })),
    ...(grouped ? [toolGroupProvider()] : [])
  ])
  return { run, registry, tools: registry.listTools(context) }
}

describe('on-demand host tool groups', () => {
  it('reads a real source file in two rounds without loading unrelated groups for identifiers', async () => {
    const prompt = 'Read src/loop/tool-groups.ts and check AppTheme, representation and chartreuse'
    async function replay(grouped: boolean) {
      const { registry } = fixture(grouped)
      const requests: ModelRequest[] = []
      const h = makeHarness({ provider: 'fixture', model: 'fixture', async *stream(request): AsyncIterable<ModelStreamChunk> {
        requests.push(request)
        yield { kind: 'usage', usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14,
          cacheHitRate: null, turns: 1, actualModelId: 'fixture-target', actualProviderId: 'fixture' } }
        if (requests.length === 1) {
          yield { kind: 'tool_call_complete', toolName: 'read', callId: 'read1', arguments: { path: 'src/loop/tool-groups.ts', limit: 10 } }
          yield { kind: 'completed', stopReason: 'tool_calls' }
          return
        }
        yield { kind: 'assistant_text_delta', text: 'done' }
        yield { kind: 'completed', stopReason: 'stop' }
      } }, { toolHost: new LocalToolHost({ registry }) })
      await bootstrapThread(h, { workspace: fileURLToPath(new URL('../../', import.meta.url)), request: { prompt, reasoningEffort: 'high', clientSurface: 'gui', agentSurface: 'code', mode: 'agent' } })
      expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
      expect(requests).toHaveLength(2)
      const events = h.bus.snapshotSince(h.threadId, 0).map(event => ({
        event, elapsedMs: event.seq, receivedAtMs: Date.parse(event.timestamp)
      }))
      expect(summarizeReplayEvents(events, events.length)).toMatchObject({
        usageObserved: true, totalTokens: 28, observedTargets: [{ model: 'fixture-target', providerId: 'fixture' }],
        partitionPairs: 1, partitionChanges: 0, modelRounds: 2, toolToNextRequestSampleCount: 1
      })
      expect(requests[1].promptCachePartition).toBe(requests[0].promptCachePartition)
      const result = requests[1].history.find(item => item.kind === 'tool_result' && item.callId === 'read1')
      expect(JSON.stringify(result)).toContain('export const GROUP_LOADER')
      const bytes = requests.reduce((sum, req) => sum + Buffer.byteLength(JSON.stringify(req.tools.map(({ name, description, inputSchema }) =>
        ({ type: 'function', name, description, parameters: inputSchema })))), 0)
      return { bytes, names: requests[0].tools.map(t => t.name) }
    }
    const direct = await replay(false)
    const grouped = await replay(true)
    if (process.env.KUN_BENCH === '1') console.info('two-round read: direct/grouped bytes', direct.bytes, grouped.bytes)
    expect(grouped.names).toContain(GROUP_LOADER)
    expect(grouped.names).not.toContain('ppt_export')
    expect(grouped.bytes).toBeLessThan(direct.bytes * 0.6)
  })

  it.each([
    ['修订Q1.pptx', 'ppt_export'], ['make PowerPoint slides', 'ppt_export'],
    ['visualize charts', 'visuals'], ['做一个PPT演示', 'ppt_export']
  ])('preloads requested groups for %s', (prompt, expected) => {
    const { tools } = fixture()
    const visible = presentToolGroups(tools, tools, { ...scope, prompt })
    if (expected === 'visuals') expect(visible.some(t => t.providerId === 'chart')).toBe(true)
    else expect(visible.map(t => t.name)).toContain(expected)
  })

  it('reuses a frozen discovery schema only until its live index changes', () => {
    const { tools } = fixture()
    const frozen = tools.map(snapshotTool)
    const first = presentToolGroups(frozen, tools, scope)
    const repeated = presentToolGroups(frozen, [...tools].reverse(), scope)
    expect(first.every((t, i) => t === repeated[i])).toBe(true)
    const changed = presentToolGroups(frozen, tools.filter(t => t.name !== 'office_edit'), scope)
    expect(changed.find(t => t.name === GROUP_LOADER)?.description).not.toContain('office_edit')
    expect(toolCatalogDigest(first)).not.toBe(toolCatalogDigest(changed))
  })

  it('keeps already loaded schemas in order when activating the final groups', () => {
    const { tools } = fixture()
    const first = presentToolGroups(tools, tools, scope)
    const load = (requestedGroups: string[]) => makeToolResultItem({ id: requestedGroups[0], turnId: 'u',
      threadId: 't', callId: requestedGroups[0], toolName: GROUP_LOADER, output: { requestedGroups } })
    const history = [load(['slides'])]
    const second = presentToolGroups(tools, tools, { ...scope, history })
    const last = presentToolGroups(tools, tools, { ...scope, history: [...history, load(['office', 'visuals'])] })
    expect(second.slice(0, first.length)).toEqual(first)
    expect(last.slice(0, second.length)).toEqual(second)
    expect(last).toHaveLength(tools.length)
  })

  it('uses real schemas, prunes optional instructions, and keeps code turns stable', () => {
    const { tools } = fixture()
    const full = tools.filter(t => t.name !== GROUP_LOADER)
    const code = presentToolGroups(tools, tools, scope)
    expect(code).toEqual(presentToolGroups(tools, tools, { ...scope, prompt: 'fix src/index.ts' }))
    expect(code.map(t => t.name)).toEqual(expect.arrayContaining(['read', 'grep', 'edit', 'write', GROUP_LOADER]))
    expect(code.map(t => t.name)).not.toContain('office_edit')
    expect(code.find(t => t.name === GROUP_LOADER)?.description).toContain('office_edit')
    expect(buildToolPreferenceInstruction(code)).not.toContain('write PPTD')
    const slides = presentToolGroups(tools, tools, { ...scope, prompt: '制作一份 PPT' })
    expect(slides.map(t => t.name)).toContain('ppt_export')
    expect(buildToolPreferenceInstruction(slides)).toContain('write PPTD')
    const size = (list: typeof code) => Buffer.byteLength(JSON.stringify(list.map(({ name, description, inputSchema }) =>
      ({ type: 'function', name, description, parameters: inputSchema }))))
    // Deterministic budgets, not a wall-clock threshold on a shared runner.
    // A growing direct catalog must not hide an increase in the hot path.
    expect(code.length).toBeLessThanOrEqual(14)
    expect(size(code)).toBeLessThanOrEqual(12 * 1024)
    expect(size(code)).toBeLessThanOrEqual(size(full) * 0.6)
    if (process.env.KUN_BENCH === '1') console.info('group fixture (count, bytes)', full.length, size(full), code.length, size(code))
  })

  it('cannot activate revoked or forged capabilities, or reuse requests across turns', async () => {
    const { tools, registry, run } = fixture()
    const loaded = makeToolResultItem({ id: 'result', turnId: 'u', threadId: 't', callId: 'c',
      toolName: GROUP_LOADER, output: { requestedGroups: ['office'] } })
    const live = registry.listTools({ ...context, blockedToolNames: ['office_edit'] })
    const requested = presentToolGroups(tools, live, { ...scope, history: [loaded] })
    expect(requested.some(t => t.name === 'office_inspect')).toBe(true)
    // office_inspect's own description references office_edit as a next step;
    // neither the actual schema list nor the discovery index may offer it.
    expect(requested.map(t => t.name)).not.toContain('office_edit')
    expect(requested.find(t => t.name === GROUP_LOADER)?.description).not.toContain('office_edit')
    expect(live.map(t => t.name)).not.toContain('office_edit')
    expect(() => registry.resolveTool('office_edit', { ...context, blockedToolNames: ['office_edit'] })).toThrow()
    for (const item of [{ ...loaded, turnId: 'previous' }, { ...loaded, isError: true }]) {
      expect(presentToolGroups(tools, tools, { ...scope, history: [item] })).toEqual(presentToolGroups(tools, tools, scope))
    }
    const loader = registry.resolveTool(GROUP_LOADER, context).tool
    expect((await loader.execute({ groups: ['office'], arguments: { path: '/tmp' } }, context)).isError).toBe(true)
    expect((await loader.execute({ groups: ['other'] }, context)).isError).toBe(true)
    expect(run).not.toHaveBeenCalled()
  })

  it('preserves admitted worker controls for planning, without restoring lost access', () => {
    const { tools } = fixture()
    const batch = { ...tools[0]!, name: 'worker_create_batch', providerId: 'ade-manager', providerKind: 'delegation' as const }
    const frozen = [...tools, batch]
    const planning = { ...scope, collaboration: true }
    const visible = presentToolGroups(frozen, frozen, planning)
    expect(visible).toContain(batch)
    expect(visible.some(t => t.name === 'office_edit')).toBe(false)
    const revoked = presentToolGroups(frozen, tools, planning)
    expect(revoked).not.toContain(batch)
    expect(revoked.find(t => t.name === GROUP_LOADER)?.description).not.toContain(batch.name)
  })

  it('keeps direct schemas when discovery is unavailable and does not intercept a namesake', () => {
    const { registry, tools } = fixture()
    const full = tools.filter(t => t.name !== GROUP_LOADER)
    for (const overrides of [{ blockedProviderIds: [GROUP_PROVIDER] }, { approvalPolicy: 'always' as const },
      { fastContext: true }, { guiDesignMode: true }]) {
      const live = registry.listTools({ ...context, ...overrides })
      expect(live.some(t => t.name === GROUP_LOADER)).toBe(false)
      expect(presentToolGroups(tools, live, scope)).toEqual(full)
    }
    const impostor = tools.map(t => t.name === GROUP_LOADER ? { ...t, providerId: 'other' } : t)
    expect(presentToolGroups(impostor, impostor, scope)).toBe(impostor)
    expect(presentToolGroups(tools, tools)).toEqual(full)
  })

  it.each(['high', 'kun-ultra'] as const)('round-trips discovery through Agent dispatch (%s)', async reasoningEffort => {
    const { tools, registry, run } = fixture()
    const requests: ModelRequest[] = []
    const h = makeHarness({ provider: 'fixture', model: 'fixture', async *stream(request): AsyncIterable<ModelStreamChunk> {
      requests.push(request)
      if (requests.length === 1) {
        yield { kind: 'tool_call_complete', toolName: GROUP_LOADER, callId: 'load', arguments: { groups: ['office'] } }
        yield { kind: 'completed', stopReason: 'tool_calls' }
        return
      }
      yield { kind: 'assistant_text_delta', text: 'done' }
      yield { kind: 'completed', stopReason: 'stop' }
    } }, { toolHost: new LocalToolHost({ registry }) })
    await bootstrapThread(h, { request: { prompt: scope.prompt, reasoningEffort, clientSurface: 'gui', agentSurface: 'code', mode: 'agent' } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(2)
    const events = h.bus.snapshotSince(h.threadId, 0).map(event => ({
      event, elapsedMs: event.seq, receivedAtMs: Date.parse(event.timestamp)
    }))
    const timing = summarizeReplayEvents(events, events.length)
    expect(timing).toMatchObject({ modelRounds: 2, toolCalls: 1, toolToNextRequestSampleCount: 1,
      partitionPairs: 1, partitionChanges: 1, usageObserved: false })
    expect(timing.preparationSamplesMs).toHaveLength(2)
    expect(timing.firstToolMs).toEqual(expect.any(Number))
    expect(requests[0].tools.map(t => t.name)).toContain(GROUP_LOADER)
    expect(requests[0].tools.map(t => t.name)).not.toContain('office_edit')
    expect(requests[1].tools.find(t => t.name === 'office_edit')?.inputSchema).toEqual(tools.find(t => t.name === 'office_edit')!.inputSchema)
    expect(requests[1].tools.map(t => t.name)).not.toContain('ppt_export')
    expect(run).not.toHaveBeenCalled()
  })
})
