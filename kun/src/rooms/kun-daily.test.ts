import { execFileSync } from 'node:child_process'
import { readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { quickCreateAgent } from '../agents/agent-chat-entry.js'
import { AgentIdentityService } from '../agents/agent-identity-service.js'
import type { DailyPolicy } from '../contracts/kun-daily.js'
import type { Room, RoomMessage } from '../contracts/rooms.js'
import { workbenchFixture, type WorkbenchFixture } from '../workbench-bridge/workbench-test-support.js'
import { dailyStep, dailyView, setDailyPolicy } from './kun-daily.js'
import { dailyChecks } from './kun-daily-checks.js'
import { kunRoomId as roomId } from './room-projects.js'
import { putRoomDocument } from './room-service.js'

let f: WorkbenchFixture, root: string, now: Date
const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
  cwd: root, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
})
const save = (file: string, value: string) => writeFile(join(root, file), value)
const read = (file: string) => readFile(join(root, file), 'utf8')
const view = () => dailyView(f.deps, roomId, now)
const lane = <T>(op: () => Promise<T>) => op()
const step = () => dailyStep(f.deps, lane, new AbortController().signal, now)
async function drain() {
  for (let i = 0; i < 64; i++) if (!await step()) return view()
  throw new Error('daily queue did not settle')
}
async function policy(mode: DailyPolicy['mode']) {
  const { scope, revision } = await view()
  await setDailyPolicy(f.deps, { roomId, scope, revision, mode }, now)
}
async function patch(patch: Partial<Room>) {
  const row = (await f.store.get<Room>('room', roomId))!
  await putRoomDocument(f.store, 'room', roomId, roomId, { ...row.value, ...patch, revision: row.revision + 1 }, row)
}
async function seed(files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) await save(file, text)
  git('add', '--', ...Object.keys(files))
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
}
const reports = () => f.store.list<RoomMessage>('message', { roomId })
beforeEach(async () => {
  f = await workbenchFixture()
  root = await f.makeDirectory('project')
  git('init', '-q')
  now = new Date(2026, 2, 5, 9, 30)
  await quickCreateAgent(new AgentIdentityService(f.store, () => ({})), { clientRequestId: 'kun' }, true)
  await patch({ privateWorkspace: root })
})
afterEach(async () => { vi.restoreAllMocks(); await f.cleanup() })

describe('Kun daily local work', () => {
  it('plans without a panel, reports once, and only repairs in priority order with a standing grant', async () => {
    await seed({ 'a.ts': 'const isMissing = x === NaN', 'b.test.ts': `it.only('one', () => {})`,
      'config.json': '{"name":"example",}', 'broken.ts': '<<<<<<< left\na\n=======\nb\n>>>>>>> right', 'secrets.json': '[1,]' })
    const first = await drain()
    expect(first).toMatchObject({ mode: 'observe', status: 'ready', inspected: 4, canRepair: true })
    expect(first.items.map(j => j.rule)).toEqual(['conflict', 'json', 'focused', 'nan'])
    expect(first.items.map(j => j.block)).toEqual(['manual', 'permission', 'permission', 'permission'])
    expect(await read('config.json')).toContain(',}')
    expect(JSON.stringify(await f.store.list('kun_daily'))).not.toContain('const isMissing')
    now.setHours(14)
    await drain()
    expect(await reports()).toHaveLength(1)
    await policy('repair')
    const completed = await drain()
    expect(completed.items.filter(i => i.phase === 'verified').map(i => i.rule)).toEqual(['json', 'focused', 'nan'])
    expect(await read('config.json')).toBe('{"name":"example"}')
    expect(await read('b.test.ts')).toBe(`it('one', () => {})`)
    expect(await read('a.ts')).toBe('const isMissing = (Number.isNaN(x))')
    expect(await read('secrets.json')).toBe('[1,]')
    expect((await reports()).map(m => m.value.body).join('')).toContain('静态复验 3 项')
    expect(await step()).toBe(false)
    expect(await reports()).toHaveLength(2)
  })

  it('does not overwrite edits, staged changes or symlinks and rechecks the project and the grant', async () => {
    await seed({ 'live.json': '[1,]', 'staged.json': '[2,]', 'link.json': '[3,]' })
    await save('staged.json', '[4,]'); git('add', 'staged.json')
    await rename(join(root, 'link.json'), join(root, 'other.json'))
    await symlink(join(root, 'other.json'), join(root, 'link.json'))
    await policy('repair')
    for (let n = 0; n < 4; n++) await step()
    expect((await view()).items[0].phase).toBe('working')
    await save('live.json', '[5,]')
    expect((await drain()).items.map(i => i.block)).toEqual(['modified', 'modified'])
    expect(await read('live.json')).toBe('[5,]')
    expect(await read('staged.json')).toBe('[4,]')
    expect(await read('other.json')).toBe('[3,]')
    const { scope, revision } = await view()
    await patch({ privateContextGeneration: 8 })
    expect(await view()).toMatchObject({ mode: 'observe', items: [] })
    await expect(setDailyPolicy(f.deps, { scope, revision, mode: 'repair', roomId })).rejects.toThrow()
    await expect(dailyView(f.deps, f.room.id)).rejects.toThrow()
  })

  it('pauses mid-flight, rejects stale writes, carries unfinished work, and continues after bounded retries', async () => {
    await seed({ 'a.json': '[0,]', 'b.json': '[2,]' })
    await policy('repair')
    for (let n = 0; n < 4; n++) await step()
    const { scope, revision } = await view()
    await policy('paused')
    await expect(setDailyPolicy(f.deps, { scope, revision, roomId, mode: 'repair' })).rejects.toThrow()
    expect(await step()).toBe(false)
    expect(await read('a.json')).toBe('[0,]')
    now.setDate(6)
    await policy('repair')
    await rename(join(root, 'a.json'), join(root, 'moved.json'))
    await step()
    expect((await view()).items[0].phase).toBe('retry')
    await rename(join(root, 'moved.json'), join(root, 'a.json'))
    const done = await drain()
    expect(done.items.map(j => j.phase)).toEqual(['verified', 'verified'])
    expect(done.items.find(j => j.path === 'a.json')!.events.map(e => e.kind)).toEqual(expect.arrayContaining(['carried', 'retry', 'checking', 'verified']))
    now.setDate(7)
    expect((await drain()).items).toEqual([])
  })

  it('honors withdrawal after preflight even when the queued write reaches the room lane first', async () => {
    await seed({ 'a.json': '[0,]' })
    await policy('repair')
    for (let n = 0; n < 4; n++) await step()
    const withdraw = async <T>(op: () => Promise<T>) => {
      await policy('observe')
      return op()
    }
    await expect(dailyStep(f.deps, withdraw, new AbortController().signal, now)).rejects.toThrow('deferred')
    expect(await drain()).toMatchObject({ mode: 'observe', items: [{ phase: 'blocked', block: 'permission' }] })
    expect(await read('a.json')).toBe('[0,]')
    expect(await reports()).toHaveLength(1)
    expect((await reports())[0].value.body).toContain('日常巡视')
  })

  it('distinguishes equal-sized results on consecutive days without repeating unchanged holds', async () => {
    await seed({ 'a.json': '[0,]', 'manual.json': '[,,]' })
    await policy('repair')
    await drain()
    expect(await reports()).toHaveLength(1)
    now.setDate(6)
    await seed({ 'b.json': '[2,]' })
    expect((await drain()).items).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'b.json', phase: 'verified' })]))
    expect(await reports()).toHaveLength(2)
    now.setDate(7)
    await drain()
    expect(await reports()).toHaveLength(2)
    now.setHours(14)
    await save('manual.json', '[]')
    expect((await drain()).items).toHaveLength(0)
    now.setHours(18)
    await save('manual.json', '[,,]')
    await drain()
    expect(await reports()).toHaveLength(3)
  })

  it('replays a lost receipt by checking the written bytes and does not reapply the patch', async () => {
    await seed({ 'a.json': '[0,]' })
    await policy('repair')
    for (let n = 0; n < 4; n++) await step()
    vi.spyOn(f.store, 'commit').mockRejectedValueOnce(new Error('power off'))
    await expect(step()).rejects.toThrow('power off')
    expect(await read('a.json')).toBe('[0]')
    expect((await view()).items[0].phase).toBe('working')
    expect((await drain()).items[0]).toMatchObject({ phase: 'verified', attempts: 1 })
    expect(await reports()).toHaveLength(1)
  })

  it('counts an unfinished write carried across midnight against the new day’s limit', async () => {
    await seed(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${i}.json`, '[0,]'])))
    await policy('repair')
    for (let n = 0; n < 4; n++) await step()
    expect((await view()).items[0].phase).toBe('working')
    now.setDate(6)
    const done = await drain()
    expect(done.items.filter(i => i.phase === 'verified')).toHaveLength(5)
    expect(done.items.find(i => i.path === '5.json')?.block).toBe('budget')
    expect(await read('5.json')).toBe('[0,]')
  })

  it('respects the daily cap and resumes the rest the next local day', async () => {
    await seed(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${i}.json`, '[0,]'])))
    await policy('repair')
    const done = await drain()
    expect(done.items.filter(i => i.phase === 'verified')).toHaveLength(5)
    expect(done.items[5].block).toBe('budget')
    now.setDate(6)
    expect((await drain()).items).toMatchObject([{ phase: 'verified', path: '5.json' }])
  })

  it('never executes source, treats ambiguous constructs as manual, and respects shadowing', async () => {
    expect(await dailyChecks('a.ts', 'const NaN = 3; if (value === NaN) {}')).toEqual([])
    expect(await dailyChecks('a.ts', 'const s = "it.only()"; // x === NaN')).toEqual([])
    expect(await dailyChecks('a.json', '[1,,]')).toEqual([{ rule: 'json', line: 0, count: 1 }])
    expect(await dailyChecks('a.ts', `switch(x){case 'a':f();case 'a':g()}`)).toEqual([{ rule: 'duplicateCase', line: 1, count: 1 }])
  })
})
