import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KunConfigSchema } from '../../../kun/src/config/kun-config.js'
import { MemoryExtractionSettingsSchema } from '../../../kun/src/contracts/agent-memory-extraction.js'
import { RuntimeConfigApplyRequest } from '../../../kun/src/contracts/runtime-config.js'
import { mergeRuntimeConfigApplyOptions } from '../../../kun/src/server/runtime-factory-config.js'
import type { KunServeRuntimeOptions } from '../../../kun/src/server/runtime-factory-types.js'
import { applyKunRuntimePatch, normalizeAppSettings, resolveKunRuntimeSettings, type AppSettingsV1 } from '../../shared/app-settings'
import { settingsPatchSchema } from '../ipc/app-ipc-schemas/settings'
import { runtimeSettingsApplyMode } from '../runtime-settings-apply-mode'
import { buildManagedRuntimeHotApplyBody, syncGuiManagedKunConfig } from './kun-runtime-config-service'

const provider = { kind: 'provider', providerId: 'fixture', accountId: 'account-a', model: 'model-a' } as const
const codex = { kind: 'harness', harnessId: 'codex', model: 'model-b', serviceTier: 'priority' } as const
const claude = { kind: 'harness', harnessId: 'claude-code', model: 'model-c' } as const
// A saved harness ID is an opaque reference, not evidence that a route is executable.
const customHarness = { kind: 'harness', harnessId: 'team-agent-2', accountId: 'work', model: 'shared' } as const
const selections = [
  { mode: 'custom', primary: provider, fallback: codex },
  { mode: 'custom', primary: codex },
  { mode: 'custom', primary: { ...claude, accountId: 'named' }, fallback: provider },
  { mode: 'custom', primary: claude },
  { mode: 'custom', primary: customHarness, fallback: claude },
  { mode: 'custom', primary: provider, fallback: customHarness },
  { mode: 'custom', primary: { ...provider, sourceHarnessId: 'team-agent-2' }, fallback: codex },
  { mode: 'auto' }
]

function initialSettings() {
  return applyKunRuntimePatch(normalizeAppSettings({} as AppSettingsV1), {
    memoryEnabled: false, memoryDistillationEnabled: false
  })
}

describe('independent memory extraction settings', () => {
  it('defaults fresh desktop settings to routine memory without turning on model suggestions or overriding a saved opt-out', () => {
    const fresh = normalizeAppSettings({} as AppSettingsV1)
    expect(resolveKunRuntimeSettings(fresh)).toMatchObject({ memoryEnabled: true, memoryDistillationEnabled: false })
    expect(resolveKunRuntimeSettings(normalizeAppSettings(initialSettings()))).toMatchObject({
      memoryEnabled: false, memoryDistillationEnabled: false
    })
  })

  it('defaults missing and malformed stored routes to auto without retaining credentials', () => {
    const stored = JSON.parse(JSON.stringify(initialSettings()))
    delete stored.agents.kun.memoryExtraction
    expect(normalizeAppSettings(stored).agents.kun.memoryExtraction).toStrictEqual({ mode: 'auto' })
    stored.agents.kun.memoryExtraction = { mode: 'custom', primary: { ...provider, apiKey: 'fixture' } }
    expect(normalizeAppSettings(stored).agents.kun.memoryExtraction).toStrictEqual({ mode: 'auto' })
  })

  it.each([
    null, {}, { mode: 'auto', primary: provider }, { mode: 'custom' },
    ...['', ' ', '../team', 'team/agent', 'team:agent', 'a'.repeat(49)].map(harnessId =>
      ({ mode: 'custom', primary: { ...customHarness, harnessId } })),
    { mode: 'custom', primary: { ...customHarness, accountId: ' ' } },
    { mode: 'custom', primary: { ...customHarness, baseUrl: 'https://example.invalid' } },
    { mode: 'custom', primary: provider, fallback: { ...customHarness, apiKey: 'fixture' } },
    { mode: 'custom', primary: { ...provider, accountId: ' ' } },
    { mode: 'custom', primary: { ...provider, apiKey: 'fixture' } },
    { mode: 'custom', primary: { ...codex, accountId: 'named' } },
    { mode: 'custom', primary: { ...codex, reasoningEffort: 'off' } },
    { mode: 'custom', primary: { ...claude, serviceTier: 'priority' } },
    { mode: 'custom', primary: provider, fallback: { ...claude, accountId: 'default' } },
    { mode: 'custom', primary: provider, fallback: { ...provider, model: 'x'.repeat(513) } }
  ])('rejects invalid extraction at both IPC and runtime boundaries: %j', (memoryExtraction) => {
    expect(settingsPatchSchema.safeParse({ agents: { kun: { memoryExtraction } } }).success).toBe(false)
    expect(RuntimeConfigApplyRequest.safeParse({ capabilities: { memory: { extraction: memoryExtraction } } }).success).toBe(false)
  })

  it('preserves runtime feedback until opted in, and supports hot opt-out without resetting the ledger limits', () => {
    const initial = initialSettings()
    const config = KunConfigSchema.parse({ capabilities: { memory: { feedback: { enabled: false, maxSegmentBytes: 131072 } } } })
    let current = initial
    for (const enabled of [true, false]) {
      const patch = settingsPatchSchema.parse({ agents: { kun: { memoryFeedbackEnabled: enabled } } })
      const next = applyKunRuntimePatch(current, { memoryFeedbackEnabled: patch.agents?.kun?.memoryFeedbackEnabled })
      expect(runtimeSettingsApplyMode(current, next)).toBe('hot')
      const body = RuntimeConfigApplyRequest.parse(buildManagedRuntimeHotApplyBody(next, config))
      expect(body.capabilities?.memory?.feedback).toMatchObject({ enabled, maxSegmentBytes: 131072 })
      current = next
    }
    expect(resolveKunRuntimeSettings(initial).memoryFeedbackEnabled).toBeUndefined()
  })

  it('hot replaces the complete route in Kun options, even with Code memory off and a stale config', () => {
    let settings = initialSettings()
    let options: KunServeRuntimeOptions = {
      host: '127.0.0.1', port: 0, dataDir: '', runtimeToken: '', apiKey: '', baseUrl: '', model: 'fixture',
      approvalPolicy: 'on-request', sandboxMode: 'workspace-write', tokenEconomyMode: false, insecure: false
    }
    for (const memoryExtraction of selections) {
      const patch = settingsPatchSchema.parse({ agents: { kun: { memoryExtraction } } })
      const next = applyKunRuntimePatch(settings, { memoryExtraction: patch.agents?.kun?.memoryExtraction })
      expect(runtimeSettingsApplyMode(settings, next)).toBe('hot')
      const config = KunConfigSchema.parse({ capabilities: options.capabilities })
      const body = buildManagedRuntimeHotApplyBody(next, config)
      options = mergeRuntimeConfigApplyOptions(options, body)
      expect(options.capabilities?.memory.extraction).toStrictEqual(memoryExtraction)
      expect(options.capabilities?.memory).toMatchObject({ enabled: false, distillation: { enabled: false } })
      expect(runtimeSettingsApplyMode(next, applyKunRuntimePatch(next, { memoryExtraction: patch.agents?.kun?.memoryExtraction }))).toBe('none')
      settings = next
    }
  })

  it('round-trips settings through startup sync without reviving previous accounts or fallback', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'kun-memory-extraction-'))
    try {
      let settings = initialSettings()
      for (const memoryExtraction of selections) {
        const changed = applyKunRuntimePatch(settings, { memoryExtraction: MemoryExtractionSettingsSchema.parse(memoryExtraction) })
        settings = normalizeAppSettings(JSON.parse(JSON.stringify(changed)))
        expect(settings.agents.kun.memoryExtraction).toStrictEqual(memoryExtraction)
        await syncGuiManagedKunConfig(dataDir, resolveKunRuntimeSettings(settings), {
          appSettings: settings, mcpConfigPath: join(dataDir, 'fixture-mcp.json')
        })
        const raw = JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8'))
        expect(raw.capabilities.memory.extraction).toStrictEqual(memoryExtraction)
        expect(KunConfigSchema.parse(raw).capabilities?.memory.extraction).toStrictEqual(memoryExtraction)
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
