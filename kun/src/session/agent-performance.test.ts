import { afterEach, expect, it, vi } from 'vitest'
import { sessionReuseScope } from './session-turn-context.js'
import { harnessTurnTiming, setHarnessTimingClock } from '../runtime/harness-turn-timing.js'
import { AgentPerformanceSchema } from '../contracts/trajectory-agent-performance.js'
import { loadAgentPerformance } from '../services/trajectory-agent-performance.js'
import { listHarnesses, warmHarness } from '../server/routes/harnesses.js'
import type { ServerRuntime } from '../server/routes/server-runtime.js'
import { HarnessCatalog } from '../harness/harness-catalog.js'

afterEach(() => setHarnessTimingClock(undefined))

it('binds even credential-wide processes to the same effective scope without exposing the environment', () => {
  const base = { roots: '["/repo"]', policy: ['never', 'read-only'], permission: 'ask', account: 'alice',
    credentialMode: 'provider', provider: 'slot', launch: { args: ['a'] }, credentialEnv: { KEY: 'private' }, secretEnv: {}, proof: 'config' }
  const key = sessionReuseScope(base)
  expect(key).toMatch(/^[0-9a-f]{64}$/)
  expect(sessionReuseScope({ ...base })).toBe(key)
  for (const change of [{ policy: ['never', 'full-access'] }, { permission: 'auto' }, { account: 'bob' },
    { roots: '["/repo","/extra"]' }, { credentialEnv: { KEY: 'rotated' } }, { secretEnv: { KEY: 'new' } },
    { provider: 'other' }, { settings: { mode: 'other' } }, { launch: { args: ['b'] } }, { proof: 'changed' }]) {
    expect(sessionReuseScope({ ...base, ...change })).not.toBe(key)
  }
})

it('projects only measured evidence into diagnostics, not inferred session state or other threads', async () => {
  let now = 10
  setHarnessTimingClock(() => now)
  const finish = harnessTurnTiming('thread', 'turn').acquiring()
  now = 57
  finish('reused')
  const read = async (id: string) => AgentPerformanceSchema.parse(await loadAgentPerformance({ highestSeq: async () => 0 }, id,
    [{ id: 'turn', harnessId: 'codex', status: 'completed' }])).runs[0]
  expect(await read('thread')).toMatchObject({ poolState: 'reused', acquireMs: 47, session: null })
  expect(await read('other')).not.toHaveProperty('poolState')
  setHarnessTimingClock(undefined)
  expect(await read('thread')).not.toHaveProperty('poolState')
})

it('cached GUI requests never initiate discovery; only a single enabled profile can warm', async () => {
  const profiles = [{ harnessId: 'opencode', credentialMode: 'native-login' as const }]
  const catalog = new HarnessCatalog({ enabledProfiles: () => profiles })
  const warmProfiles = vi.fn()
  const detector = { peek: vi.fn(), status: vi.fn(), detecting: () => false, cachedStatus: vi.fn(), lastKnownStatus: vi.fn() }
  const runtime = { nowIso: () => new Date().toISOString(), harnesses: { catalog, detector,
    readiness: { warmProfiles, checking: () => false, readyProfiles: async () => [], verifying: () => false } } } as unknown as ServerRuntime
  const result = await listHarnesses(runtime, new Request('http://localhost/v1/harnesses?cached_only=true&wait_ms=3000&include_disabled=true'))
  expect(JSON.parse(result.body).harnesses.find((r: {definition: {id: string}}) => r.definition.id === 'opencode').status.detecting).toBe(false)
  expect(detector.peek).not.toHaveBeenCalled()
  expect(detector.status).not.toHaveBeenCalled()
  warmHarness(runtime, { id: 'codex' })
  expect(warmProfiles).not.toHaveBeenCalled()
  warmHarness(runtime, { id: 'opencode' })
  expect(warmProfiles).toHaveBeenCalledWith('opencode', { refreshStale: true, singleProfile: true })
  const checking = vi.spyOn(runtime.harnesses!.readiness!, 'checking').mockImplementation(id => id === 'opencode')
  const response = await listHarnesses(runtime, new Request('http://localhost/v1/harnesses?cached_only=true'))
  const row = JSON.parse(response.body).harnesses.find((r: {definition: {id: string}}) => r.definition.id === 'opencode')
  expect(row.readinessRefreshing).toBe(true)
  expect(row.status.detecting).toBe(false)
  checking.mockRestore()
  profiles.push({ ...profiles[0] })
  warmHarness(runtime, { id: 'opencode' })
  expect(warmProfiles).toHaveBeenCalledTimes(1)
})
