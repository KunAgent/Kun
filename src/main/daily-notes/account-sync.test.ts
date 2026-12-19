import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KunAccountState } from '../../shared/kun-account'

const mocks = vi.hoisted(() => ({ directory: '', fetch: vi.fn(), entitlements: vi.fn(), dialog: vi.fn() }))
vi.mock('electron', () => ({
  app: { getVersion: () => '0.4.10', getPath: () => mocks.directory, on: vi.fn() },
  net: { fetch: mocks.fetch }, dialog: { showMessageBox: mocks.dialog }, shell: {}
}))
vi.mock('../account-entitlements', () => ({ readAccountEntitlements: mocks.entitlements }))

const day = '2026-11-30'
const legacy = '私人日记，不上传\n\n- [ ] 本机待办\n'
let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
  await rm(mocks.directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

async function setup(member: boolean) {
  vi.resetModules()
  mocks.directory = await mkdtemp(join(tmpdir(), 'kun-todo-auto-'))
  const id = randomUUID()
  const localPath = join(mocks.directory, 'daily-notes')
  await mkdir(localPath)
  await writeFile(join(localPath, `${day}.md`), legacy)
  mocks.entitlements.mockResolvedValue({ userId: id, features: { todoCloudSync: member } })
  const sent: unknown[] = []
  mocks.fetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (new URL(url).pathname.endsWith('/changes')) {
      return Response.json({ items: [], caughtUp: true, hasMore: false, nextCursor: 'test-cursor' })
    }
    if (new URL(url).pathname.endsWith('/push')) {
      const { operations } = JSON.parse(String(init.body))
      sent.push(...operations)
      return Response.json({ results: operations.map((op: { opId: string; changes: { taskId: string }[] }) => ({
        opId: op.opId, status: 'applied', outcome: 'applied', code: 'ok',
        versions: op.changes.map(change => ({ taskId: change.taskId, rev: '1' }))
      })) })
    }
    throw new Error('Unexpected test request')
  })
  const sync = await import('./account-sync')
  let publish: (value: KunAccountState) => void = () => {}
  const access = {
    getState: async (): Promise<KunAccountState> => ({
      status: 'authenticated', error: null, user: { id, email: 'fixture@example.test', name: 'Fixture', avatarUrl: null }
    }),
    accessToken: async () => 'fixture-token', expire: async () => {},
    onState: (fn: typeof publish) => { publish = fn; return () => {} }
  }
  cleanup = async () => { publish({ status: 'anonymous', user: null, error: null }); await sync.syncAccountNotes() }
  return { sync, access, sent, id, localPath }
}

describe('automatic account todo synchronization', () => {
  it('merges local todos on startup without a dialog, preserves the source, and does not import twice', async () => {
    const { sync, access, sent, id, localPath } = await setup(true)
    const accountPath = join(mocks.directory, 'account-todos', id, 'daily-notes')
    await mkdir(accountPath, { recursive: true })
    await writeFile(join(accountPath, `${day}.md`), '账号笔记，同日保留\n')
    sync.attachTodoAccount(access)
    await sync.cloudStatus()
    await sync.syncAccountNotes()
    expect(await sync.cloudStatus()).toMatchObject({ enabled: true, bound: true, pending: 0, lastSync: expect.any(Number) })
    expect(mocks.dialog).not.toHaveBeenCalled()
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent)).toContain('本机待办')
    expect(JSON.stringify(sent)).not.toContain('私人日记')
    expect(await readFile(join(localPath, `${day}.md`), 'utf8')).toBe(legacy)
    expect(await readFile(join(accountPath, `${day}.md`), 'utf8')).toContain('账号笔记，同日保留')
    await sync.syncAccountNotes()
    expect(sent).toHaveLength(1)
    for (const [, init] of mocks.fetch.mock.calls) {
      expect(new Headers(init.headers).get('X-Kun-Version')).toBe('0.4.10')
    }
    await sync.configureTodoSync('pause', (await sync.cloudStatus()).identity!)
    await sync.syncAccountNotes()
    expect(await sync.cloudStatus()).toMatchObject({ enabled: false, bound: true })
  })

  it('does not import or contact the todo API without membership entitlement', async () => {
    const { sync, access, sent } = await setup(false)
    sync.attachTodoAccount(access)
    await sync.cloudStatus()
    await sync.syncAccountNotes()
    expect(await sync.cloudStatus()).toMatchObject({ enabled: false, bound: false, pause: 'vip_todo_cloud_sync_required' })
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.dialog).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })
})
