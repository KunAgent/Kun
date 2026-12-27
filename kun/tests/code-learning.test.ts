import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createVerifyChangesLocalTool } from '../src/adapters/tool/builtin-verify-tool.js'
import { createWriteLocalTool } from '../src/adapters/tool/builtin-file-tools.js'
import { CapabilityRegistry } from '../src/adapters/tool/capability-registry.js'
import { buildGenUiToolProvider } from '../src/adapters/tool/gen-ui-tool-provider.js'
import { LocalToolHost } from '../src/adapters/tool/local-tool-host.js'
import { buildPptDeckTools } from '../src/adapters/tool/ppt-deck-tools.js'
import { toolGroupProvider } from '../src/adapters/tool/tool-group-provider.js'
import { GenUiStore } from '../src/gen-ui/gen-ui-store.js'
import { createKunToolBridgeHost } from '../src/harness/kun-tool-bridge-host.js'
import { makeUserItem } from '../src/domain/item.js'
import { COMPACTION_SYSTEM_PROMPT } from '../src/loop/compaction-summary.js'
import { ContextCompactor } from '../src/loop/context-compactor.js'
import { estimateModelRequestInputTokens } from '../src/loop/model-request-estimator.js'
import { GROUP_LOADER } from '../src/loop/tool-groups.js'
import type { ModelRequest, ModelStreamChunk } from '../src/ports/model-client.js'
import { bootstrapThread, makeHarness } from './loop-test-harness.js'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'kun-code-chat-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const code = { guiCodeLearning: true, sandboxMode: 'danger-full-access', prompt: '为什么二分查找每次能排除一半？', clientSurface: 'gui', agentSurface: 'code', mode: 'agent' } as const
const fix = { ...code, prompt: '修复搜索框快速输入时旧结果覆盖新结果的问题' }
const edit = { toolName: 'edit', arguments: {} }
const verify = { toolName: 'verify_changes', arguments: {} }
const demo = { toolName: 'render_widget', arguments: { title: '二分查找', html: '<input type="range">' } }
function fixture({ grouped = false, maxSteps, verification = 'passed', checked = ['src/search.ts'],
  interim = false, realVerify = false, maxInputTokens, softThreshold = 96_000, maxOutputTokens = 2048,
  contextWindowTokens = 128_000
}: {
  grouped?: boolean; maxSteps?: number; verification?: string; checked?: string[]; interim?: boolean; realVerify?: boolean
  maxInputTokens?: number; softThreshold?: number; maxOutputTokens?: number; contextWindowTokens?: number
} = {}) {
  const store = new GenUiStore(root)
  const registry = new CapabilityRegistry([
    ...buildGenUiToolProvider(() => store),
    { id: 'mock-tools', kind: 'built-in', enabled: true, available: true, tools: [
      { ...createWriteLocalTool(), policy: 'auto' },
      LocalToolHost.defineTool({ name: 'edit', toolKind: 'file_change', description: 'edit', policy: 'auto',
        inputSchema: { type: 'object', properties: {} }, execute: async () => ({ output: { path: 'src/search.ts', changed: true } }) }),
      realVerify ? { ...createVerifyChangesLocalTool(), policy: 'auto' }
        : LocalToolHost.defineTool({ name: 'verify_changes', toolKind: 'command_execution', description: 'check', policy: 'auto',
        inputSchema: { type: 'object', properties: {} }, execute: async () => ({ isError: verification === 'failed',
          output: { status: verification, checks: [{ exitCode: verification === 'passed' ? 0 : 1 }], changed_files: checked, checked_files: checked } }) })
    ] },
    ...(grouped ? [toolGroupProvider(), {
      id: 'ppt-deck', kind: 'built-in' as const, enabled: true, available: true, tools: buildPptDeckTools()
    }] : [])
  ])
  const requests: ModelRequest[] = []
  type Call = { toolName: string; arguments: Record<string, unknown> }
  const calls: Array<Call | Call[]> = []
  const h = makeHarness({
    provider: 'fixture', model: 'fake',
    async *stream(request): AsyncIterable<ModelStreamChunk> {
      requests.push(request)
      if (request.systemPrompt === COMPACTION_SYSTEM_PROMPT) {
        yield { kind: 'assistant_text_delta', text: 'Search ordering fix verified.' }
        yield { kind: 'completed', stopReason: 'stop' }
        return
      }
      const call = calls.shift()
      if (call) {
        if (interim && call === demo) yield { kind: 'assistant_text_delta', text: '我接下来处理第二处问题。' }
        const batch = Array.isArray(call) ? call : [call]
        for (const [index, tool] of batch.entries()) {
          yield { kind: 'tool_call_complete', callId: `call_${requests.length}_${index}`, ...tool }
        }
        yield { kind: 'completed', stopReason: 'tool_calls' }
      } else {
        yield { kind: 'assistant_text_delta', text: '答复正文。' }
        yield { kind: 'completed', stopReason: 'stop' }
      }
    }
  }, {
    toolHost: new LocalToolHost({ registry }),
    ...(maxSteps === undefined ? {} : { turnLimits: { maxSteps } }),
    compactor: new ContextCompactor({ softThreshold, hardThreshold: Math.floor(contextWindowTokens * 0.85) }),
    contextCompaction: { summaryMode: 'model', summaryInputMaxBytes: 96 * 1024 },
    modelCapabilities: id => ({ id, inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'],
      supportsToolCalling: true, contextWindowTokens, maxInputTokens, maxOutputTokens })
  })
  return { h, registry, requests, calls }
}

async function setupTypecheck(workspace: string) {
  execFileSync('git', ['init', '-q'], { cwd: workspace })
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
  const script = `node "${tsc}" --noEmit --skipLibCheck`
  await writeFile(join(workspace, 'package.json'), JSON.stringify({ scripts: { typecheck: script, 'typecheck:focused': script } }))
}

function context(request: ModelRequest) {
  return [...(request.contextInstructions ?? []), ...request.history.filter(item => item.kind === 'model_context')
    .map(item => item.text)].join('\n')
}
const cue = 'one short sentence'
const countdown = /Reserve the last response|last available response|responses remain/

describe('Code conversation delivery', () => {
  it.each([true, false])('can format a direct Code insight without a tool or second request (enabled: %s)', async guiCodeLearning => {
    const { h, requests } = fixture()
    await bootstrapThread(h, { request: { ...code, guiCodeLearning } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(1)
    expect(requests[0].contextInstructions?.some(line => line.includes('💡')) ?? false).toBe(guiCodeLearning)
    expect(requests[0].requiredToolName).toBeUndefined()
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.some(item => item.kind === 'tool_call')).toBe(false)
    expect(items.some(item => item.kind === 'model_context' && item.text.includes('💡'))).toBe(false)
    expect(items).toContainEqual(expect.objectContaining({ kind: 'assistant_text', text: '答复正文。' }))
  })

  it('drops direct-answer formatting rather than compressing an ordinary question', async () => {
    const run = async (guiCodeLearning: boolean, maxInputTokens?: number) => {
      const { h, requests } = fixture({ maxInputTokens })
      await bootstrapThread(h, { request: { ...code, guiCodeLearning } })
      expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
      expect(requests).toHaveLength(1)
      return requests[0]
    }
    const base = await run(false)
    const nearLimit = await run(true, estimateModelRequestInputTokens(base) + 1)
    expect(nearLimit.contextInstructions).toEqual(base.contextInstructions)
    expect(nearLimit.tools).toEqual(base.tools)
    expect(nearLimit.maxTokens).toBe(base.maxTokens)
  })

  it('keeps a three-step fix within budget and only suggests a change explanation after successful checks', async () => {
    const { h, requests, calls } = fixture({ maxSteps: 3 })
    calls.push(edit, verify)
    await bootstrapThread(h, { request: fix })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(3)
    expect(context(requests[0])).not.toMatch(/code-learning|proactively use|one short sentence/)
    expect(context(requests[1])).toContain('You changed source files')
    expect(context(requests[1])).not.toMatch(/code-learning|proactively use|one short sentence/)
    expect(requests[1].tools.map(tool => tool.name)).toContain('verify_changes')
    for (const request of requests.slice(1)) expect(request.tools.map(tool => tool.name)).toContain('render_widget')
    expect(requests[2].contextInstructions?.join(' ')).toContain(cue)
    expect(requests[2].contextInstructions?.join(' ')).toContain('💡')
    expect(context(requests[1])).not.toContain('💡')
    expect(requests[2].contextInstructions?.join(' ')).not.toMatch(/widget|load_tool_groups|quiz/)
    expect(requests[2].requiredToolName).toBeUndefined()
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.filter(item => item.kind === 'tool_result').map(item => item.toolName)).toEqual(['edit', 'verify_changes'])
    expect(items.filter(item => item.kind === 'model_context').map(item => item.text).join(' ')).not.toContain(cue)
    expect(items).toContainEqual(expect.objectContaining({ kind: 'assistant_text', text: '答复正文。' }))
  })

  it.each([{ agentSurface: 'code' }, { agentSurface: 'write' }, { clientSurface: 'api' },
    { clientSurface: 'cli' }, { clientSurface: 'tui' }] as const)('does not add a countdown on %j', async surface => {
    const { h, requests } = fixture({ maxSteps: 1 })
    await bootstrapThread(h, { request: { ...fix, guiCodeLearning: false, ...surface } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(1)
    expect(context(requests[0])).not.toMatch(countdown)
  })

  it('offers a change explanation at most once across repeated successful checks, not once per edit', async () => {
    const { h, requests, calls } = fixture()
    calls.push(edit, verify, edit, verify, edit, verify)
    await bootstrapThread(h, { request: fix })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(7)
    expect(requests.filter(r => context(r).includes(cue))).toEqual([requests[2]])
    expect(requests.slice(1).filter(r => context(r).includes('💡'))).toEqual([requests[2]])
    const snapshots = (await h.sessionStore.loadEventsSince(h.threadId, 0)).filter(e => e.kind === 'context_snapshot')
    expect(snapshots.map(e => e.estimatedInputTokens)).toEqual(requests.map(estimateModelRequestInputTokens))
  })

  it.each(['input', 'soft', 'output'] as const)('drops optional prose before it affects the %s boundary', async boundary => {
    const run = async (guiCodeLearning: boolean, options: Parameters<typeof fixture>[0]) => {
      const { h, requests, calls } = fixture(options)
      calls.push(edit, verify)
      await bootstrapThread(h, { request: { ...fix, guiCodeLearning } })
      expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
      expect(requests.map(r => r.systemPrompt)).not.toContain(COMPACTION_SYSTEM_PROMPT)
      expect(requests).toHaveLength(3)
      expect((await h.sessionStore.loadEventsSince(h.threadId, 0)).some(e => e.kind === 'compaction_completed')).toBe(false)
      return requests[2]
    }
    // Measure the ordinary answer instead of depending on a particular tool catalog's size.
    const input = estimateModelRequestInputTokens(await run(false, {}))
    const limits = boundary === 'input' ? { maxInputTokens: input + 2 }
      : boundary === 'soft' ? { softThreshold: input + 2 } : { maxOutputTokens: 108_800 }
    const off = await run(false, limits)
    const on = await run(true, limits)
    expect(on.contextInstructions).toEqual(off.contextInstructions)
    expect(on.maxTokens).toBe(off.maxTokens)
    expect(on.tools).toEqual(off.tools)
    expect(estimateModelRequestInputTokens(on)).toBe(estimateModelRequestInputTokens(off))
  })

  it.each([8192, 192_000])('does not add a summary request at the %i-token boundary', async limit => {
    const small = limit === 8192
    const run = async (guiCodeLearning: boolean, padding = 0) => {
      const workspace = await mkdtemp(join(root, 'case-'))
      const { h, requests, calls } = fixture(small
        ? { maxInputTokens: limit, realVerify: true }
        : { contextWindowTokens: 256_000, softThreshold: limit })
      if (small) {
        await setupTypecheck(workspace)
        calls.push({ toolName: 'write', arguments: { path: 'src/search.ts', content: 'export const search = 1' } })
      } else {
        for (let i = 0; i < 32; i++) {
          await h.sessionStore.appendItem(h.threadId, makeUserItem({ id: `old_${i}`, threadId: h.threadId,
            turnId: `old_turn_${i}`, text: `Earlier search log ${i}: ${'a'.repeat(23_500)}` }))
        }
        calls.push(edit)
      }
      calls.push(verify)
      await bootstrapThread(h, { workspace, request: {
        ...fix, approvalPolicy: 'auto', guiCodeLearning, prompt: fix.prompt + '界'.repeat(padding)
      } })
      expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
      expect(requests).toHaveLength(3)
      expect(requests.map(r => r.systemPrompt)).not.toContain(COMPACTION_SYSTEM_PROMPT)
      expect(context(requests[2])).not.toContain(cue)
      const items = await h.sessionStore.loadItems(h.threadId)
      expect(items).toContainEqual(expect.objectContaining({ kind: 'tool_result', toolName: 'verify_changes',
        output: expect.objectContaining({ status: 'passed', checked_files: ['src/search.ts'] }) }))
      expect(items).toContainEqual(expect.objectContaining({ kind: 'assistant_text', text: '答复正文。' }))
      return estimateModelRequestInputTokens(requests[2])
    }
    const target = limit - (small ? 8 : 20)
    let padding = target - await run(false)
    // The real compiler output and retained context can change when the prompt
    // approaches the input cap. Calibrate on the padded, learning-off request
    // too, then use identical input and the original bounds for both modes.
    if (small) padding += target - await run(false, padding)
    // Allow for variable-width elapsed times in the real compiler result.
    for (const enabled of [false, true]) {
      const estimated = await run(enabled, padding)
      expect(estimated).toBeGreaterThan(limit - 25)
      expect(estimated).toBeLessThan(limit)
    }
  }, 30_000)

  it.each([true, false])('continues a multi-file task after a check and a widget (learning: %s)', async guiCodeLearning => {
    const { h, requests, calls } = fixture({ interim: true })
    const write = (path: string) => ({ toolName: 'write', arguments: { path, content: 'export const x = 1' } })
    calls.push(write('src/search.ts'), verify, demo, write('src/second.ts'), verify)
    await bootstrapThread(h, { workspace: root, request: { ...fix, guiCodeLearning, approvalPolicy: 'auto',
      prompt: '先修改 search.ts 并验证，再修改 second.ts 并验证。' } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(await readFile(join(root, 'src/second.ts'), 'utf8')).toBe('export const x = 1')
    expect(requests).toHaveLength(6)
    expect(context(requests[2]).includes(cue)).toBe(guiCodeLearning)
    // The second check only targets the first file, so it is not evidence for both.
    expect(context(requests[5])).not.toContain(cue)
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.filter(item => item.kind === 'tool_result').map(item => item.toolName))
      .toEqual(['write', 'verify_changes', 'render_widget', 'write', 'verify_changes'])
    expect(items.filter(item => item.kind === 'assistant_text').at(-1)).toMatchObject({ text: '答复正文。' })
  })

  it.each(['edit', 'verify_changes'])('dispatches %s and the widget once each in a mixed batch', async name => {
    const { h, requests, calls } = fixture({ maxSteps: 3 })
    if (name === 'edit') calls.push([demo, edit], verify)
    else calls.push(edit, [verify, demo])
    await bootstrapThread(h, { request: fix })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(3)
    const items = await h.sessionStore.loadItems(h.threadId)
    const results = items.filter(item => item.kind === 'tool_result')
    expect(results.filter(item => !item.isError).map(item => item.toolName).sort()).toEqual(['edit', 'render_widget', 'verify_changes'])
    expect(results.find(item => item.toolName === 'render_widget')?.meta?.genUi).toBeDefined()
    for (const call of items.filter(item => item.kind === 'tool_call')) {
      expect(results.filter(item => item.callId === call.callId)).toHaveLength(1)
    }
  })

  it.each([true, false])('allows publishing a changed workspace widget in the same turn (learning: %s)', async guiCodeLearning => {
    const { h, requests, calls } = fixture({ maxSteps: 3 })
    calls.push({ toolName: 'write', arguments: { path: 'timer.html', content: '<input type="range">' } },
      { toolName: 'render_widget', arguments: { path: 'timer.html', appKey: 'timer', title: '计时器' } })
    await bootstrapThread(h, { workspace: root, request: { ...fix, guiCodeLearning, approvalPolicy: 'auto', prompt: '修改并重新发布计时器。' } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests[1].tools.map(tool => tool.name)).toContain('render_widget')
    expect(requests[2].history).toContainEqual(expect.objectContaining({ kind: 'tool_result', toolName: 'render_widget',
      meta: expect.objectContaining({ genUi: expect.objectContaining({ appKey: 'timer' }) }) }))
  })

  it('leaves ordinary tools available on the last request even with the preference off', async () => {
    const { h, requests, calls } = fixture({ maxSteps: 3 })
    calls.push(edit, verify)
    await bootstrapThread(h, { request: { ...fix, guiCodeLearning: false } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests[2].tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['edit', 'verify_changes']))
    expect(requests.map(context).join(' ')).not.toContain(cue)
  })

  it('does not spend recovery attempts or disable verification after successive presentations', async () => {
    const { h, requests, calls } = fixture({ maxSteps: 5 })
    calls.push(edit, demo, { ...demo, arguments: { ...demo.arguments, title: '延迟分布' } }, verify)
    await bootstrapThread(h, { request: fix })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests[3].tools.map(tool => tool.name)).toContain('verify_changes')
    expect(requests[4].history).toContainEqual(expect.objectContaining({ kind: 'tool_result', toolName: 'verify_changes' }))
    expect(requests.map(context).join(' ')).not.toContain('tool_loop_suppressed')
    expect((await h.sessionStore.loadItems(h.threadId)).filter(item => item.kind === 'assistant_text').at(-1))
      .toMatchObject({ text: '答复正文。' })
  })

  it.each([
    { guiCodeLearning: true, beforeCheck: true }, { guiCodeLearning: false, beforeCheck: true },
    { guiCodeLearning: true, beforeCheck: false }, { guiCodeLearning: false, beforeCheck: false }
  ])('preserves results and the hard limit without inventing an answer (learning=$guiCodeLearning, beforeCheck=$beforeCheck)', async ({ guiCodeLearning, beforeCheck }) => {
    const { h, requests, calls } = fixture({ maxSteps: 3 })
    calls.push(edit, beforeCheck ? demo : verify, beforeCheck ? verify : demo)
    await bootstrapThread(h, { request: { ...fix, guiCodeLearning } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('failed')
    expect(requests).toHaveLength(3)
    expect(requests.map(context).join(' ')).not.toMatch(countdown)
    const items = await h.sessionStore.loadItems(h.threadId)
    expect(items.some(item => item.kind === 'assistant_text')).toBe(false)
    expect(items.some(item => item.kind === 'tool_result' && item.meta?.toolCallSuppressed)).toBe(false)
    expect(items).toContainEqual(expect.objectContaining({ kind: 'tool_result', toolName: 'verify_changes',
      output: expect.objectContaining({ status: 'passed' }) }))
    if (beforeCheck) expect(requests.map(context).join(' ')).not.toContain(cue)
    // A reloaded timeline reads durable items, not just the live error event.
    expect(items.filter(item => item.kind === 'error')).toEqual([expect.objectContaining({
      code: 'turn_step_limit', severity: 'warning', message: expect.stringContaining('3 model steps')
    })])
    expect(await h.turns.getTurn(h.threadId, h.turnId)).toMatchObject({
      status: 'failed', error: expect.stringContaining('3 model steps')
    })
  })

  it('checks actual edited files, not a green unrelated file when the edit is ignored by Git', async () => {
    await setupTypecheck(root)
    await writeFile(join(root, '.git/info/exclude'), 'src/search.ts\n')
    await writeFile(join(root, 'unrelated.ts'), 'export const ok = 1')
    const { h, requests, calls } = fixture({ realVerify: true, maxSteps: 7 })
    const write = (content: string) => ({ toolName: 'write', arguments: { path: 'src/search.ts', content } })
    const broken = write('export const search: number = "broken"')
    calls.push(broken, verify, [demo, verify], [write('export const search: number = "still broken"'), verify],
      write('export const search: number = 1'), verify)
    await bootstrapThread(h, { workspace: root, request: { ...fix, approvalPolicy: 'auto' } })
    // Remove the exclusion after two attempts. The next same-batch check must
    // see the bad source and a subsequent check must see the repair.
    const originalShift = calls.shift.bind(calls)
    calls.shift = () => {
      if (calls.length === 3) execFileSync('git', ['add', '-f', 'src/search.ts'], { cwd: root })
      return originalShift()
    }
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    const results = (await h.sessionStore.loadItems(h.threadId)).filter(i => i.kind === 'tool_result')
      .filter(i => i.toolName === 'verify_changes').map(i => i.output)
    expect(results).toHaveLength(4)
    for (const out of results.slice(0, 2)) {
      expect(out).toMatchObject({ status: 'skipped', checked_files: [], changed_files: [], unchecked_files: ['src/search.ts'], checks: [] })
    }
    expect(results[2]).toMatchObject({ status: 'failed', changed_files: ['src/search.ts'] })
    expect(JSON.stringify(results[2])).toContain('TS2322')
    expect(results[3]).toMatchObject({ status: 'passed', checked_files: ['src/search.ts'] })
    expect(requests.slice(0, 6).map(context).join(' ')).not.toContain(cue)
    expect(context(requests[6])).toContain(cue)
  }, 30_000)

  it('never suggests a delivery explanation for unrelated successful checks', async () => {
    const { h, requests, calls } = fixture({ checked: ['unrelated.ts'] })
    calls.push(edit, verify)
    await bootstrapThread(h, { request: fix })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(context(requests[2])).not.toContain(cue)
    expect(context(requests[2])).toContain('does not establish')
  })

  it.each(['failed', 'skipped'])('never treats %s verification as a delivery opportunity', async verification => {
    const { h, requests, calls } = fixture({ verification })
    calls.push(edit, verify)
    await bootstrapThread(h, { request: fix })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(requests).toHaveLength(3)
    expect(requests.map(context).join(' ')).not.toMatch(/code-learning|one short sentence/)
    expect(requests[2].tools.map(t => t.name)).toContain('edit')
  })

  it('does not carry delivery hints past another edit, into a disabled turn or across requests', async () => {
    const { h, requests, calls } = fixture()
    calls.push(edit, verify, edit)
    await bootstrapThread(h, { request: fix })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(context(requests[2])).toContain(cue)
    expect(context(requests[3])).not.toContain(cue)
    const next = await h.turns.startTurn({ threadId: h.threadId, request: { ...fix, guiCodeLearning: false } })
    calls.push(edit, verify)
    expect(await h.loop.runTurn(h.threadId, next.turnId)).toBe('completed')
    expect(requests.slice(4).map(context).join(' ')).not.toMatch(/code-learning|one short sentence/)
  })

  it('allows normal group discovery for an explanation without a teaching workflow', async () => {
    const { h, requests, calls } = fixture({ grouped: true })
    calls.push({ toolName: GROUP_LOADER, arguments: { groups: ['visuals'] } }, demo)
    await bootstrapThread(h, { request: code })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(3)
    expect(requests.map(context).join(' ')).not.toMatch(/code-learning|one short sentence|proactively use/)
    expect(requests[0].tools.map(tool => tool.name)).not.toContain('render_widget')
    expect(requests[1].tools.map(tool => tool.name)).toContain('render_widget')
    expect(await h.sessionStore.loadItems(h.threadId)).toContainEqual(expect.objectContaining({ kind: 'tool_result',
      toolName: 'render_widget', meta: expect.objectContaining({ genUi: expect.objectContaining({ mode: 'inline' }) }) }))
  })

  it('does not turn a routine fix into a lesson or require any extra steps', async () => {
    const { h, requests } = fixture()
    await bootstrapThread(h, { request: { ...code, prompt: '修复交互实验页面的“考考我”按钮，不要讲课。' } })
    expect(await h.loop.runTurn(h.threadId, h.turnId)).toBe('completed')
    expect(requests).toHaveLength(1)
    expect(requests[0].requiredToolName).toBeUndefined()
    expect(context(requests[0])).not.toMatch(/code-learning|one short sentence|proactively use/)
  })

  it.each([{ agentSurface: 'write' }, { clientSurface: 'api' },
    { guiDesignCanvas: true }, { mode: 'plan' }] as const)('does not steer other workflows: %j', async overrides => {
    const { h, requests, calls } = fixture()
    calls.push(edit, verify)
    await bootstrapThread(h, { request: { ...fix, ...overrides } })
    await h.loop.runTurn(h.threadId, h.turnId)
    expect(requests.map(context).join(' ')).not.toMatch(/code-learning|one short sentence|💡/)
  })

  it('leaves the external harness tool description free of teaching directions', async () => {
    const { h, registry } = fixture()
    await bootstrapThread(h, { request: code })
    const bridge = createKunToolBridgeHost({ ...h, registry, defaultApprovalPolicy: 'auto' })
    const widget = (await bridge.listTools(h.threadId, h.turnId, { actingModelRoute: { model: 'fake' } }))
      .find(tool => tool.name === 'render_widget')
    expect(widget?.description).toContain('interactive HTML widget')
    expect(widget?.description).not.toMatch(/proactively use|cause-and-effect sentence|ask to learn/)
  })
})
