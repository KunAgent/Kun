import { afterEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { dailyConsentSubject, type DailyPolicy, type DailyView } from '../../contracts/kun-daily.js'
import { updateDirectWorkspace } from '../../agents/agent-direct-service.js'
import { join } from 'node:path'
import { makeHarness, makeFakeModel } from '../../../tests/loop-test-harness.js'
import { SqliteRoomStore } from '../../rooms/room-store-sqlite.js'
import { RoomRuntime } from '../../rooms/room-runtime.js'
import { quickCreateAgent } from '../../agents/agent-chat-entry.js'
import { registerRoomPermissionRoutes } from './register-room-permission-routes.js'
import { createApprovalConsentToken, KUN_APPROVAL_CONSENT_HEADER } from '../approval-consent.js'
import { roomPermissionConsentSubject } from '../../contracts/room-permissions.js'
import type { ServerRuntime } from './server-runtime.js'
import type { RouteContext } from '../router.js'
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'kun-room-policy-')); cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = new SqliteRoomStore({ path: join(root, 'rooms.sqlite') }); cleanup.push(() => store.close())
  const h = makeHarness(makeFakeModel([]))
  const rooms = new RoomRuntime({ store, dataDir: root, threads: h.threads, threadStore: h.threadStore, turns: h.turns,
    sessions: h.sessionStore, inputs: h.userInputGate, approvals: h.approvalGate, model: () => ({ model: 'test' }),
    profiles: () => ({}), runTurn: (id, turn) => h.loop.runTurn(id, turn), assertOwnership: async () => {} })
  cleanup.push(() => rooms.close())
  const created = await quickCreateAgent(rooms.agents, { clientRequestId: 'create' }, true)
  const handlers = new Map<string, Parameters<typeof registerRoomPermissionRoutes>[0] extends (method: string, path: string, handler: infer H) => void ? H : never>()
  registerRoomPermissionRoutes((method, path, handler) => { handlers.set(method + ' ' + path, handler) }, { runtimeToken: 'secret' } as ServerRuntime)
  return { rooms, created, handlers, store }
}

it('requires an exact protected consent and rejects altered, replayed or stale permission changes', async () => {
  const { rooms, created, handlers } = await setup()
  const input = { clientRequestId: 'change', expectedRevision: 0, mode: 'full-access' as const }
  const put = (body = input, token?: string) => handlers.get('PUT /v1/rooms/:roomId/direct/permissions')!(rooms, new Request('http://localhost/permissions', {
    method: 'PUT', body: JSON.stringify(body), headers: token ? { [KUN_APPROVAL_CONSENT_HEADER]: token } : {} }), { params: { roomId: created.roomId } } as RouteContext)
  expect(await put()).toMatchObject({ status: 403 })
  const sign = (value: typeof input, roomId = created.roomId) => createApprovalConsentToken({ runtimeToken: 'secret',
    approvalId: roomPermissionConsentSubject(roomId, value), decision: 'allow', expiresAt: Date.now() + 30000 })
  expect(await put(input, sign(input, 'wrong-room'))).toMatchObject({ status: 403 })
  const token = sign(input)
  expect(await put(input, token)).toMatchObject({ mode: 'full-access', revision: 1 })
  expect(await put(input, token)).toMatchObject({ status: 403 })
  const stale = { ...input, clientRequestId: 'stale' }
  await expect(put(stale, sign(stale))).rejects.toThrow()
  expect((await rooms.service.get(created.roomId)).privateExecutionPolicy?.sandboxMode).toBe('danger-full-access')
})

it('runs without a daily panel, accepts only a fresh scoped grant and publishes the verification in the Kun conversation', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'kun-daily-route-')))
  cleanup.push(() => rm(workspace, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', `core.hooksPath=${devNull}`, '-c', 'commit.gpgsign=false', ...args], {
    cwd: workspace, env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' }
  })
  git('init', '-q')
  const file = join(workspace, 'example.json')
  await writeFile(file, '[1,]')
  git('add', 'example.json')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
  const { rooms, created: { roomId }, handlers, store } = await setup()
  await updateDirectWorkspace(rooms, roomId, { action: 'workspace', path: workspace, clientRequestId: 'connect', expectedRevision: 0 })
  const ctx = { params: { roomId } } as RouteContext
  const endpoint = '/v1/rooms/:roomId/direct/daily'
  const url = 'http://localhost' + endpoint.replace(':roomId', roomId)
  const get = () => handlers.get('GET ' + endpoint)!(rooms, new Request(url), ctx) as Promise<DailyView>
  const put = (body: DailyPolicy, token?: string) => handlers.get('PUT ' + endpoint)!(rooms, new Request(url, {
    method: 'PUT', body: JSON.stringify(body), headers: token ? { [KUN_APPROVAL_CONSENT_HEADER]: token } : {}
  }), ctx)
  const sign = (policy: DailyPolicy) => createApprovalConsentToken({ runtimeToken: 'secret', approvalId: dailyConsentSubject(policy),
    decision: 'allow', expiresAt: Date.now() + 30000 })
  rooms.start()
  // No UI requests until the scheduler has already found and reported the issue.
  await vi.waitFor(async () => expect(await store.list('message', { roomId })).toHaveLength(1), { timeout: 6000 })
  const plan = await get()
  expect(plan).toMatchObject({ mode: 'observe', status: 'ready', items: [{ rule: 'json', block: 'permission' }] })
  expect(await readFile(file, 'utf8')).toBe('[1,]')
  const input = { roomId, scope: plan.scope, revision: plan.revision, mode: 'repair' as const }
  expect(await put(input)).toMatchObject({ status: 403 })
  expect(await put(input, sign({ ...input, mode: 'paused' }))).toMatchObject({ status: 403 })
  const token = sign(input)
  expect(await put(input, token)).toEqual({ confirmed: true })
  expect(await put(input, token)).toMatchObject({ status: 403 })
  await expect(put(input, sign(input))).rejects.toThrow('changed')
  await vi.waitFor(async () => expect(await store.list('message', { roomId })).toHaveLength(2), { timeout: 6000 })
  expect(await readFile(file, 'utf8')).toBe('[1]')
  const finished = await get()
  expect(finished.items).toMatchObject([{ phase: 'verified' }])
  const pause = { ...input, mode: 'paused' as const, revision: finished.revision }
  expect(await put(pause, sign(pause))).toEqual({ confirmed: true })
  expect(await get()).toMatchObject({ status: 'paused', mode: 'paused' })
}, 15000)
