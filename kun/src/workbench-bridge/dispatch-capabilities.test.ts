import { describe, expect, it, vi } from 'vitest'
import type { HarnessEnabledProfile } from '../config/kun-config-harnesses.js'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import { SubagentProfileConfig, SubagentsCapabilityConfig } from '../contracts/capabilities-core.js'
import type { HarnessStatus } from '../contracts/harness.js'
import { allSupportedStatuses } from '../contracts/harness-capabilities.js'
import { ModelConnectionSnapshotSchema } from '../contracts/model-connections.js'
import { hasWorkbenchCapabilityConstraints } from '../contracts/thread-workbench-origin.js'
import { mergeBuiltinSubagentProfiles, mergeRoomSubagentProfiles } from '../delegation/builtin-profiles.js'
import { BUILTIN_HARNESSES } from '../harness/builtin-harnesses.js'
import { HarnessCatalog } from '../harness/harness-catalog.js'
import { HarnessRouter, HarnessRuntimeMap } from '../harness/harness-router.js'
import { applyWorkbenchToolPolicy } from '../loop/workbench-turn-policy.js'
import type { DelegatedTurnRuntime } from '../runtime/delegated-turn-runtime.js'
import { confirmWorkbenchLink } from './actions.js'
import { narrowWorkbenchCapabilities } from './dispatch-capabilities.js'
import { dispatchFixture } from './dispatch-test-support.js'
import { WorkbenchHarnessService } from './harnesses.js'
import { reconcileWorkbench } from './reconcile.js'

vi.mock('../rooms/room-continuation-service.js', () => ({ enqueuePrivateContinuation: vi.fn(async () => 'queued') }))

function attachExternalHarnesses(f: Awaited<ReturnType<typeof dispatchFixture>>) {
  const enabledProfiles: HarnessEnabledProfile[] = BUILTIN_HARNESSES.flatMap((definition) =>
    definition.credentialModes.map((credentialMode) => ({ harnessId: definition.id, credentialMode,
      ...(credentialMode !== 'native-login' ? { providerId: 'p1' } : {}) })))
  const catalog = new HarnessCatalog({ custom: () => [], disabled: () => [], enabledProfiles: () => enabledProfiles })
  const statuses = new Map<string, HarnessStatus>(catalog.list().map((definition) => [definition.id, {
    harnessId: definition.id, installed: 'yes', login: 'signed-in', checkedAt: '2026-10-01T00:00:00.000Z'
  }]))
  const acpRuntime = { handlesProvider: () => true, handlesRoute: () => true, capabilities: () => undefined,
    capabilitiesV2: () => ({ statuses: allSupportedStatuses(), facts: { sandbox: 'none', usageReporting: 'exact', compactionOwner: 'harness' } }),
    runTurn: async () => 'completed' } as unknown as DelegatedTurnRuntime
  const codexRuntime = { handlesProvider: () => true, handlesRoute: () => true, capabilities: () => undefined,
    capabilitiesV2: () => ({ statuses: allSupportedStatuses(), facts: { sandbox: 'native', usageReporting: 'exact', compactionOwner: 'harness' } }),
    runTurn: async () => 'completed' } as unknown as DelegatedTurnRuntime
  const runtimes = new HarnessRuntimeMap({ acp: acpRuntime, 'codex-app-server': codexRuntime })
  const readiness = { configurationSignature: () => 'offline-fixture', prepareTurn: vi.fn(async () => undefined), releaseTurn: vi.fn() }
  const router = new HarnessRouter({ enabled: () => true, catalog, readiness, runtimes: () => runtimes.get(),
    providerKinds: () => ({ byId: { p1: 'http' }, defaultKind: 'http' }), defaultModel: () => 'test-model',
    status: (id) => statuses.get(id) })
  const snapshot = ModelConnectionSnapshotSchema.parse({ schemaVersion: 1, proxyRoutingVersion: 1, revision: 0,
    providers: [{ id: 'p1', accountId: 'account-1', name: 'API', kind: 'http', authType: 'api-key', endpointFormat: 'chat_completions',
      useProxy: false, configured: true, credentialStatus: 'ready', models: ['test-model'] }] })
  const probed = new Map<string, string[]>([['antigravity', ['gemini-4-neon']], ['codex', ['codex-test']]])
  const harnesses = new WorkbenchHarnessService({ catalog, detector: { status: async (id) => statuses.get(id)! }, runtimes, router,
    probedModels: (definition) => probed.get(definition.id), snapshot: async () => snapshot,
    defaultModel: () => ({ providerId: 'p1', model: 'test-model' }) })
  f.bridge.attach({ harnesses })
  f.deps.modelSnapshot = async () => snapshot
  return { harnesses }
}

describe('live dispatch capability restrictions', () => {
  it.each(['countdown', 'queued'] as const)('applies profile revocation while %s before the first turn', async (stage) => {
    const f = await dispatchFixture()
    Object.assign(f.thread.roomContext!, { blockedProviderIds: ['original-mcp'], blockedSkillIds: ['original-skill'] })
    await f.deps.threadStore.upsert(f.thread)
    const created = await f.create()
    if (stage === 'queued') {
      f.clock.now += 60_000
      await f.service.reconcile()
      await reconcileWorkbench(f.bridge)
      expect(f.stub.calls.created).toHaveLength(1)
      expect(f.stub.calls.enqueued).toHaveLength(0)
    }
    const identity = (await f.store.get<AgentIdentity>('agent_identity', 'agent-1'))!.value
    f.deps.profiles = () => ({ [identity.presetId]: SubagentProfileConfig.parse({
      blockedTools: ['write'], blockedMcpServers: ['newly-blocked-mcp'], blockedSkills: ['newly-blocked-skill'], skillsEnabled: false
    }) })
    f.clock.now += 60_000
    await f.start()
    const link = (await f.link(created.linkId)).value
    const target = f.stub.threads.get(link.threadId!)!
    expect(f.stub.calls.enqueued).toHaveLength(1)
    expect(target.workbenchOrigin?.capabilityCeiling).toMatchObject({
      blockedToolNames: ['write'], blockedProviderIds: ['original-mcp', 'newly-blocked-mcp'],
      blockedSkillIds: ['original-skill', 'newly-blocked-skill'], skillsEnabled: false
    })
    const execution = applyWorkbenchToolPolicy({ ...f.context(), workspace: target.workspace, threadId: target.id }, target)
    expect(execution.blockedProviderIds).toEqual(expect.arrayContaining(['mcp:newly-blocked-mcp']))
    expect(execution.blockedToolNames).toEqual(expect.arrayContaining(['write', 'load_skill', 'load_skill_asset']))
    expect(execution.allowedSkillIds).toEqual([])
    expect(execution.blockedSkillIds).toContain('newly-blocked-skill')
  })

  it('retains captured restrictions after a profile is relaxed or removed', async () => {
    const f = await dispatchFixture()
    const identity = (await f.store.get<AgentIdentity>('agent_identity', 'agent-1'))!.value
    f.deps.profiles = () => ({ [identity.presetId]: SubagentProfileConfig.parse({
      blockedMcpServers: ['restricted-mcp'], blockedSkills: ['restricted-skill'], skillsEnabled: false
    }) })
    const restricted = await narrowWorkbenchCapabilities(f.bridge, f.room.id, 'agent-member')
    f.deps.profiles = () => ({ [identity.presetId]: SubagentProfileConfig.parse({ skillsEnabled: true }) })
    expect(await narrowWorkbenchCapabilities(f.bridge, f.room.id, 'agent-member', restricted)).toEqual(restricted)
    f.deps.profiles = () => ({})
    expect(await narrowWorkbenchCapabilities(f.bridge, f.room.id, 'agent-member', restricted)).toEqual(restricted)
  })

  it('allows external Code Agents on default room built-in profiles, including switching a paused card to Antigravity', async () => {
    const f = await dispatchFixture()
    f.deps.profiles = () => mergeRoomSubagentProfiles(SubagentsCapabilityConfig.parse({}))
    attachExternalHarnesses(f)

    const listed = await f.run('list_code_harnesses', {})
    expect(listed.isError, JSON.stringify(listed.output)).not.toBe(true)
    const agents = (listed.output as { agents: Array<{ harnessId: string; available: boolean }> }).agents
    expect(agents.find((entry) => entry.harnessId === 'antigravity')?.available).toBe(true)
    expect(agents.find((entry) => entry.harnessId === 'codex')?.available).toBe(true)

    const created = await f.create()
    const initial = await f.intent(created.dispatchIntentId)
    await f.service.act(initial.intentId, { action: 'pause', expectedRevision: initial.revision, requestId: 'pause-edit' })
    const row = await f.link(created.linkId)
    await confirmWorkbenchLink(f.bridge, f.room.id, row.id, {
      expectedRevision: row.revision,
      clientRequestId: 'switch-antigravity',
      edits: {
        isolation: 'inherit',
        execution: {
          mode: 'direct',
          orchestration: 'direct',
          permission: 'full-access',
          model: { harnessId: 'antigravity', credentialMode: 'native-login', model: 'gemini-4-neon', reasoningEffort: 'high' }
        }
      }
    })
    const updatedIntent = await f.intent(created.dispatchIntentId)
    expect(updatedIntent.state).toBe('countdown')
    expect(updatedIntent.recommendation).toMatchObject({ agentId: 'antigravity', model: 'gemini-4-neon' })

    f.clock.now += 60_000
    await f.start()
    const startedLink = (await f.link(created.linkId)).value
    const target = f.stub.threads.get(startedLink.threadId!)!
    expect(hasWorkbenchCapabilityConstraints(target.workbenchOrigin?.capabilityCeiling)).toBe(false)
    expect(f.stub.calls.enqueued).toHaveLength(1)
    expect(f.stub.calls.enqueued[0].request).toMatchObject({
      harnessId: 'antigravity', credentialMode: 'native-login', model: 'gemini-4-neon', reasoningEffort: 'high'
    })
  })

  it('strips subagent-only boilerplate from room profiles without weakening delegate_task or explicit restrictions', async () => {
    const baseConfig = SubagentsCapabilityConfig.parse({})
    expect(mergeBuiltinSubagentProfiles(baseConfig).profiles.general).toMatchObject({
      skillsEnabled: false,
      blockedTools: ['delegate_task', 'generate_subagent', 'load_skill']
    })

    const roomProfiles = mergeRoomSubagentProfiles(baseConfig)
    expect(roomProfiles.general.blockedTools).toBeUndefined()
    expect(roomProfiles.general.skillsEnabled).toBeUndefined()
    expect(roomProfiles['debugging-and-error-recovery'].blockedTools).toBeUndefined()
    expect(roomProfiles['debugging-and-error-recovery'].skillsEnabled).toBeUndefined()
    expect(roomProfiles['diagram-designer'].allowedTools).toEqual(['read', 'grep', 'glob', 'ls', 'write', 'edit'])
    expect(roomProfiles['literature-researcher'].blockedTools).toEqual(['paper_report'])
    expect(roomProfiles['code-reviewer'].toolPolicy).toBe('readOnly')

    const withOverrides = mergeRoomSubagentProfiles(SubagentsCapabilityConfig.parse({
      profiles: {
        general: { blockedTools: ['write'], blockedMcpServers: ['private'], blockedSkills: ['secret'], skillsEnabled: false },
        custom: { blockedTools: ['load_skill'], skillsEnabled: false }
      }
    }))
    expect(withOverrides.general).toMatchObject({
      blockedTools: ['write'], blockedMcpServers: ['private'], blockedSkills: ['secret'], skillsEnabled: false
    })
    expect(withOverrides.custom).toMatchObject({ blockedTools: ['load_skill'], skillsEnabled: false })

    const f = await dispatchFixture()
    f.deps.profiles = () => withOverrides
    attachExternalHarnesses(f)
    const created = await f.create()
    const initial = await f.intent(created.dispatchIntentId)
    await f.service.act(initial.intentId, { action: 'pause', expectedRevision: initial.revision, requestId: 'pause-restricted' })
    const row = await f.link(created.linkId)
    await expect(confirmWorkbenchLink(f.bridge, f.room.id, row.id, {
      expectedRevision: row.revision,
      clientRequestId: 'switch-restricted-antigravity',
      edits: {
        execution: {
          mode: 'direct',
          model: { harnessId: 'antigravity', credentialMode: 'native-login', model: 'gemini-4-neon' }
        }
      }
    })).rejects.toThrow('cannot enforce')
  })

  it('blocks external Code Agents when a live Agent switches to a read-only built-in preset while pending', async () => {
    const f = await dispatchFixture()
    f.deps.profiles = () => mergeRoomSubagentProfiles(SubagentsCapabilityConfig.parse({}))
    attachExternalHarnesses(f)
    const created = await f.create()
    const initial = await f.intent(created.dispatchIntentId)
    await f.service.act(initial.intentId, { action: 'pause', expectedRevision: initial.revision, requestId: 'pause-ro' })

    const identity = (await f.store.get<AgentIdentity>('agent_identity', 'agent-1'))!
    await f.store.commit({
      requestId: 'switch-to-reviewer',
      checks: [{ kind: 'agent_identity', id: identity.id, expectedRevision: identity.revision }],
      puts: [{ kind: 'agent_identity', id: identity.id, value: { ...identity.value, presetId: 'code-reviewer' } }]
    })
    const narrowed = await narrowWorkbenchCapabilities(f.bridge, f.room.id, 'agent-member')
    expect(narrowed.allowedWritePaths).toEqual([])
    expect(hasWorkbenchCapabilityConstraints(narrowed)).toBe(true)

    const row = await f.link(created.linkId)
    await expect(confirmWorkbenchLink(f.bridge, f.room.id, row.id, {
      expectedRevision: row.revision,
      clientRequestId: 'switch-ro-antigravity',
      edits: {
        execution: {
          mode: 'direct',
          model: { harnessId: 'antigravity', credentialMode: 'native-login', model: 'gemini-4-neon' }
        }
      }
    })).rejects.toThrow('cannot enforce')
  })
})
