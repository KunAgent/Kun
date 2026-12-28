import { execFileSync } from 'node:child_process'
import { gitSummary, inspectLocalGit } from './local-git-patrol.js'
import { mkdtemp, rm, writeFile, realpath, readFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ROOM_REMINDER_LIMITS, RoomReminderSchema } from '../contracts/room-reminders.js'
import { makeFakeModel, makeHarness } from '../../tests/loop-test-harness.js'
import { SqliteRoomStore } from './room-store-sqlite.js'
import { RoomService } from './room-service.js'
import { AgentIdentityService } from '../agents/agent-identity-service.js'
import { quickCreateAgent } from '../agents/agent-chat-entry.js'
import type { RoomRuntimeDeps, RoomRequestState } from './room-runtime-types.js'
import { createRoomReminder, updateRoomReminder, cancelRoomReminder, readRoomReminder, listRoomReminders, fireDueRoomReminders } from './room-reminders.js'
import { nextReminderOccurrence, quietHoursEnd, reminderFireAt, validateReminderOptions } from './room-reminder-schedule.js'
import { registerRoomReminderRoutes } from '../server/routes/register-room-reminder-routes.js'
import type { RoomRuntime } from './room-runtime.js'
import type { RouteContext } from '../server/router.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks(); vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'room-schedules-'))
  const store = new SqliteRoomStore({ path: join(root, 'rooms.sqlite') })
  const service = new RoomService(store, vi.fn())
  const agents = new AgentIdentityService(store, () => ({}))
  service.setAgentDirectory(agents)
  const h = makeHarness(makeFakeModel([]))
  const deps: RoomRuntimeDeps = { dataDir: root, store, threads: h.threads, threadStore: h.threadStore,
    turns: h.turns, sessions: h.sessionStore, approvals: h.approvalGate, inputs: h.userInputGate,
    runTurn: (id, turnId) => h.loop.runTurn(id, turnId), model: () => ({ model: 'fake', providerId: 'test' }),
    profiles: () => ({}), agentDirectory: agents, assertOwnership: async () => {} }
  const created = await quickCreateAgent(agents, { clientRequestId: 'agent' }, true)
  const room = await service.get(created.roomId)
  const reminder = (overrides: Record<string, unknown> = {}, clientRequestId = 'schedule') => createRoomReminder(store, {
    clientRequestId, roomId: room.id, participantAgentId: created.agentId, memberId: room.defaultMemberId!,
    note: 'Check current context', fireAt: new Date(Date.now() + 3600_000).toISOString(),
    chainDepth: 0, createdByRunId: 'run-1', ...overrides })
  const read = (id: string) => readRoomReminder(store, room.id, id)
  const tick = (now = new Date().toISOString()) => fireDueRoomReminders(deps, service, now)
  const wakes = async () => (await store.list<RoomRequestState>('request', { roomId: room.id, limit: 1000 }))
    .filter((row) => row.value.privateReminder)
  cleanups.push(async () => { await h.turns.interruptActiveTurns(); await store.close(); await rm(root, { recursive: true, force: true }) })
  return { root, store, service, agents, deps, created, room, reminder, read, tick, wakes }
}

async function seedFires(f: Awaited<ReturnType<typeof fixture>>, at: string, count = 24) {
  for (let index = 0; index < count; index++) {
    const id = 'seed-' + index
    const value = RoomReminderSchema.parse({ schemaVersion: 1, reminderId: id, roomId: f.room.id,
      participantAgentId: f.created.agentId, memberId: f.room.defaultMemberId, note: 'seed',
      fireAt: at, firedAt: at, status: 'fired', chainDepth: 0, createdByRunId: 'run', createdAt: at, updatedAt: at })
    await f.store.commit({ requestId: id, checks: [{ kind: 'room_reminder', id, expectedRevision: null }], puts: [{ kind: 'room_reminder', id, roomId: f.room.id, value }] })
  }
}

const clock = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)) }
describe('timezone-aware reminder schedules', () => {
  it('validates explicit IANA zones and concrete schedule fields', () => {
    expect(() => validateReminderOptions({ recurrence: { kind: 'interval', everySeconds: 3600 } })).toThrow('explicit')
    expect(() => validateReminderOptions({ timezone: 'not/a/zone' })).toThrow('IANA')
    expect(() => validateReminderOptions({ timezone: 'UTC', quietHours: { start: '22:00', end: '22:00' } })).toThrow('different')
    expect(() => validateReminderOptions({ timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 1 } })).toThrow()
    expect(validateReminderOptions({})).toEqual({ timezone: 'UTC' })
  })
  it('keeps local daily time across spring DST, skips gaps, and emits folds only once', () => {
    const base = { timezone: 'America/New_York', fireAt: '2026-03-07T14:00:00.000Z' }
    expect(nextReminderOccurrence({ ...base, recurrence: { kind: 'daily', localTime: '09:00' } }, base.fireAt))
      .toBe('2026-03-08T13:00:00.000Z')
    expect(nextReminderOccurrence({ ...base, recurrence: { kind: 'daily', localTime: '02:30' } }, '2026-03-07T12:00:00.000Z'))
      .toBe('2026-03-09T06:30:00.000Z')
    expect(nextReminderOccurrence({ ...base, recurrence: { kind: 'daily', localTime: '01:30' } }, '2026-11-01T05:30:00.000Z'))
      .toBe('2026-11-02T06:30:00.000Z')
  })
  it('supports weekly local times and bounded interval initial scheduling', () => {
    const now = new Date('2026-09-30T00:00:00.000Z')
    expect(reminderFireAt({ recurrence: { kind: 'weekly', localTime: '09:00', weekdays: [1] }, timezone: 'Asia/Tokyo' }, now))
      .toBe('2026-10-05T00:00:00.000Z')
    expect(reminderFireAt({ recurrence: { kind: 'interval', everySeconds: 3600 }, timezone: 'UTC' }, now))
      .toBe('2026-09-30T01:00:00.000Z')
    expect(reminderFireAt({ trigger: { kind: 'room_idle', idleSeconds: 600 } }, now))
      .toBe('2026-09-30T00:01:00.000Z')
  })
  it('defers overnight quiet hours using the schedule timezone', () => {
    const options = { timezone: 'America/New_York', quietHours: { start: '22:00', end: '08:00' } }
    expect(quietHoursEnd(options, '2026-03-08T05:00:00.000Z')).toBe('2026-03-08T12:00:00.000Z')
    expect(quietHoursEnd(options, '2026-03-08T12:00:00.000Z')).toBeUndefined()
  })
})

describe('durable recurring execution', () => {
  it('commits separate occurrence IDs, resumes after restart, and stops at the limit', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 3600 },
      fireAt: '2026-09-30T11:59:00.000Z', maxOccurrences: 2 })
    expect(await f.tick()).toMatchObject({ fired: 1, nextFireAt: '2026-09-30T12:59:00.000Z' })
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'scheduled', occurrence: 1 })
    await f.tick()
    expect(await f.wakes()).toHaveLength(1)
    // A fresh service and persisted store state use the same occurrence identity.
    const restarted = new RoomService(f.store, vi.fn()); restarted.setAgentDirectory(f.agents)
    await fireDueRoomReminders(f.deps, restarted, '2026-09-30T12:59:00.000Z')
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'fired', occurrence: 2, endedReason: 'schedule_complete' })
    expect((await f.wakes()).map((row) => row.id).sort()).toEqual([
      'reminder-fire:' + entry.reminderId, 'reminder-fire:' + entry.reminderId + ':1'].sort())
    await f.tick('2026-10-01T00:00:00.000Z')
    expect(await f.wakes()).toHaveLength(2)
  })
  it('skips a stale recurrence backlog instead of replaying missed wakes', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ timezone: 'UTC', recurrence: { kind: 'daily', localTime: '09:00' },
      fireAt: '2026-09-01T09:00:00.000Z' })
    await f.tick()
    expect(await f.wakes()).toHaveLength(0)
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'scheduled', fireAt: '2026-10-01T09:00:00.000Z' })
  })
  it('persists quiet-hours deferral and fires after the window ends', async () => {
    clock('2026-09-30T23:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ timezone: 'UTC', quietHours: { start: '22:00', end: '08:00' },
      fireAt: '2026-09-30T22:59:00.000Z' })
    expect(await f.tick()).toEqual({ fired: 0, nextFireAt: '2026-10-01T08:00:00.000Z' })
    expect(await f.read(entry.reminderId)).toMatchObject({ deferredReason: 'quiet_hours' })
    await f.tick('2026-10-01T08:00:00.000Z')
    expect(await f.wakes()).toHaveLength(1)
  })
  it('ignores old messages, evaluates new matching events, and deduplicates repeated ticks', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    await f.service.send(f.room.id, { clientRequestId: 'old', body: 'Ready' })
    const entry = await f.reminder({ trigger: { kind: 'message', authorKind: 'user', contains: 'ready' },
      fireAt: '2026-09-30T11:59:00.000Z' })
    await f.tick()
    expect(await f.wakes()).toHaveLength(0)
    expect(await f.read(entry.reminderId)).toMatchObject({ deferredReason: 'condition_pending' })
    await f.service.send(f.room.id, { clientRequestId: 'new', body: 'READY for the next step' })
    await f.tick('2026-09-30T12:01:00.000Z')
    await f.tick('2026-09-30T12:02:00.000Z')
    expect(await f.wakes()).toHaveLength(1)
  })
  it('checks current inactivity and expires unmet conditions without waking', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ trigger: { kind: 'room_idle', idleSeconds: 600 },
      fireAt: '2026-09-30T11:59:00.000Z', expiresAt: '2026-09-30T12:05:00.000Z' })
    await f.service.send(f.room.id, { clientRequestId: 'current', body: 'Still here' })
    await f.tick()
    expect(await f.wakes()).toHaveLength(0)
    await f.tick('2026-09-30T12:05:00.000Z')
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'expired', endedReason: 'condition_expired' })
  })
  it('rechecks the feature flag at execution and resumes only when enabled', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ fireAt: '2026-09-30T11:59:00.000Z' })
    await f.store.commit({ requestId: 'off', checks: [{ kind: 'agent_features', id: 'features', expectedRevision: (await f.store.get('agent_features', 'features'))?.revision ?? null }], puts: [{ kind: 'agent_features', id: 'features', value: { reminders: false } }] })
    await f.tick()
    expect(await f.read(entry.reminderId)).toMatchObject({ deferredReason: 'feature_disabled' })
    expect(await f.wakes()).toHaveLength(0)
    await f.store.commit({ requestId: 'on', checks: [{ kind: 'agent_features', id: 'features', expectedRevision: (await f.store.get('agent_features', 'features'))!.revision }], puts: [{ kind: 'agent_features', id: 'features', value: { reminders: true } }] })
    await f.tick('2026-09-30T12:01:00.000Z')
    expect(await f.wakes()).toHaveLength(1)
  })
})

describe('schedule safety and controls', () => {
  it('allows moving a reminder into a full window, deferring only at execution', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ fireAt: '2026-10-02T12:00:00.000Z' })
    await seedFires(f, new Date().toISOString())
    await expect(updateRoomReminder(f.store, f.room.id, entry.reminderId, { clientRequestId: 'move', delaySeconds: 60 }))
      .resolves.toMatchObject({ fireAt: '2026-09-30T12:01:00.000Z' })
    await f.tick('2026-09-30T12:01:00.000Z')
    expect(await f.read(entry.reminderId)).toMatchObject({ deferredReason: 'fire_budget' })
  })
  it('enforces a rolling budget at fire time and recovers after the window', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ fireAt: '2026-09-30T11:59:00.000Z' })
    await seedFires(f, new Date().toISOString())
    expect(await f.tick()).toEqual({ fired: 0, nextFireAt: '2026-10-01T12:00:00.000Z' })
    expect(await f.read(entry.reminderId)).toMatchObject({ deferredReason: 'fire_budget' })
    await f.tick('2026-10-01T12:00:00.000Z')
    expect(await f.wakes()).toHaveLength(1)
  })
  it('keeps recurring history in the rolling budget, even while the schedule remains active', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 3600 },
      fireAt: '2026-09-30T11:59:00.000Z' })
    await seedFires(f, new Date().toISOString(), ROOM_REMINDER_LIMITS.maxFiresPer24h - 1)
    await f.tick()
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'scheduled', occurrence: 1 })
    await f.tick('2026-09-30T13:00:00.000Z')
    expect(await f.wakes()).toHaveLength(1)
    expect(await f.read(entry.reminderId)).toMatchObject({ deferredReason: 'fire_budget' })
  })
  it('serializes concurrent fires and concurrent dedup creation with CAS', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const results = await Promise.allSettled([f.reminder({ dedupKey: 'draft' }, 'a'), f.reminder({ dedupKey: 'draft' }, 'b')])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const entry = await f.reminder({ fireAt: '2026-09-30T11:59:00.000Z' }, 'due')
    await Promise.all([f.tick(), f.tick()])
    expect(await f.wakes()).toHaveLength(1)
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'fired' })
  })
  it('pauses, rejects stale revisions, resumes overdue work safely, and cancels paused work', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ fireAt: '2026-09-30T11:59:00.000Z', dedupKey: 'unique' })
    const paused = await updateRoomReminder(f.store, f.room.id, entry.reminderId, { clientRequestId: 'pause', paused: true })
    await f.tick()
    expect(await f.wakes()).toHaveLength(0)
    await expect(f.reminder({ dedupKey: 'unique' }, 'duplicate')).rejects.toThrow('dedupKey')
    await expect(updateRoomReminder(f.store, f.room.id, entry.reminderId,
      { clientRequestId: 'stale', paused: false, expectedRevision: entry.revision })).rejects.toThrow('changed')
    const resumed = await updateRoomReminder(f.store, f.room.id, entry.reminderId,
      { clientRequestId: 'resume', paused: false, expectedRevision: paused.revision })
    expect(resumed).toMatchObject({ status: 'scheduled', fireAt: '2026-09-30T12:01:00.000Z' })
    await updateRoomReminder(f.store, f.room.id, entry.reminderId, { clientRequestId: 'pause-again', paused: true })
    await cancelRoomReminder(f.store, f.room.id, entry.reminderId, { clientRequestId: 'cancel', reason: 'user_cancelled' })
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'cancelled' })
  })
  it('does not emit another wake after the occurrence limit is reduced to the completed count', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 3600 },
      fireAt: '2026-09-30T11:59:00.000Z' })
    await f.tick()
    await updateRoomReminder(f.store, f.room.id, entry.reminderId, { clientRequestId: 'limit', maxOccurrences: 1 })
    await f.tick('2026-09-30T13:00:00.000Z')
    expect(await f.wakes()).toHaveLength(1)
    expect(await f.read(entry.reminderId)).toMatchObject({ endedReason: 'schedule_complete' })
  })

  it('keeps an old active reminder visible behind more than a thousand ended records', async () => {
    const f = await fixture(), active = await f.reminder()
    for (let offset = 0; offset < 1001; offset += 500) {
      const records = Array.from({ length: Math.min(500, 1001 - offset) }, (_, index) => {
        const { revision: _revision, ...value } = active
        return { ...value, reminderId: `history-${offset + index}`, status: 'cancelled' as const }
      })
      await f.store.commit({ requestId: `history-batch-${offset}`,
        checks: records.map((value) => ({ kind: 'room_reminder' as const, id: value.reminderId, expectedRevision: null })),
        puts: records.map((value) => ({ kind: 'room_reminder' as const, id: value.reminderId, roomId: f.room.id, value })) })
    }
    expect((await listRoomReminders(f.store, f.room.id, { status: 'all' }))[0].reminderId).toBe(active.reminderId)
  })

  it('recomputes edited daily times and wakes for expiry before a later occurrence', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ timezone: 'UTC', recurrence: { kind: 'daily', localTime: '14:00' } })
    const updated = await updateRoomReminder(f.store, f.room.id, entry.reminderId,
      { clientRequestId: 'edit-time', recurrence: { kind: 'daily', localTime: '16:00' }, expiresAt: '2026-09-30T15:00:00.000Z' })
    expect(updated.fireAt).toBe('2026-09-30T16:00:00.000Z')
    expect(await f.tick()).toEqual({ fired: 0, nextFireAt: '2026-09-30T15:00:00.000Z' })
    await f.tick('2026-09-30T15:00:00.000Z')
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'expired', endedReason: 'condition_expired' })
    expect(await f.wakes()).toHaveLength(0)
  })

  it('lets a concurrent pause win before committing a wake', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ fireAt: '2026-09-30T11:59:00.000Z' })
    const original = f.service.privateDirectRequest.bind(f.service)
    vi.spyOn(f.service, 'privateDirectRequest').mockImplementation(async (...args) => {
      const result = await original(...args)
      await updateRoomReminder(f.store, f.room.id, entry.reminderId, { clientRequestId: 'race', paused: true })
      return result
    })
    await f.tick()
    expect(await f.read(entry.reminderId)).toMatchObject({ status: 'paused' })
    expect(await f.wakes()).toHaveLength(0)
  })
  it('wires user pause/resume routes with room scoping and revision checks', async () => {
    const f = await fixture()
    const entry = await f.reminder()
    const handlers = new Map<string, Parameters<typeof registerRoomReminderRoutes>[0] extends
      (method: string, path: string, handler: infer H) => void ? H : never>()
    registerRoomReminderRoutes((_method, path, handler) => handlers.set(path, handler))
    const runtime = { service: f.service, deps: f.deps, exclusive: async (fn: () => Promise<unknown>) => fn(), wake: vi.fn() } as unknown as RoomRuntime
    const call = async (action: string, revision: number, roomId = f.room.id) => handlers.get(`/v1/rooms/:roomId/reminders/:reminderId/${action}`)!(
      runtime, new Request('http://local/', { method: 'POST', body: JSON.stringify({ clientRequestId: action + revision, expectedRevision: revision }) }),
      { params: { roomId, reminderId: entry.reminderId } } as unknown as RouteContext)
    expect(await call('pause', entry.revision)).toMatchObject({ status: 'paused' })
    await expect(call('resume', entry.revision)).rejects.toThrow('changed')
    expect(await call('resume', entry.revision + 1)).toMatchObject({ status: 'scheduled' })
    await expect(call('pause', entry.revision + 2, 'missing-room')).rejects.toThrow()
    expect(runtime.wake).toHaveBeenCalled()
  })
})

describe('private reminder budget preview', () => {
  const draft = { clientRequestId: 'draft', note: 'Check', timezone: 'UTC',
    recurrence: { kind: 'interval', everySeconds: 4 * 3600 } }
  async function setup() {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const handlers = new Map<string, Parameters<Parameters<typeof registerRoomReminderRoutes>[0]>[2]>()
    registerRoomReminderRoutes((method, path, handler) => handlers.set(`${method} ${path}`, handler))
    const runtime = { service: f.service, agents: f.agents, deps: f.deps, wake: vi.fn() } as unknown as RoomRuntime
    const preview = (input: unknown) => handlers.get('POST /v1/rooms/:roomId/reminders/preview')!(runtime,
      new Request('http://local/', { method: 'POST', body: JSON.stringify(input) }),
      { params: { roomId: f.room.id } } as unknown as RouteContext)
    return { ...f, preview, runtime }
  }
  it('dry runs the local check without writing, scheduling, or waking', async () => {
    const f = await setup()
    const commit = vi.spyOn(f.store, 'commit')
    expect(await f.preview({ trial: 'workbench' })).toEqual({ status: 'clear' })
    await expect(f.preview({ trial: 'workbench', roomId: 'another' })).rejects.toThrow()
    expect(commit).not.toHaveBeenCalled()
    expect(f.runtime.wake).not.toHaveBeenCalled()
  })
  it('counts every occurrence including +24h, previews overdue resume once, and never commits or wakes', async () => {
    const f = await setup()
    const add = (id: string) => f.reminder({ recurrence: draft.recurrence, timezone: 'UTC',
      fireAt: '2026-09-30T08:00:00.000Z' }, id)
    for (const id of ['a', 'b', 'c']) await add(id)
    expect(await f.preview(draft)).toEqual({ planned: 24, limit: 24, used: 0, over: false })
    await add('d')
    const over = { planned: 30, limit: 24, used: 0, over: true }
    expect(await f.preview(draft)).toEqual(over)
    const { reminderId } = await add('e')
    await updateRoomReminder(f.store, f.room.id, reminderId, { paused: true, clientRequestId: 'pause' })
    const commit = vi.spyOn(f.store, 'commit')
    expect(await f.preview({ reminderId })).toEqual(over)
    expect(await f.preview(draft)).toEqual(over)
    expect(commit).not.toHaveBeenCalled()
    expect(f.runtime.wake).not.toHaveBeenCalled()
    expect(await updateRoomReminder(f.store, f.room.id, reminderId, { paused: false, clientRequestId: 'resume' }))
      .toMatchObject({ fireAt: '2026-09-30T16:00:00.000Z' })
  })
  it('excludes 15-minute local workbench checks from history and planned wakes, including resume', async () => {
    const f = await setup()
    const { reminderId, revision, ...entry } = await f.reminder()
    const value = { ...entry, reminderId, preflight: 'workbench', firedAt: '2026-09-30T11:45:00.000Z',
      timezone: 'UTC', recurrence: { kind: 'interval', everySeconds: 900 } }
    const save = (status: string, expectedRevision: number) => f.store.commit({ requestId: 'local-' + status,
      checks: [{ kind: 'room_reminder', id: reminderId, expectedRevision }],
      puts: [{ kind: 'room_reminder', id: reminderId, roomId: f.room.id, value: { ...value, status } }] })
    await save('scheduled', revision)
    expect(await f.preview(draft)).toEqual({ planned: 6, limit: 24, used: 0, over: false })
    await save('paused', revision + 1)
    expect(await f.preview({ reminderId })).toEqual({ planned: 0, limit: 24, used: 0, over: false })
  })
  it('ages out history at exactly 24 hours instead of adding used and planned', async () => {
    const f = await setup()
    await seedFires(f, '2026-09-29T16:00:00.000Z')
    expect(await f.preview(draft)).toEqual({ planned: 6, limit: 24, used: 24, over: false })
    expect(await f.preview({ ...draft, recurrence: { kind: 'daily', localTime: '15:59' } }))
      .toEqual({ planned: 1, limit: 24, used: 24, over: true })
  })
  it('defers quiet hours in the local timezone and skips past one-offs', async () => {
    const f = await setup()
    await f.reminder({ fireAt: '2026-09-30T11:00:00.000Z' })
    // Shanghai 20:00 now; midnight defers to 08:00, then 12:00, 16:00, 20:00.
    expect(await f.preview({ ...draft, timezone: 'Asia/Shanghai', quietHours: { start: '22:00', end: '08:00' } }))
      .toEqual({ planned: 4, limit: 24, used: 0, over: false })
    await expect(f.preview({ ...draft, reminderId: 'mixed' })).rejects.toThrow()
    await expect(f.preview({ reminderId: 'missing' })).rejects.toThrow('not found')
  })
})

describe('read-only local workbench checks', () => {
  const local = { timezone: 'UTC', lookAround: true, preflight: 'workbench' as const,
    recurrence: { kind: 'interval' as const, everySeconds: 900 } }
  it('reserves sub-hour intervals for local checks and rejects writable variants', () => {
    const now = new Date('2026-09-30T12:00:00.000Z')
    expect(reminderFireAt(local, now)).toBe('2026-09-30T12:15:00.000Z')
    expect(() => reminderFireAt({ ...local, preflight: undefined }, now)).toThrow()
    expect(() => validateReminderOptions({ ...local, lookAround: false })).toThrow()
  })
  it('checks only this agent’s tasks without wakes, notifying once per change and recovery', async () => {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const entry = await f.reminder({ ...local, fireAt: new Date().toISOString() })
    const messages = async () => (await f.store.list<{ reminderId?: string; body: string }>('message', { roomId: f.room.id }))
      .filter(m => m.value.reminderId === entry.reminderId).map(m => m.value.body)
    const link = async (id: string, status: string, agent = f.created.agentId) => {
      const previous = await f.store.get('workbench_link', id)
      await f.store.commit({ requestId: `test-${id}-${status}`,
        checks: [{ kind: 'workbench_link', id, expectedRevision: previous?.revision ?? null }],
        puts: [{ kind: 'workbench_link', id, roomId: f.room.id, value: { id, roomId: f.room.id,
          participantAgentId: agent, memberId: entry.memberId, request: { title: id }, surface: 'code', status,
          updatedAt: new Date().toISOString() } }] })
    }
    await link('private', 'needs_attention', 'agent-other')
    await link('build', 'running')
    await seedFires(f, new Date().toISOString())
    await f.tick()
    expect(await messages()).toEqual([])
    await link('review', 'awaiting_confirmation')
    await f.tick('2026-09-30T12:15:00.000Z')
    expect(await messages()).toEqual([expect.stringContaining('review')])
    await f.tick('2026-09-30T12:30:00.000Z')
    expect(await messages()).toHaveLength(2)
    expect((await messages())[0]).toContain('build')
    expect((await messages()).join()).not.toContain('private')
    await fireDueRoomReminders(f.deps, new RoomService(f.store, vi.fn()), '2026-09-30T12:45:00.000Z')
    expect(await messages()).toHaveLength(2)
    await link('review', 'completed'); await link('build', 'completed')
    await f.tick('2026-09-30T13:00:00.000Z'); await f.tick('2026-09-30T13:15:00.000Z')
    expect(await messages()).toHaveLength(3)
    expect(await f.wakes()).toHaveLength(0)
    expect((await f.read(entry.reminderId)).history?.map(item => item.status))
      .toEqual(['clear', 'recovered', 'unchanged', 'alert', 'alert', 'clear'])
  })
})

describe('connected local Git patrol', () => {
  async function setup(empty = false) {
    clock('2026-09-30T12:00:00.000Z')
    const f = await fixture()
    const root = await realpath(await mkdtemp(join(tmpdir(), 'kun git ')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test',
      '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args], { cwd: root,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key))), GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } })
    git('init', '-q', '-b', 'main')
    if (!empty) {
      await writeFile(join(root, 'a.txt'), 'A')
      git('add', 'a.txt'); git('commit', '-qm', 'initial')
    }
    const connect = async (privateWorkspace: string) => {
      const row = (await f.store.get<typeof f.room>('room', f.room.id))!
      const room = { ...row.value, privateWorkspace, revision: row.revision + 1 }
      await f.store.commit({ requestId: `connect-${row.revision}`, checks: [{ kind: 'room', id: room.id, expectedRevision: row.revision }],
        puts: [{ kind: 'room', id: room.id, roomId: room.id, value: room }] })
      return room
    }
    const connected = await connect(root)
    const agent = await f.agents.active(f.created.agentId)
    const handlers = new Map<string, Parameters<Parameters<typeof registerRoomReminderRoutes>[0]>[2]>()
    registerRoomReminderRoutes((method, path, handler) => handlers.set(`${method} ${path}`, handler))
    const runtime = { service: f.service, agents: f.agents, deps: f.deps, wake: vi.fn(), exclusive: (fn: () => unknown) => fn() } as unknown as RoomRuntime
    const post = (input: unknown, suffix = '') => handlers.get('POST /v1/rooms/:roomId/reminders' + suffix)!(runtime,
      new Request('http://local/', { method: 'POST', body: JSON.stringify(input) }), { params: { roomId: f.room.id } } as unknown as RouteContext)
    const draft = { clientRequestId: 'git', timezone: 'UTC', note: 'local Git', preflight: 'git', lookAround: true,
      expectedWorkspace: root, recurrence: { kind: 'interval', everySeconds: 900 } }
    const notices = async () => (await f.store.list<{ body: string }>('message', { roomId: f.room.id })).map(row => row.value.body)
    return { ...f, connected, agent, git, project: root, connect, post, draft, notices }
  }
  it('previews, schedules and deduplicates real Git state changes across ticks without a model or index writes', async () => {
    const f = await setup()
    const preview = { trial: 'git', expectedWorkspace: f.project }
    expect(await f.post(preview, '/preview')).toMatchObject({ status: 'clear', body: expect.stringContaining('main') })
    expect(await f.store.list('room_reminder')).toHaveLength(0)
    expect(await f.post(f.draft, '/preview')).toMatchObject({ planned: 0 })
    await f.post(f.draft)
    await expect(f.post({ ...f.draft, clientRequestId: 'other' })).rejects.toThrow('已有巡检')
    const [row] = await f.store.list('room_reminder')
    await seedFires(f, new Date().toISOString())
    await f.tick('2026-09-30T12:15:00Z')
    expect(await f.notices()).toHaveLength(0)
    await writeFile(join(f.project, 'a.txt'), 'B')
    f.git('add', 'a.txt')
    await writeFile(join(f.project, 'a.txt'), 'C')
    await writeFile(join(f.project, 'sensitive name.txt'), 'secret')
    const index = join(f.project, '.git', 'index'), initial = await readFile(index)
    await f.tick('2026-09-30T12:30:00Z')
    await fireDueRoomReminders(f.deps, new RoomService(f.store, vi.fn()), '2026-09-30T12:45:00Z')
    expect(await f.notices()).toEqual([expect.stringContaining('已暂存 1 · 未暂存 1 · 未跟踪 1')])
    expect((await f.notices())[0]).not.toContain('sensitive')
    expect(await readFile(index)).toEqual(initial)
    f.git('add', '.'); f.git('commit', '-qm', 'clean')
    await f.tick('2026-09-30T13:00:00Z')
    await f.tick('2026-09-30T13:15:00Z')
    expect(await f.notices()).toHaveLength(2)
    expect((await f.read(row.id)).history?.map(h => h.status)).toEqual(['clear', 'recovered', 'unchanged', 'alert', 'clear'])
    expect(await f.wakes()).toHaveLength(0)
  })
  it('does not follow a project switch or let callers choose an arbitrary path, and reports interruption once', async () => {
    const f = await setup()
    await expect(f.post({ ...f.draft, expectedWorkspace: f.root })).rejects.toThrow()
    await expect(f.post({ trial: 'git', expectedWorkspace: f.root }, '/preview')).rejects.toThrow()
    await expect(f.post({ ...f.draft, repository: { id: 'foreign' } })).rejects.toThrow()
    await expect(inspectLocalGit(f.connected, { ...f.agent, allowedRepositoryRoots: [] })).rejects.toThrow()
    await f.post(f.draft)
    const other = join(f.project, 'other')
    await mkdir(other)
    await f.connect(other)
    await expect(inspectLocalGit({ ...f.connected, privateWorkspace: other }, f.agent)).rejects.toThrow()
    f.git('init', '-q', other)
    await f.tick('2026-09-30T12:15:00Z'); await f.tick('2026-09-30T12:30:00Z')
    expect(await f.notices()).toEqual([expect.stringContaining('不可用')])
    await f.connect(f.project)
    await f.tick('2026-09-30T12:45:00Z')
    expect((await f.notices())[0]).toContain('巡检恢复')
    expect(await f.wakes()).toHaveLength(0)
  })
  it('checks a registered worktree but refuses external filter drivers', async () => {
    const f = await setup()
    const linked = join(f.project, 'linked')
    f.git('worktree', 'add', '-q', '-b', 'test-link', linked)
    expect((await inspectLocalGit({ ...f.connected, privateWorkspace: linked }, f.agent)).summary).toContain('test-link')
    f.git('config', 'filter.example.clean', 'false')
    await expect(inspectLocalGit(f.connected, f.agent)).rejects.toThrow('过滤器')
  })
  async function reviewSetup(empty = false) {
    const f = await setup(empty)
    const calls: import('../ports/model-client.js').ModelRequest[] = []
    const result = { text: '{"findings":[]}', interrupted: false }
    f.deps.peerModels = { roles: () => undefined, client: { provider: 'test', model: 'fake', async *stream(request) {
      await request.beforeProviderDispatch?.()
      calls.push(request)
      yield { kind: 'assistant_text_delta', text: result.text }
      if (!result.interrupted) yield { kind: 'completed', stopReason: 'stop' }
    } } }
    const file = join(f.project, 'example.ts')
    if (!empty) {
      await writeFile(file, 'export const foo = 1')
      f.git('add', 'example.ts'); f.git('commit', '-qm', 'base')
    }
    const preview = async () => (await f.post({ trial: 'git', review: true, expectedWorkspace: f.project }, '/preview') as {
      review: { consent: string; count: number; skipped: number; model: string } }).review
    const token = await preview()
    const draft = { ...f.draft, reviewConsent: token.consent }
    expect(token.model).toContain('fake')
    expect(calls).toHaveLength(0)
    expect(await f.post(draft, '/preview')).toMatchObject({ planned: 96, over: true })
    const { reminder } = await f.post(draft) as { reminder: { reminderId: string } }
    const get = () => f.read(reminder.reminderId)
    return { ...f, file, result, calls, preview, get }
  }
  it('reviews the first commit after enabling on an unborn branch, but not the unchanged next tick', async () => {
    const f = await reviewSetup(true)
    await writeFile(f.file, 'export const initial = 1')
    f.git('add', 'example.ts'); f.git('commit', '-qm', 'first commit')
    await f.tick('2026-09-30T12:15:00Z')
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].history[0]).toMatchObject({ kind: 'user_message', text: expect.stringContaining('initial = 1') })
    await f.tick('2026-09-30T12:30:00Z')
    expect(f.calls).toHaveLength(1)
  })
  it('retries a stream that ends without completion even when the partial payload parses', async () => {
    const f = await reviewSetup()
    await writeFile(f.file, 'export const foo = 7')
    f.result.interrupted = true
    await f.tick('2026-09-30T12:15:00Z')
    expect((await f.get()).history?.[0].status).toBe('failed')
    f.result.interrupted = false
    await f.tick('2026-09-30T12:30:00Z')
    expect(f.calls).toHaveLength(2)
    expect((await f.get()).history?.[0].status).toBe('silent')
  })
  it('sends only bounded tracked code deltas, notices same-status edits and does not repeat on commit', async () => {
    const f = await reviewSetup()
    await f.tick('2026-09-30T12:15:00Z')
    expect(f.calls).toHaveLength(0)
    await writeFile(f.file, 'export const foo = 2')
    await writeFile(join(f.project, 'private.ts'), 'const password = "do-not-send"')
    await writeFile(join(f.project, 'untracked.ts'), 'do-not-send')
    f.git('add', 'private.ts')
    expect(await f.preview()).toMatchObject({ count: 1, skipped: 1 })
    expect(f.calls).toHaveLength(0)
    await f.tick('2026-09-30T12:30:00Z')
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]).toMatchObject({ tools: [], privateModelUtility: true, prefix: [], model: 'fake' })
    expect(JSON.stringify(f.calls[0].history)).toContain('foo = 2')
    expect(JSON.stringify(f.calls[0].history)).not.toContain('do-not-send')
    expect(JSON.stringify(await f.get())).not.toContain('foo = 2')
    expect(await f.notices()).toHaveLength(0)
    await f.tick('2026-09-30T12:45:00Z')
    expect(f.calls).toHaveLength(1)
    f.result.text = '{"findings":[{"file":1,"issue":"回归风险","suggestion":"增加边界测试"}]}'
    await writeFile(f.file, 'export const foo = 3')
    await f.tick('2026-09-30T13:00:00Z')
    expect(f.calls).toHaveLength(2)
    expect(await f.notices()).toEqual([expect.stringContaining('example.ts：回归风险')])
    f.git('add', 'example.ts'); f.git('commit', '-qm', 'commit already reviewed')
    await f.tick('2026-09-30T13:15:00Z')
    expect(f.calls).toHaveLength(2)
    await writeFile(f.file, 'export const foo = 4')
    f.git('add', 'example.ts'); f.git('commit', '-qm', 'new change')
    await f.tick('2026-09-30T13:30:00Z')
    expect(f.calls).toHaveLength(3)
    expect(await f.notices()).toHaveLength(1)
    expect(await f.wakes()).toHaveLength(0)
  })
  it('rejects stale review consent and blocks switched models, projects and exhausted budgets', async () => {
    const f = await reviewSetup()
    await writeFile(f.file, 'export const foo = 42')
    const model = f.deps.model
    f.deps.model = () => ({ model: 'other', providerId: 'test' })
    await f.tick('2026-09-30T12:15:00Z')
    expect((await f.get()).gitReview?.issue).toBe('blocked')
    f.deps.model = model
    await seedFires(f, new Date().toISOString())
    await f.tick('2026-09-30T12:30:00Z')
    expect((await f.get()).history?.[0].status).toBe('fire_budget')
    await f.connect(f.root)
    await f.tick('2026-09-30T12:45:00Z')
    expect((await f.get()).repository?.unavailable).toBe(true)
    expect(f.calls).toHaveLength(0)
  })
  it('keeps the cursor on failed output and never sends a queued review after pause', async () => {
    const f = await reviewSetup()
    await writeFile(f.file, 'export const foo = 123')
    f.result.text = 'not json'
    await f.tick('2026-09-30T12:15:00Z')
    expect((await f.get()).history?.[0].status).toBe('failed')
    f.result.text = '{"findings":[]}'
    await f.tick('2026-09-30T12:30:00Z')
    expect((await f.get()).history?.[0].status).toBe('silent')
    expect(f.calls).toHaveLength(2)
    await writeFile(f.file, 'export const foo = 456')
    const jobs: import('./local-git-review.js').ReviewJob[] = []
    await fireDueRoomReminders(f.deps, f.service, '2026-09-30T12:45:00Z', job => jobs.push(job))
    expect(jobs).toHaveLength(1)
    await updateRoomReminder(f.store, f.room.id, jobs[0].id, { paused: true, clientRequestId: 'pause' })
    await (await import('./local-git-review.js')).runGitReview(f.deps, jobs[0])
    expect(f.calls).toHaveLength(2)
  })
  it('counts conflicts and cached divergence without interpreting a filename as status', () => {
    const summary = gitSummary('# branch.oid 0123456789\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +3 -2\0u UU test\0? file\n? name\0')
    expect(summary.summary).toContain('冲突 1 · 已暂存 0 · 未暂存 0 · 未跟踪 1')
    expect(summary.summary).toContain('领先 3 · 落后 2')
    expect(() => gitSummary('')).toThrow()
  })
})
