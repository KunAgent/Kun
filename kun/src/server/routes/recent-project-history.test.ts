import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { zstdCompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HistoryReferenceService } from '../../history/history-reference-service.js'
import type { ThreadService } from '../../services/thread-service.js'
import type { JsonResponse } from '../response.js'
import { Router } from '../router.js'
import { registerHistoryReferenceRoutes } from './register-history-reference-routes.js'
import type { ServerRuntime } from './server-runtime.js'

describe('automatic project history', () => {
  let root: string, cwd: string, router: Router, historyReferences: HistoryReferenceService
  const create = vi.fn()
  const enabledFor = vi.fn(() => true)
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'recent-history-'))
    cwd = join(root, 'project one')
    router = new Router()
    historyReferences = new HistoryReferenceService({
      dataDir: join(root, 'kun'), claudeHome: root, opencodeHome: root, codexHome: root,
      enabled: () => false, enabledFor, defaultModel: () => ({ model: 'test' }),
      threadService: { create } as unknown as ThreadService
    })
    registerHistoryReferenceRoutes(router, { runtimeToken: 'test', historyReferences } as ServerRuntime)
  })
  afterEach(async () => {
    historyReferences.stopProjectWatch()
    expect(create).not.toHaveBeenCalled()
    enabledFor.mockReturnValue(true)
    await rm(root, { recursive: true, force: true })
  })
  async function get(provider: string, query = new URLSearchParams({ cwd, recent: 'true' }).toString()) {
    const path = `/v1/history-sources/${provider}/sessions`
    const match = router.match('GET', path)!
    const response = await match.handler(new Request(`http://local.test${path}?${query}`, {
      headers: { authorization: 'Bearer test' }
    }), { params: match.params }) as JsonResponse
    return { status: response.status, ...JSON.parse(response.body) }
  }

  it('requires an enabled source and a specific project, never a manual source path', async () => {
    expect((await get('codex', 'recent=true')).status).toBe(400)
    expect((await get('opencode', 'recent=true&cwd=%2Fwork&path=%2Fother')).status).toBe(400)
    enabledFor.mockReturnValue(false)
    expect((await get('claude-code')).status).toBe(403)
  })

  it('bounds the Codex list and does not fall back to a global rollout scan for an empty project query', async () => {
    await mkdir(join(root, 'sessions'))
    const path = join(root, 'sessions', 'rollout.jsonl')
    await writeFile(path, JSON.stringify({ type: 'session_meta', payload: { id: 'file', cwd, title: 'Local' } }) + '\n')
    expect((await get('codex')).sessions).toMatchObject([{ sessionId: 'file', title: 'Local' }])
    const db = new DatabaseSync(join(root, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, updated_at INTEGER, archived INTEGER)')
      const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)')
      insert.run('other', path, root, 99, 0)
      insert.run('archived', path, cwd, 98, 1)
      expect((await get('codex')).sessions).toEqual([])
      for (let i = 0; i < 25; i++) insert.run(`item-${i}`, path, cwd, i, 0)
      const result = await get('codex')
      expect(result.sessions).toHaveLength(20)
      expect(result.sessions[0].sessionId).toBe('item-24')
    } finally { db.close() }
  })

  it('continues past 40 newer unrelated rollouts without losing previous matches or missing new files', async () => {
    const dir = join(root, 'sessions', '2026', '01', '02')
    await mkdir(dir, { recursive: true })
    const put = async (id: string, workspace: string) => writeFile(join(dir, `${id}.jsonl`),
      JSON.stringify({ type: 'session_meta', payload: { id, cwd: workspace } }) + '\n')
    await put('000', cwd)
    for (let n = 1; n <= 40; n++) await put(String(n).padStart(3, '0'), root)
    expect((await get('codex')).sessions).toEqual([])
    await put('041', cwd)
    const ids = async () => (await get('codex')).sessions.map((row: { sessionId: string }) => row.sessionId).sort()
    expect(await ids()).toEqual(['000', '041'])
    expect(await ids()).toEqual(['000', '041'])
    await rm(join(dir, '000.jsonl'))
    expect(await ids()).toEqual(['041'])
  })

  it('reports an unavailable Codex index as a failed refresh, not a successful empty result', async () => {
    const db = new DatabaseSync(join(root, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT); BEGIN EXCLUSIVE')
      expect((await get('codex')).status).not.toBe(200)
      db.exec('ROLLBACK')
      expect(await get('codex')).toMatchObject({ status: 200, sessions: [] })
    } finally { db.close() }
  })

  it('updates the cached Codex path when a rollout is compressed without a database write', async () => {
    const dir = join(root, 'sessions')
    await mkdir(dir)
    const path = join(dir, 'rollout.jsonl')
    const data = JSON.stringify({ type: 'session_meta', payload: { id: 'same', cwd } }) + '\n'
    await writeFile(path, data)
    const db = new DatabaseSync(join(root, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT)')
      db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('same', path, cwd)
    } finally { db.close() }
    expect((await get('codex')).sessions[0].path).toBe(path)
    expect((await get('codex')).sessions[0].path).toBe(path)
    await writeFile(path + '.zst', zstdCompressSync(Buffer.from(data)))
    await rm(path)
    const [compressed] = (await get('codex')).sessions
    expect(compressed.path).toBe(path + '.zst')
    expect((await historyReferences.preview({ path: compressed.path })).session.sessionId).toBe('same')
    await writeFile(path, data)
    expect((await get('codex')).sessions[0].path).toBe(path)
  })

  it('checks Claude cwd even for matching project slugs and does not cache a partial title as a full one', async () => {
    const directory = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    await mkdir(directory, { recursive: true })
    const user = { type: 'user', sessionId: 'main', cwd, message: { role: 'user', content: 'Hello' } }
    await writeFile(join(directory, 'main.jsonl'), [user, { type: 'assistant', message: { content: 'x'.repeat(300000) } },
      { type: 'custom-title', customTitle: 'Complete title' }].map(value => JSON.stringify(value)).join('\n') + '\n')
    await writeFile(join(directory, 'other.jsonl'), JSON.stringify({ ...user, sessionId: 'other', cwd: cwd.replace(' ', '-') }) + '\n')
    expect((await get('claude-code')).sessions).toMatchObject([{ sessionId: 'main', title: 'Hello' }])
    expect((await get('claude-code', new URLSearchParams({ cwd }).toString())).sessions).toMatchObject([{ title: 'Complete title' }])
  })

  it('probes one oversized Claude start per refresh without caching incomplete or foreign rows', async () => {
    const dir = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    await mkdir(dir, { recursive: true })
    const line = (sessionId: string, workspace = cwd) => JSON.stringify({ type: 'user', sessionId, cwd: workspace,
      message: { role: 'user', content: sessionId + 'x'.repeat(300000) } }) + '\n'
    await writeFile(join(dir, 'plain.jsonl'), line('plain'))
    await writeFile(join(dir, 'packed.jsonl.zst'), zstdCompressSync(Buffer.from(line('packed'))))
    expect((await get('claude-code')).sessions).toHaveLength(1)
    const rows = (await get('claude-code')).sessions
    expect(rows.map((row: { sessionId: string }) => row.sessionId).sort()).toEqual(['packed', 'plain'])
    expect(rows.every((row: { title: string }) => row.title.length === 120)).toBe(true)
    await writeFile(join(dir, 'wrong.jsonl'), line('wrong', cwd.replace(' ', '-')))
    expect((await get('claude-code')).sessions).toHaveLength(2)
  })

  it('picks up Claude edits on the next focus interval and drops removed sessions', async () => {
    const dir = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    await mkdir(dir, { recursive: true })
    const path = join(dir, 'main.jsonl')
    const put = (content: string) => writeFile(path, JSON.stringify({ type: 'user', sessionId: 'main', cwd, message: { role: 'user', content } }) + '\n')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      await put('Before')
      expect((await get('claude-code')).sessions[0].title).toBe('Before')
      await put('New question')
      clock.mockReturnValue(now + 5000)
      expect((await get('claude-code')).sessions[0].title).toBe('New question')
      await rm(path)
      expect((await get('claude-code')).sessions).toEqual([])
    } finally { clock.mockRestore() }
  })

  it('invalidates a full, watched Claude list when an older transcript is appended', async () => {
    const dir = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    await mkdir(dir, { recursive: true })
    const line = (sessionId: string) => JSON.stringify({ type: 'user', sessionId, cwd,
      message: { role: 'user', content: sessionId } }) + '\n'
    const older = join(dir, 'older.jsonl')
    await writeFile(older, line('older'))
    const newer = join(dir, 'newer.jsonl')
    await writeFile(newer, line('newer'))
    // Distinct mtimes even on filesystems where both writes share a clock tick.
    const now = Date.now() / 1000
    await utimes(older, now - 4, now - 4)
    await utimes(newer, now - 2, now - 2)
    const query = new URLSearchParams({ cwd, recent: 'true', limit: '1' }).toString()
    const latest = async () => (await get('claude-code', query)).sessions[0].title
    expect(await latest()).toBe('newer')
    await appendFile(older, JSON.stringify({ type: 'custom-title', customTitle: 'Just resumed' }) + '\n')
    await vi.waitFor(async () => expect(await latest()).toBe('Just resumed'), { timeout: 2500 })
    historyReferences.stopProjectWatch()
    await appendFile(older, JSON.stringify({ type: 'custom-title', customTitle: 'While stopped' }) + '\n')
    expect(await latest()).toBe('While stopped')
  })

  it('only returns top-level, unarchived OpenCode sessions from the selected project', async () => {
    const db = new DatabaseSync(join(root, 'opencode.db'))
    try {
      db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE session (id TEXT, title TEXT, directory TEXT, parent_id TEXT, time_updated INTEGER, time_archived INTEGER);
        CREATE TABLE message (id TEXT, session_id TEXT, data TEXT);
        CREATE TABLE part (id TEXT, session_id TEXT, data TEXT)`)
      const insert = db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, 123, ?)')
      insert.run('main', 'Question', cwd, null, null)
      insert.run('other', 'Other', root, null, null)
      insert.run('old', 'Archived', cwd, null, 12)
      insert.run('child', 'Task', cwd, 'main', null)
      expect((await get('opencode')).sessions).toMatchObject([{ sessionId: 'main', sourceKind: 'sqlite', title: 'Question' }])
      db.exec("UPDATE session SET title = 'New title' WHERE id = 'main'")
      expect((await get('opencode')).sessions[0].title).toBe('New title')
      db.exec("UPDATE session SET time_archived = 42 WHERE id = 'main'")
      expect((await get('opencode')).sessions).toEqual([])
    } finally { db.close() }
  })
})
