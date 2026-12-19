import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DailyNoteFiles } from '../../../../kun/src/adapters/file/daily-note-files'
import { AccountNotebook } from '../../../../kun/src/adapters/file/account-notes/account-notebook'
import { UNDATED_NOTE_DAY } from '../../../../kun/src/contracts/daily-notes'
import { parseDailyNoteTasks } from '../../../../kun/src/contracts/daily-notes-markdown'
import { defaultDidaSyncConfig } from '../../../shared/daily-notes-dida365'
import { DailyNotesOrganizationStore } from '../organization-store'
import { DailyNotesStore } from '../store'
import { DidaApiError, DidaClient, type DidaProject, type DidaTask } from './client'
import { DidaCredentialStore, type StoredDidaCredential } from './credential-store'
import { didaTaskUuid, formatDidaDate } from './mapper'
import { DidaOAuthCoordinator, refreshDidaOAuthToken } from './oauth-flow'
import { buildDidaEditRequest, DidaSyncService } from './service'
import { DidaSyncEngine, type DidaNotebookAdapter } from './sync-engine'
import { DidaSyncStore } from './sync-store'

class FakeDidaServer {
  projects = new Map<string, DidaProject>()
  tasks = new Map<string, DidaTask>()
  inboxProjectId = 'inbox999001'
  completedEndpointMode: 'post' | 'get-fallback' | 'unsupported' = 'post'
  calls: Array<{ method: string; url: string; body?: unknown }> = []
  nextId = 100

  constructor() {
    this.projects.set('proj_work', { id: 'proj_work', name: 'Work', color: '#4772fa', closed: false })
  }

  createFetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString()
      const parsed = new URL(url)
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      this.calls.push({ method, url, body })

      if (parsed.pathname === '/open/v1/project' && method === 'GET') {
        return jsonResponse([...this.projects.values()])
      }
      if (parsed.pathname === '/open/v1/project' && method === 'POST') {
        const id = `proj_${++this.nextId}`
        const project: DidaProject = { id, name: String(body?.name ?? 'Untitled'), closed: false }
        this.projects.set(id, project)
        return jsonResponse(project)
      }
      const projectDataMatch = /^\/open\/v1\/project\/([^/]+)\/data$/.exec(parsed.pathname)
      if (projectDataMatch && method === 'GET') {
        const requestedId = decodeURIComponent(projectDataMatch[1]!)
        const isInbox = requestedId === 'inbox' || requestedId === this.inboxProjectId
        const openTasks = [...this.tasks.values()].filter(task => {
          if (task.status === 2) return false
          return isInbox ? task.projectId === this.inboxProjectId : task.projectId === requestedId
        })
        return jsonResponse({
          project: isInbox
            ? { id: this.inboxProjectId, name: 'Inbox' }
            : this.projects.get(requestedId),
          tasks: openTasks
        })
      }
      if (parsed.pathname === '/open/v1/task/completed' && method === 'POST') {
        if (this.completedEndpointMode !== 'post') {
          return new Response('Not Found', { status: 404 })
        }
        const projectIds = new Set<string>(Array.isArray(body?.projectIds) ? body.projectIds : [])
        const completed = [...this.tasks.values()].filter(task => {
          if (task.status !== 2) return false
          return projectIds.has(task.projectId) || (projectIds.has('inbox') && task.projectId === this.inboxProjectId)
        })
        return jsonResponse(completed)
      }
      const perProjectCompleted = /^\/open\/v1\/project\/([^/]+)\/task\/completed$/.exec(parsed.pathname)
      if (perProjectCompleted && method === 'GET') {
        if (this.completedEndpointMode !== 'get-fallback') {
          return new Response('Not Found', { status: 404 })
        }
        const pid = decodeURIComponent(perProjectCompleted[1]!)
        const isInbox = pid === 'inbox' || pid === this.inboxProjectId
        const completed = [...this.tasks.values()].filter(task => {
          if (task.status !== 2) return false
          return isInbox ? task.projectId === this.inboxProjectId : task.projectId === pid
        })
        return jsonResponse(completed)
      }
      const singleTaskMatch = /^\/open\/v1\/project\/([^/]+)\/task\/([^/]+)$/.exec(parsed.pathname)
      if (singleTaskMatch && method === 'GET') {
        const tid = decodeURIComponent(singleTaskMatch[2]!)
        const task = this.tasks.get(tid)
        if (!task) return new Response('Not Found', { status: 404 })
        return jsonResponse(task)
      }
      if (singleTaskMatch && method === 'DELETE') {
        const tid = decodeURIComponent(singleTaskMatch[2]!)
        this.tasks.delete(tid)
        return new Response(null, { status: 204 })
      }
      const completeMatch = /^\/open\/v1\/project\/([^/]+)\/task\/([^/]+)\/complete$/.exec(parsed.pathname)
      if (completeMatch && method === 'POST') {
        const tid = decodeURIComponent(completeMatch[2]!)
        const existing = this.tasks.get(tid)
        if (!existing) return new Response('Not Found', { status: 404 })
        existing.status = 2
        existing.completedTime = formatDidaDate(new Date())
        return new Response(null, { status: 200 })
      }
      if (parsed.pathname === '/open/v1/task' && method === 'POST') {
        const id = `task_${++this.nextId}`
        const projectId = body?.projectId || this.inboxProjectId
        const items = Array.isArray(body?.items)
          ? body.items.map((item: Record<string, unknown>, idx: number) => ({
              ...item,
              id: typeof item.id === 'string' && item.id ? item.id : `item_${id}_${idx}`
            }))
          : undefined
        const task: DidaTask = {
          ...body,
          id,
          projectId,
          status: 0,
          ...(items ? { items } : {})
        }
        this.tasks.set(id, task)
        return jsonResponse(task)
      }
      const updateTaskMatch = /^\/open\/v1\/task\/([^/]+)$/.exec(parsed.pathname)
      if (updateTaskMatch && method === 'POST') {
        const tid = decodeURIComponent(updateTaskMatch[1]!)
        const existing = this.tasks.get(tid)
        if (!existing) return new Response('Not Found', { status: 404 })
        const items = Array.isArray(body?.items)
          ? body.items.map((item: Record<string, unknown>, idx: number) => ({
              ...item,
              id: typeof item.id === 'string' && item.id ? item.id : `item_${tid}_${idx}`
            }))
          : existing.items
        const next: DidaTask = {
          ...existing,
          ...body,
          id: tid,
          projectId: body?.projectId || existing.projectId,
          ...(items !== undefined ? { items } : {})
        }
        // Mimic Dida365 omitting cleared null date fields in its returned task payload.
        if (body?.startDate === null) delete next.startDate
        if (body?.dueDate === null) delete next.dueDate
        this.tasks.set(tid, next)
        return jsonResponse(next)
      }

      return new Response(`Unhandled ${method} ${parsed.pathname}`, { status: 404 })
    }) as typeof fetch
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function createLocalNotebookAdapter(store: DailyNotesStore): DidaNotebookAdapter {
  return {
    directory: store.getDirectory(),
    isAccountNotebook: false,
    listPageKeys: () => store.listPageKeys(),
    readPage: async day => (await store.read(day)).markdown,
    applyPageMutation: async (days, mutate) => {
      await store.edit(buildDidaEditRequest(days), days, mutate)
    },
    notifyPagesChanged: () => undefined,
    notifyOrganizationChanged: () => undefined
  }
}

describe('undated inbox task pool storage', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kun-undated-pool-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('reads and writes inbox.md via DailyNoteFiles while keeping listDays strictly dated', async () => {
    const files = new DailyNoteFiles(dir)
    const initial = await files.read(UNDATED_NOTE_DAY)
    expect(initial.markdown).toBe('')
    const saved = await files.save(UNDATED_NOTE_DAY, '- [ ] Undated idea', initial.revision)
    expect(saved.status).toBe('saved')
    expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toBe('- [ ] Undated idea')
    expect(await files.listDays()).toEqual([])
    expect(await files.listPageKeys()).toEqual([UNDATED_NOTE_DAY])
  })

  it('supports inbox.md inside AccountNotebook without leaking into dated cloud rows', async () => {
    const book = new AccountNotebook(dir, '00000000-0000-4000-8000-000000000001')
    try {
      const snap = await book.read(UNDATED_NOTE_DAY)
      const saved = await book.save(UNDATED_NOTE_DAY, '- [ ] Pool task', snap.revision)
      expect(saved.status).toBe('saved')
      expect((await book.read(UNDATED_NOTE_DAY)).markdown).toBe('- [ ] Pool task')

      // Moving between inbox.md and a dated page through reconcile/edit works cleanly.
      const req = buildDidaEditRequest(['2026-12-14', UNDATED_NOTE_DAY])
      await book.edit(req, pages => {
        pages[UNDATED_NOTE_DAY] = ''
        pages['2026-12-14'] = '- [ ] Scheduled task'
        return true
      })
      expect((await book.read(UNDATED_NOTE_DAY)).markdown).toBe('')
      expect((await book.read('2026-12-14')).markdown).toContain('Scheduled task')
    } finally {
      await book.store.close()
    }
  })
})

describe('Dida365 / TickTick client, credentials & OAuth', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kun-dida-auth-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('targets api.dida365.com vs api.ticktick.com and falls back on completed endpoints', async () => {
    const server = new FakeDidaServer()
    server.tasks.set('done_1', {
      id: 'done_1',
      projectId: 'proj_work',
      title: 'Finished report',
      status: 2,
      completedTime: '2026-12-10T10:00:00+0800'
    })
    server.completedEndpointMode = 'get-fallback'

    const tickClient = new DidaClient({
      region: 'ticktick',
      getAccessToken: async () => 'tok_global',
      fetchImpl: server.createFetch(),
      minRequestIntervalMs: 0
    })
    const projects = await tickClient.listProjects()
    expect(projects).toHaveLength(1)
    expect(server.calls[0]?.url).toBe('https://api.ticktick.com/open/v1/project')

    const completed = await tickClient.listCompletedTasks({
      projectIds: ['proj_work'],
      startDate: '2026-11-14T00:00:00+0800',
      endDate: '2026-12-14T23:59:59+0800'
    })
    expect(completed.supported).toBe(true)
    expect(completed.tasks.map(t => t.id)).toEqual(['done_1'])

    server.completedEndpointMode = 'unsupported'
    const unsupported = await tickClient.listCompletedTasks({
      projectIds: ['proj_work'],
      startDate: '2026-11-14T00:00:00+0800',
      endDate: '2026-12-14T23:59:59+0800'
    })
    expect(unsupported).toEqual({ supported: false, tasks: [] })
  })

  it('classifies 401 unauthorized and 429 rate-limit responses', async () => {
    const client401 = new DidaClient({
      region: 'dida365',
      getAccessToken: async () => 'bad',
      minRequestIntervalMs: 0,
      fetchImpl: (async () => new Response('Unauthorized', { status: 401 })) as typeof fetch
    })
    await expect(client401.listProjects()).rejects.toMatchObject({ code: 'unauthorized' } satisfies Partial<DidaApiError>)

    const client429 = new DidaClient({
      region: 'dida365',
      getAccessToken: async () => 'ok',
      minRequestIntervalMs: 0,
      fetchImpl: (async () => new Response('Slow down', { status: 429, headers: { 'Retry-After': '15' } })) as typeof fetch
    })
    await expect(client429.listProjects()).rejects.toMatchObject({
      code: 'rate_limited',
      retryAfterMs: 15_000
    })
  })

  it('encrypts and decrypts credentials via AES-256-GCM fallback', async () => {
    const credStore = new DidaCredentialStore(dir)
    await credStore.write({
      region: 'dida365',
      authMode: 'api-token',
      accessToken: 'secret-token-12345',
      updatedAt: 1000
    })
    const rawOnDisk = await readFile(join(dir, '.dida365', 'credentials.enc'), 'utf8')
    expect(rawOnDisk).not.toContain('secret-token-12345')
    const loaded = await credStore.read()
    expect(loaded?.accessToken).toBe('secret-token-12345')
    await credStore.clear()
    expect(await credStore.read()).toBeNull()
  })

  it('completes OAuth via loopback callback and rotates single-use refresh tokens', async () => {
    const authorized = vi.fn(async (_cred: StoredDidaCredential) => undefined)
    let failNextExchange = false
    const tokenCalls: Array<{ auth: string | null; body: string }> = []
    const fetchMock = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      tokenCalls.push({ auth: headers.get('Authorization'), body: String(init?.body ?? '') })
      if (failNextExchange) {
        failNextExchange = false
        return jsonResponse({ error: 'invalid_grant' }, 400)
      }
      return jsonResponse({
        access_token: 'oauth_access_1',
        refresh_token: 'oauth_refresh_1',
        expires_in: 3600,
        scope: 'tasks:read tasks:write'
      })
    }) as typeof fetch

    let capturedAuthUrl = ''
    let callbackHandler: ((req: IncomingMessage, res: ServerResponse) => void) | undefined
    const eventOrder: string[] = []
    const fakeCreateServer = ((_opts: unknown, handler: (req: IncomingMessage, res: ServerResponse) => void) => {
      callbackHandler = handler
      const fakeServer = {
        requestTimeout: 0,
        headersTimeout: 0,
        once: () => fakeServer,
        off: () => fakeServer,
        listen: (_opts: unknown, cb: () => void) => { cb(); return fakeServer },
        close: () => { eventOrder.push('server_close'); return fakeServer },
        closeIdleConnections: () => undefined
      }
      return fakeServer as unknown as Server
    }) as typeof import('node:http').createServer

    let pendingInsideAuthorized: unknown = 'unset'
    const coordinator = new DidaOAuthCoordinator({
      openExternal: async url => { capturedAuthUrl = url },
      onAuthorized: async (cred) => {
        pendingInsideAuthorized = coordinator.pending
        await authorized(cred)
      },
      onFailed: () => undefined,
      fetchImpl: fetchMock,
      createServerImpl: fakeCreateServer,
      now: () => 1_700_000_000_000
    })
    const pending = await coordinator.start({
      region: 'dida365',
      clientId: 'my_client',
      clientSecret: 'my_secret',
      redirectUri: 'http://127.0.0.1:43191/oauth/dida/cb'
    })
    const authParsed = new URL(capturedAuthUrl)
    expect(authParsed.origin).toBe('https://dida365.com')
    const state = authParsed.searchParams.get('state')!
    expect(pending.flowId).toBeTruthy()

    // Reject mismatched state
    let badStatus = 0
    await new Promise<void>(resolve => {
      callbackHandler!(
        { method: 'GET', url: '/oauth/dida/cb?code=auth_code_99&state=wrong' } as IncomingMessage,
        {
          writeHead: (code: number) => { badStatus = code },
          end: () => resolve()
        } as unknown as ServerResponse
      )
    })
    expect(badStatus).toBe(400)
    expect(authorized).not.toHaveBeenCalled()

    // Accept valid state & exchange code for token
    let okStatus = 0
    await new Promise<void>(resolve => {
      callbackHandler!(
        { method: 'GET', url: `/oauth/dida/cb?code=auth_code_99&state=${encodeURIComponent(state)}` } as IncomingMessage,
        {
          writeHead: (code: number) => { okStatus = code },
          end: () => { eventOrder.push('res_end'); resolve() }
        } as unknown as ServerResponse
      )
    })
    await Promise.resolve()
    expect(okStatus).toBe(200)
    expect(pendingInsideAuthorized).toBeNull()
    expect(eventOrder[0]).toBe('res_end')
    expect(authorized).toHaveBeenCalledTimes(1)
    const savedCred = authorized.mock.calls[0]![0]
    expect(savedCred.accessToken).toBe('oauth_access_1')
    expect(savedCred.refreshToken).toBe('oauth_refresh_1')
    expect(tokenCalls[0]?.auth).toBe(`Basic ${Buffer.from('my_client:my_secret').toString('base64')}`)

    const refreshed = await refreshDidaOAuthToken({
      credential: savedCred,
      fetchImpl: (async () =>
        jsonResponse({
          access_token: 'oauth_access_2',
          refresh_token: 'oauth_refresh_2',
          expires_in: 7200
        })) as typeof fetch,
      now: () => 1_700_000_100_000
    })
    expect(refreshed.accessToken).toBe('oauth_access_2')
    expect(refreshed.refreshToken).toBe('oauth_refresh_2')

    // Also verify manual callback URL fallback (survives a failed typo attempt and succeeds on retry)
    const manualPending = await coordinator.start({
      region: 'ticktick',
      clientId: 'tt_client',
      clientSecret: 'tt_secret',
      redirectUri: 'http://127.0.0.1:43191/oauth/dida/cb'
    })
    const manualState = new URL(capturedAuthUrl).searchParams.get('state')!
    failNextExchange = true
    await expect(
      coordinator.completeManual(manualPending.flowId, 'bad_code')
    ).rejects.toThrow(/oauth_token_exchange_failed/)
    expect(coordinator.pending?.flowId).toBe(manualPending.flowId)
    const manualCred = await coordinator.completeManual(
      manualPending.flowId,
      `http://127.0.0.1:43191/oauth/dida/cb?code=manual_code_1&state=${encodeURIComponent(manualState)}`
    )
    expect(manualCred.region).toBe('ticktick')
    expect(manualCred.accessToken).toBe('oauth_access_1')
  })
})

describe('DidaSyncEngine bidirectional synchronization', () => {
  let dir: string
  let notesStore: DailyNotesStore
  let syncStore: DidaSyncStore
  let server: FakeDidaServer
  let client: DidaClient
  let engine: DidaSyncEngine

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kun-dida-engine-'))
    notesStore = new DailyNotesStore(dir)
    syncStore = new DidaSyncStore(dir)
    syncStore.writeConfig(defaultDidaSyncConfig('dida365'))
    server = new FakeDidaServer()
    client = new DidaClient({
      region: 'dida365',
      getAccessToken: async () => 'token_valid',
      fetchImpl: server.createFetch(),
      minRequestIntervalMs: 0
    })
    engine = new DidaSyncEngine(client, syncStore, createLocalNotebookAdapter(notesStore), () => Date.parse('2026-12-14T12:00:00+08:00'))
  })

  afterEach(async () => {
    syncStore.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('pulls undated inbox tasks, dated tasks with subtasks/tags/quadrants, and historical completed tasks while preserving prose & Kun links', async () => {
    // Seed existing local note with prose and a Kun-linked task
    const existingDay = '2026-12-14'
    const existingUuid = didaTaskUuid('dida365', 'remote_dated_1')
    await writeFile(
      join(dir, `${existingDay}.md`),
      `# Daily Reflection\nFree prose must stay intact.\n\n- [ ] <!--kun:todo=${existingUuid}--> Old title [小Kun](kun://dispatch/room1/link1) !2\n  <!--kun:attachment=11111111-1111-4111-8111-111111111111-->\n`,
      'utf8'
    )

    server.tasks.set('remote_inbox_undated', {
      id: 'remote_inbox_undated',
      projectId: server.inboxProjectId,
      title: 'Buy coffee beans',
      content: 'Medium roast',
      priority: 1,
      status: 0,
      tags: ['errand']
    })
    server.tasks.set('remote_dated_1', {
      id: 'remote_dated_1',
      projectId: 'proj_work',
      title: 'Ship Dida sync',
      desc: 'Cover subtasks and tags',
      dueDate: '2026-12-14T15:30:00+0800',
      isAllDay: false,
      timeZone: 'Asia/Shanghai',
      priority: 5,
      status: 0,
      tags: ['dev', 'P0'],
      items: [
        { id: 'sub_a', title: 'Write mapper', status: 1, sortOrder: 10 },
        { id: 'sub_b', title: 'Write UI', status: 0, sortOrder: 20 }
      ]
    })
    server.tasks.set('remote_hist_done', {
      id: 'remote_hist_done',
      projectId: 'proj_work',
      title: 'Finish Q4 review',
      status: 2,
      completedTime: '2026-12-10T18:00:00+0800',
      priority: 3,
      tags: ['review']
    })

    const result = await engine.sync()
    expect(result.summary.pulled).toBe(3)
    expect(result.summary.completedPulled).toBe(1)

    // Undated task landed in inbox.md
    const inboxMd = await readFile(join(dir, 'inbox.md'), 'utf8')
    const inboxTasks = parseDailyNoteTasks(inboxMd)
    expect(inboxTasks).toHaveLength(1)
    expect(inboxTasks[0]?.text).toBe('Buy coffee beans')
    expect(inboxTasks[0]?.quadrant).toBe(3)
    expect(inboxTasks[0]?.notes).toEqual(['Medium roast'])

    // Dated task updated in place: prose, Kun link, and attachment preserved!
    const dayMd = await readFile(join(dir, '2026-12-14.md'), 'utf8')
    expect(dayMd).toContain('# Daily Reflection')
    expect(dayMd).toContain('Free prose must stay intact.')
    expect(dayMd).toContain('[小Kun](kun://dispatch/room1/link1)')
    expect(dayMd).toContain('<!--kun:attachment=11111111-1111-4111-8111-111111111111-->')
    const dayTasks = parseDailyNoteTasks(dayMd)
    const root = dayTasks.find(t => t.parentLine === null)!
    expect(root.text).toBe('Ship Dida sync')
    expect(root.quadrant).toBe(1)
    expect(root.notes).toEqual(['Cover subtasks and tags'])
    const children = dayTasks.filter(t => t.parentLine === root.line)
    expect(children.map(c => [c.text, c.done])).toEqual([
      ['Write mapper', true],
      ['Write UI', false]
    ])

    // Historical completed task landed on its completed day (2026-12-10.md)
    const histMd = await readFile(join(dir, '2026-12-10.md'), 'utf8')
    const histTasks = parseDailyNoteTasks(histMd)
    expect(histTasks).toHaveLength(1)
    expect(histTasks[0]?.done).toBe(true)
    expect(histTasks[0]?.text).toBe('Finish Q4 review')

    // OrganizationStore lists & tags populated
    const org = await new DailyNotesOrganizationStore(dir).read()
    expect(org.lists.some(list => list.name === 'Work')).toBe(true)
    expect(org.tags.map(tag => tag.name).sort()).toEqual(['dev', 'errand', 'P0', 'review'].sort())
    const rootOrg = org.tasks[existingUuid]
    expect(rootOrg?.listId).toBeTruthy()
    expect(rootOrg?.tagIds).toHaveLength(2)

    // Second sync is idempotent (no duplicate writes)
    const second = await engine.sync()
    expect(second.summary.pulled).toBe(0)
    expect(second.summary.pushed).toBe(0)
  })

  it('pushes local undated & dated tasks with subtasks/tags, probes remote completion/deletion, and handles conflicts', async () => {
    // 1. Seed local undated task with subtask & tag
    const orgStore = new DailyNotesOrganizationStore(dir)
    const localId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    await writeFile(
      join(dir, 'inbox.md'),
      `- [ ] <!--kun:todo=${localId}--> Plan trip !2\n  Check flights\n  - [ ] Book hotel\n`,
      'utf8'
    )
    const snap0 = await orgStore.read()
    const tagRes = await orgStore.mutate(snap0.revision, { kind: 'create-tag', id: 'tag_travel_01', name: 'travel' })
    expect(tagRes.status).toBe('saved')
    if (tagRes.status === 'saved') {
      await orgStore.mutate(tagRes.snapshot.revision, {
        kind: 'set-task-organization',
        taskId: localId,
        listId: null,
        tagIds: ['tag_travel_01']
      })
    }

    const first = await engine.sync()
    expect(first.summary.pushed).toBe(1)
    const createdRemote = [...server.tasks.values()][0]!
    expect(createdRemote.title).toBe('Plan trip')
    expect(createdRemote.priority).toBe(3)
    expect(createdRemote.dueDate).toBeUndefined()
    expect(createdRemote.desc).toBe('Check flights')
    expect(createdRemote.tags).toEqual(['travel'])
    expect(createdRemote.items?.map(i => i.title)).toEqual(['Book hotel'])

    // 2. Simultaneous conflicting edits on title -> recorded in conflicts, resolved with remote version
    await writeFile(
      join(dir, 'inbox.md'),
      `- [ ] <!--kun:todo=${localId}--> Plan Japan trip !2\n  Check flights\n  - [ ] Book hotel\n`,
      'utf8'
    )
    createdRemote.title = 'Plan Kyoto trip'
    const conflictRun = await engine.sync()
    expect(conflictRun.summary.conflicts).toBe(1)
    const conflicts = syncStore.listConflicts()
    expect(conflicts[0]?.fields).toContain('title')

    await engine.resolveConflict(conflicts[0]!.conflictId, false)
    expect(syncStore.listConflicts()).toHaveLength(0)
    expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toContain('Plan Kyoto trip')

    // 3. Remote completes the task (disappears from /data, probed via GET /task/{id})
    server.completedEndpointMode = 'unsupported'
    createdRemote.status = 2
    const compRun = await engine.sync()
    expect(compRun.summary.pulled).toBe(1)
    const afterComplete = parseDailyNoteTasks(await readFile(join(dir, 'inbox.md'), 'utf8'))
    expect(afterComplete[0]?.done).toBe(true)

    // 3b. Subsequent syncs skip GET /task/{id} probing for unchanged completed tasks (protects API rate limit)
    server.calls = []
    const idleRun = await engine.sync()
    expect(idleRun.summary.pulled).toBe(0)
    expect(idleRun.summary.pushed).toBe(0)
    const singleTaskGets = server.calls.filter(
      call => call.method === 'GET' && /^https:\/\/[^/]+\/open\/v1\/project\/[^/]+\/task\/(?!completed(?:\?|$))[^/?]+/.test(call.url)
    )
    expect(singleTaskGets).toHaveLength(0)

    // 4. Remote deletes an open task -> default 'unlink' policy keeps local markdown intact
    server.tasks.set('open_to_delete', {
      id: 'open_to_delete',
      projectId: server.inboxProjectId,
      title: 'Will delete remotely',
      status: 0
    })
    await engine.sync()
    expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toContain('Will delete remotely')
    const linksBeforeDelete = syncStore.listTaskLinks()
    expect(linksBeforeDelete.some(l => l.remoteTaskId === 'open_to_delete')).toBe(true)

    server.tasks.delete('open_to_delete')
    await engine.sync()
    expect(syncStore.listTaskLinks().some(l => l.remoteTaskId === 'open_to_delete')).toBe(false)
    expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toContain('Will delete remotely')
  })

  it('clears remote dueDate/startDate with explicit null when moving a dated task into inbox.md', async () => {
    server.tasks.set('dated_to_clear', {
      id: 'dated_to_clear',
      projectId: server.inboxProjectId,
      title: 'Move to undated pool',
      dueDate: '2026-12-14T15:00:00+0800',
      startDate: '2026-12-14T15:00:00+0800',
      isAllDay: false,
      status: 0
    })
    await engine.sync()
    const datedMd = await readFile(join(dir, '2026-12-14.md'), 'utf8')
    expect(datedMd).toContain('Move to undated pool')

    // Move task locally from 2026-12-14.md into inbox.md
    await writeFile(join(dir, '2026-12-14.md'), '', 'utf8')
    await writeFile(join(dir, 'inbox.md'), datedMd, 'utf8')

    server.calls = []
    const moveSync = await engine.sync()
    expect(moveSync.summary.pushed).toBe(1)

    const updateCall = server.calls.find(
      call => call.method === 'POST' && call.url.endsWith('/open/v1/task/dated_to_clear')
    )
    expect(updateCall?.body).toMatchObject({
      startDate: null,
      dueDate: null,
      isAllDay: false
    })
    const updatedServerTask = server.tasks.get('dated_to_clear')!
    expect(updatedServerTask.dueDate).toBeUndefined()
    expect(updatedServerTask.startDate).toBeUndefined()

    const link = syncStore.listTaskLinks().find(l => l.remoteTaskId === 'dated_to_clear')!
    expect(link.localDay).toBe(UNDATED_NOTE_DAY)
    expect(link.remoteHasDate).toBe(false)
    expect(link.lastRemoteRaw.dueDate).toBeUndefined()

    // Second sync stays cleanly idempotent
    const second = await engine.sync()
    expect(second.summary.pulled).toBe(0)
    expect(second.summary.pushed).toBe(0)
  })

  it('prunes stale project links when a remote project is deleted while preserving local lists', async () => {
    await engine.sync()
    expect(syncStore.listProjectLinks().some(l => l.remoteProjectId === 'proj_work')).toBe(true)

    // Delete remote project and turn off syncAllProjects so local list isn't immediately re-pushed
    server.projects.delete('proj_work')
    syncStore.writeConfig({ ...syncStore.readConfig(), syncAllProjects: false })
    await engine.sync()

    expect(syncStore.listProjectLinks().some(l => l.remoteProjectId === 'proj_work')).toBe(false)
    const org = await new DailyNotesOrganizationStore(dir).read()
    expect(org.lists.some(list => list.name === 'Work')).toBe(true)
  })

  it('connects via DidaSyncService API token, preserves mappings on same-region re-auth, clears old mappings on region switch, and preserves local notes on disconnect', async () => {
    server.tasks.set('svc_task_1', {
      id: 'svc_task_1',
      projectId: server.inboxProjectId,
      title: 'From service',
      status: 0
    })
    const statusEvents: string[] = []
    const service = new DidaSyncService({
      getIdentity: () => 'guest:0:local',
      verifyScope: scope => { if (scope !== 'guest:0:local') throw new Error('ACCOUNT_CHANGED') },
      resolveNotebook: () => createLocalNotebookAdapter(notesStore),
      openExternal: async () => undefined,
      notifyStatusChanged: scope => { statusEvents.push(scope) },
      fetchImpl: server.createFetch()
    })

    try {
      const connected = await service.connectApiToken({
        scope: 'guest:0:local',
        region: 'dida365',
        token: 'personal_api_token_123456'
      })
      expect(connected.connected).toBe(true)
      expect(connected.phase).toBe('idle')
      expect(connected.lastSyncSummary?.pulled).toBe(1)
      expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toContain('From service')

      // Updating token in-place within the same region preserves mappings (zero duplicate pushes)
      const reauthed = await service.connectApiToken({
        scope: 'guest:0:local',
        region: 'dida365',
        token: 'personal_api_token_999999'
      })
      expect(reauthed.connected).toBe(true)
      expect(reauthed.accountLabel).toContain('9999')
      expect(reauthed.lastSyncSummary?.pushed).toBe(0)
      expect(server.tasks.size).toBe(1)

      // Switching region clears old region mappings while keeping local notes intact
      server.tasks.clear()
      const switched = await service.connectApiToken({
        scope: 'guest:0:local',
        region: 'ticktick',
        token: 'ticktick_api_token_888888'
      })
      expect(switched.region).toBe('ticktick')
      expect(switched.lastSyncSummary?.pushed).toBe(1)
      expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toContain('From service')

      const disconnected = await service.disconnect('guest:0:local')
      expect(disconnected.connected).toBe(false)
      expect(disconnected.phase).toBe('disconnected')
      // Local task data is strictly preserved after disconnecting!
      expect(await readFile(join(dir, 'inbox.md'), 'utf8')).toContain('From service')
      expect(statusEvents.length).toBeGreaterThan(0)
    } finally {
      service.dispose()
    }
  })
})
