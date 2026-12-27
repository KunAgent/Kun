import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeEvent } from '../contracts/events.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { StartTurnRequest, Turn } from '../contracts/turns.js'
import type { ProviderQuotaEntry } from '../contracts/provider-quota.js'
import { AttentionSnapshotSchema, type QuotaTarget } from '../contracts/quota-coordination.js'
import { Router } from '../server/router.js'
import type { JsonResponse } from '../server/response.js'
import { registerQuotaCoordination } from '../server/routes/quota-coordination.js'
import type { ServerRuntime } from '../server/routes/server-runtime.js'
import { minute } from './account-health.js'
import { ProviderQuotaService } from './provider-quota-service.js'
import { QuotaCoordinator } from './quota-coordinator.js'

const files: string[] = []
afterEach(async () => {
  for (const root of files.splice(0)) await rm(root, { force: true, recursive: true })
})
const target: QuotaTarget = { harnessId: 'kun', providerId: 'plan', accountId: 'account', model: 'sonnet', credentialMode: 'provider' }
const backup: QuotaTarget = { ...target, providerId: 'backup', accountId: 'second' }
const ids = { threadId: 'thr_a', turnId: 'turn_a' }
const route = { ...target, sandboxMode: 'read-only', approvalPolicy: 'on-request' }
function thread(id = ids.threadId) {
  return { id, workspace: '/repo-private', status: 'idle', agentSurface: 'code', turns: [{ id: ids.turnId, ...route,
    status: 'failed', terminalCode: 'insufficient_quota', prompt: 'private-prompt', items: [] }] } as unknown as ThreadRecord
}
const nextTurn = (id: string, to = backup) => ({ ...route, ...to, id, status: 'running' }) as Turn
const admission = (lease: string, expectedLatestTurnId: string | null = ids.turnId) =>
  ({ quotaLease: lease, clientSurface: 'gui', expectedLatestTurnId }) as StartTurnRequest
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kun-test-quota-'))
  files.push(root)
  const file = join(root, 'monitor.json')
  const origin = thread()
  const clock = { now: Date.parse('2026-12-01T00:00:00Z'), identity: 'private-identity', left: 65, reset: 0 }
  const read = vi.fn(async (_force: boolean) => {
    const entry: ProviderQuotaEntry = { providerId: target.providerId, providerName: 'Subscription', status: 'available',
      updatedAt: new Date(clock.now).toISOString(), metrics: [{ id: 'window', label: 'Shared', unit: 'percent',
        usedPercent: 100 - clock.left, resetsAt: clock.reset ? new Date(clock.reset).toISOString() : undefined }] }
    return { cached: false, entry }
  })
  const create = () => new QuotaCoordinator(file, async id => id === origin.id ? origin : thread(id),
    async t => ({ identity: `${clock.identity}:${t.accountId}`, read }), () => clock.now)
  const c = create()
  const inspect = (to = backup) => c.health.inspect(to, origin.workspace, 'read')
  const reserve = async (to = backup, source = ids) => {
    const { version } = await inspect(to)
    const result = await c.command({ action: 'reserve', ...source, target: to, version: version! })
    return result && 'lease' in result ? result.lease : undefined
  }
  const watch = async () => {
    const { version } = await inspect(target)
    return c.command({ action: 'watch', ...ids, target, version: version! })
  }
  return { c, create, clock, origin, file, read, inspect, reserve, watch }
}

it('coalesces probes, isolates model windows, backs off and ignores data from a replaced account', async () => {
  const { c, clock, read, origin, inspect } = await fixture()
  clock.left = 0
  clock.reset = clock.now + 120 * minute
  const [a, b] = await Promise.all([inspect(), inspect()])
  expect(a).toMatchObject({ confidence: 'live', left: 0, reason: 'quota', cooldownUntil: clock.reset })
  expect(b).toEqual(a)
  expect(read).toHaveBeenCalledTimes(1)
  clock.now += minute * 3
  expect((await inspect()).left).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
  clock.left = 90
  expect((await inspect({ ...backup, model: 'opus' })).left).toBe(90)
  expect(c.health.reserve('old', backup, a.version!)).toBeUndefined()
  clock.identity = 'another'
  const fresh = await inspect()
  expect(fresh.version).not.toBe(a.version)
  expect(fresh.left).toBe(90)
  expect((await c.health.inspect(backup, origin.workspace, 'peek', a.version)).version).toBeUndefined()
  clock.now += 2 * minute
  read.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
  expect(await inspect()).toMatchObject({ confidence: 'unknown', cooldownUntil: clock.now + minute })
  clock.now += minute
  expect(await inspect()).toMatchObject({ cooldownUntil: clock.now + 2 * minute })
})
it('reserves one account across tasks and models, compares the exact target and never reuses a spent source', async () => {
  const { c, clock, origin, inspect, reserve } = await fixture()
  const other = { ...ids, threadId: 'thr_b' }
  const leases = await Promise.all([reserve(), reserve({ ...backup, model: 'opus' }, other)])
  expect(leases.filter(Boolean)).toHaveLength(1)
  await c.command({ action: 'release', lease: leases.find(Boolean)! })
  const lease = (await reserve())!
  expect(lease).toBeTruthy()
  expect(await c.admit(origin, nextTurn('t', target), admission(lease))).toBe(false)
  expect(await c.admit(origin, nextTurn('t'), admission(lease, null))).toBe(false)
  expect(await c.admit(origin, { ...nextTurn('t'), sandboxMode: 'danger-full-access' }, admission(lease))).toBe(false)
  expect(await c.admit(origin, nextTurn('t'), admission(lease))).toBe(true)
  c.committed('t')
  expect(await inspect()).toMatchObject({ reserved: true, running: 1 })
  expect(await reserve(backup, other)).toBeUndefined()
  c.health.finish('t')
  expect(await reserve()).toBeUndefined()
  const timed = (await reserve(backup, other))!
  clock.now += 91_000
  expect(c.health.lease(timed)).toBeUndefined()
  expect(await reserve(backup, other)).toBeTruthy()
})
it('rejects a new account or changed origin at cross-thread admission and releases failed writes', async () => {
  const { c, clock, origin, reserve, inspect } = await fixture()
  const dest = { ...thread('fresh'), turns: [] }
  const first = (await reserve())!
  clock.identity = 'rotated'
  expect(await c.admit(dest, nextTurn('attempt'), admission(first, null))).toBe(false)
  const lease = (await reserve())!
  origin.turns[0].status = 'completed'
  expect(await c.admit(dest, nextTurn('attempt'), admission(lease, null))).toBe(false)
  origin.turns[0].status = 'failed'
  expect(await c.admit(dest, nextTurn('attempt'), admission(lease, null))).toBe(true)
  c.rollback('attempt')
  expect(await inspect()).toMatchObject({ running: 0, reserved: false })
  expect(await reserve()).toBeTruthy()
})
it('persists only bounded reminder state, resumes checks after restart and requires new evidence', async () => {
  const { c, create, clock, file, watch, read } = await fixture()
  expect(await watch()).toMatchObject({ status: 'waiting' })
  await c.shutdown()
  expect(await readFile(file, 'utf8')).not.toMatch(/private-|repo-private|prompt|apiKey|version|lease/)
  const restored = create()
  await restored.restore()
  clock.now += minute
  await restored.tick()
  expect(restored.attention().jobs[0].status).toBe('waiting')
  clock.now += minute
  await restored.tick()
  expect(restored.attention().jobs[0].status).toBe('ready')
  expect(read).toHaveBeenCalledTimes(3)
  await restored.shutdown()
  const replaced = create()
  clock.identity = 'replacement'
  await replaced.restore()
  await replaced.tick()
  expect(replaced.attention().jobs[0].status).toBe('review')
  expect(read).toHaveBeenCalledTimes(3)
  await replaced.command({ action: 'dismiss', ...ids })
  const last = create()
  await last.restore()
  expect(last.attention().jobs).toEqual([])
})
it('cancels during a pending read and never re-adds a dismissed monitor', async () => {
  const { c, clock, watch, read, create } = await fixture()
  clock.left = 0
  await watch()
  clock.now += minute
  clock.left = 92
  let unblock!: () => void
  const barrier = new Promise<void>(resolve => { unblock = resolve })
  const impl = read.getMockImplementation()!
  read.mockImplementationOnce(async force => { await barrier; return impl(force) })
  const tick = c.tick()
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  await c.command({ action: 'dismiss', ...ids })
  unblock()
  await tick
  expect(c.attention().jobs).toEqual([])
  const restarted = create()
  await restarted.restore()
  expect(restarted.attention().jobs).toEqual([])
})
it('refuses unrelated failures, interrupted tasks and unauthorized watches', async () => {
  const { c, origin, reserve, watch } = await fixture()
  origin.turns[0].terminalCode = 'rate_limited'
  expect(await watch()).toBeUndefined()
  expect(await reserve()).toBeUndefined()
  origin.turns[0].terminalCode = 'quota_exhausted'
  origin.turns.push(nextTurn('later'))
  expect(await watch()).toBeUndefined()
  expect(await reserve()).toBeUndefined()
  expect(c.attention().jobs).toEqual([])
})
function localBridge(c: QuotaCoordinator, file: string) {
  const router = new Router()
  registerQuotaCoordination(router, { runtimeToken: 'fixture', quotaCoordinator: c, info: () => ({ dataDir: dirname(file) }),
    approvalGate: { pending: () => [{ threadId: 'a', prompt: 'hidden' }] }, userInputGate: { pending: () => [{ threadId: 'q' }] },
    taskWorkspaces: { list: () => [{ isolation: 'worktree', state: 'captured', ownerThreadId: 'm', workspaceId: 'work', changedFiles: ['hidden'] }] }
  } as unknown as ServerRuntime)
  return async (body?: object, remote = '127.0.0.1') => {
    const path = body ? '/v1/quota-coordination' : '/v1/attention'
    const method = body ? 'POST' : 'GET'
    const request = new Request('http://localhost' + path, { method, body: body && JSON.stringify(body),
      headers: { authorization: 'Bearer fixture', 'content-type': 'application/json', 'x-kun-remote-address': remote } })
    return await router.match(method, path)!.handler(request, { params: {} }) as JsonResponse
  }
}

it('serves safe local snapshots and dismisses only the specific exhausted event, even without a monitor', async () => {
  const { c, file } = await fixture()
  c.record({ ...ids, kind: 'turn_failed', code: 'insufficient_quota' } as RuntimeEvent)
  const call = localBridge(c, file)
  expect((await call(undefined, '192.0.2.15')).status).toBe(403)
  const snapshot = await call()
  expect(snapshot.body).not.toContain('hidden')
  expect(AttentionSnapshotSchema.parse(JSON.parse(snapshot.body))).toEqual({ exhausted: [ids], jobs: [], approvals: ['a'], questions: ['q'], merges: [{ threadId: 'm', workspaceId: 'work', revision: expect.stringMatching(/^[a-f0-9]{64}$/) }] })
  expect((await call({ ...ids, action: 'dismiss', turnId: 'stale' })).status).toBe(409)
  expect((await call({ ...ids, action: 'dismiss' })).status).toBe(200)
  expect(c.attention().exhausted).toEqual([])
})

it('monitors an account-bound plan through the desktop routes and cancels durably on restart', async () => {
  const { origin, clock, file } = await fixture()
  const plan = { ...target, model: 'MiniMax-M2', preset: 'minimax' }
  origin.turns[0].model = plan.model
  const fetcher = vi.fn(async () => Response.json({ data: { model_remains: [{ model_name: plan.model,
    current_interval_total_count: 100, current_interval_usage_count: 0, current_interval_remaining_percent: 0,
    end_time: clock.now + 120 * minute }] } }))
  const boot = async () => {
    const service = new ProviderQuotaService({ loadSource: async () => ({ profiles: [{
      id: plan.providerId, accountId: plan.accountId, name: 'Personal', presetId: plan.preset,
      kind: 'http', presetMode: 'token-plan', baseUrl: 'https://api.minimax.io', apiKey: 'fixture-only'
    }] }), fetcher, now: () => clock.now, nowIso: () => new Date(clock.now).toISOString() })
    const runtime = new QuotaCoordinator(file, async () => origin,
      t => service.recoverySource(t, async () => undefined), () => clock.now)
    await runtime.restore()
    return { runtime, request: localBridge(runtime, file) }
  }
  const first = await boot()
  const query = { action: 'health', threadId: ids.threadId, target: plan, probe: 'refresh' }
  const wrong = await first.request({ ...query, target: { ...plan, accountId: 'other' } })
  expect(JSON.parse(wrong.body)).toMatchObject({ confidence: 'unknown', reason: 'unverified' })
  expect(fetcher).not.toHaveBeenCalled()
  const reading = await first.request(query)
  expect(reading.status).toBe(200)
  expect(reading.body).not.toContain('fixture-only')
  const health = JSON.parse(reading.body)
  expect(health).toMatchObject({ confidence: 'live', left: 0, cooldownUntil: clock.now + 120 * minute })
  const watch = await first.request({ action: 'watch', ...ids, target: plan, version: health.version })
  expect(watch.status).toBe(200)
  await first.runtime.shutdown()
  clock.now += minute * 5
  const restored = await boot()
  await restored.runtime.tick()
  const snapshot = await restored.request()
  expect(AttentionSnapshotSchema.parse(JSON.parse(snapshot.body)).jobs).toEqual([{
    ...ids, status: 'waiting', nextCheck: health.cooldownUntil, createdAt: clock.now - minute * 5
  }])
  expect(snapshot.body).not.toMatch(/fixture-only|private-prompt|repo-private/)
  expect((await restored.request({ action: 'dismiss', ...ids })).status).toBe(200)
  await restored.runtime.shutdown()
  const final = await boot()
  clock.now += minute * 120
  await final.runtime.tick()
  expect(JSON.parse((await final.request()).body).jobs).toEqual([])
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(origin.turns).toHaveLength(1)
  await final.runtime.shutdown()
})
