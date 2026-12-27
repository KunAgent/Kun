import { issueSummary } from '../../shared/orca-labels'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrcaService, type OrcaHost } from './service'
import { OrcaStore, inspectPackage } from './store'
import { checkPath, orcaContentHash, readCatalog } from './catalog'
import { analyzeOrcaListing } from './manifest'

const base = {
  id: 'sample',
  publisher: 'demo',
  version: '1.0.0',
  name: 'Sample',
  manifestVersion: 2,
  engines: { orca: '>=1.4.240' },
  execution: 'data',
  contributes: { themes: [{ id: 'dark', path: 'dark.json' }] }
}
const id = 'demo.sample'
const theme = JSON.stringify({
  base: 'dark',
  tokens: { '--background': '#112233', '--accent': 'url(https://invalid)', '--unknown': '#112233' }
})
let dir: string, source: string, store: OrcaStore, host: OrcaHost, service: OrcaService
const approve = vi.fn<OrcaHost['approve']>()
const panel = vi.fn<OrcaHost['panel']>()
const publish = vi.fn<OrcaHost['publish']>()
const close = vi.fn()
async function fixture(changes: Record<string, unknown> = {}) {
  await writeFile(join(source, 'orca-plugin.json'), JSON.stringify({ ...base, ...changes }))
  await writeFile(join(source, 'dark.json'), theme)
}
beforeEach(async () => {
  vi.resetAllMocks()
  dir = await mkdtemp(join(tmpdir(), 'kun-orca-test-'))
  source = join(dir, 'fixture')
  await mkdir(source)
  store = new OrcaStore(join(dir, 'storage'))
  approve.mockResolvedValue(true)
  panel.mockResolvedValue({ close, post: vi.fn() })
  host = {
    appData: dir, pickPlugins: vi.fn(), approveImport: vi.fn(async () => true),
    pick: async () => source, approve, panel, publish, notify: vi.fn()
  }
  service = new OrcaService(store, host)
})
afterEach(async () => {
  await service.dispose()
  await rm(dir, { recursive: true, force: true })
})
const enable = () => service.handle({ op: 'enable', id })
const install = () => service.handle({ op: 'import' })
const list = () => service.handle({ op: 'list' })
const migrate = () => service.handle({ op: 'importOrca' })

async function installedOrca(name: string, changes = {}, root = join(dir, 'Orca', 'plugins')) {
  const folder = join(root, `demo.${name}`)
  const files = new Map([
    ['orca-plugin.json', Buffer.from(JSON.stringify({ ...base, publisher: undefined, id: name, ...changes }))],
    ['dark.json', Buffer.from(theme)]
  ])
  const hash = orcaContentHash(files)
  const version = join(folder, hash)
  await mkdir(version, { recursive: true })
  for (const [path, data] of files) await writeFile(join(version, path), data)
  await writeFile(join(folder, 'current'), hash + '\n')
  return { version, folder, hash }
}

it('imports current Orca snapshots in one approval without trusting, replacing or modifying originals', async () => {
  const { folder, hash } = await installedOrca('sample')
  await mkdir(join(folder, '0'.repeat(64)))
  await installedOrca('two')
  await installedOrca('future', { engines: { orca: '>=99.0.0' } })
  await expect(service.handle({ op: 'importOrca', path: source })).rejects.toThrow()
  const result = await migrate()
  expect(result.importSummary).toEqual({ imported: 2, existing: 0, failed: 1 })
  expect(result.warnings?.[0]).toContain('demo.future')
  expect(result.importItems).toEqual([
    expect.objectContaining({ id: 'demo.future', status: 'incompatible' }),
    { id, status: 'imported' }, { id: 'demo.two', status: 'imported' }
  ])
  expect(host.approveImport).toHaveBeenCalledWith(join(dir, 'Orca', 'plugins'),
    [expect.objectContaining({ id, name: 'Sample', hash }), expect.objectContaining({ id: 'demo.two' })],
    [expect.objectContaining({ id: 'demo.future', status: 'incompatible' })])
  expect(result.installed.map((item) => item.id)).toEqual([id, 'demo.two'])
  expect(result.installed.every((item) => !item.enabled && item.tier === 'local')).toBe(true)
  expect(host.pickPlugins).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  await enable()
  const repeated = await migrate()
  expect(repeated.importSummary).toEqual({ imported: 0, existing: 2, failed: 1 })
  expect(repeated.importItems).toContainEqual({ id, status: 'existing' })
  expect(host.approveImport).toHaveBeenCalledTimes(1)
  expect((await restart()).installed.find((item) => item.id === id)?.enabled).toBe(true)
  expect(await readFile(join(folder, 'current'), 'utf8')).toBe(hash + '\n')
})

it('uses a native folder fallback and writes nothing on cancellation or a change during approval', async () => {
  expect((await migrate()).cancelled).toBe(true)
  const { version } = await installedOrca('sample', {}, source)
  host.pickPlugins = async () => source
  host.approveImport = async () => false
  expect((await migrate()).cancelled).toBe(true)
  host.approveImport = async () => {
    await writeFile(join(version, 'dark.json'), theme + ' ')
    return true
  }
  expect((await migrate()).warnings?.[0]).toContain('integrity')
  expect(await store.records()).toEqual([])
})

it('rejects escaping pointers, symlinks and mismatched Orca identities before approval', async () => {
  const { folder } = await installedOrca('bad')
  await writeFile(join(folder, 'current'), '../other')
  await installedOrca('wrong', { id: 'another' })
  await symlink(source, join(folder, '..', 'demo.link'), 'dir')
  expect((await migrate()).importSummary).toEqual({ imported: 0, existing: 0, failed: 3 })
  expect(host.approveImport).not.toHaveBeenCalled()
})

async function restart() {
  await service.dispose()
  service = new OrcaService(store, host)
  return list()
}

it('binds consent to a copied package; restores themes, disables and uninstalls without touching source', async () => {
  await fixture()
  approve.mockResolvedValueOnce(false)
  expect((await install()).cancelled).toBe(true)
  expect(await store.records()).toEqual([])
  expect((await install()).installed[0].enabled).toBe(false)
  const [row] = await store.records()
  await writeFile(join(source, 'dark.json'), 'modified')
  approve.mockResolvedValueOnce(false)
  expect((await enable()).cancelled).toBe(true)
  expect((await enable()).installed[0].enabled).toBe(true)
  expect(approve).toHaveBeenLastCalledWith('enable', expect.objectContaining({ id }), row.hash)
  expect((await restart()).installed[0].enabled).toBe(true)
  expect(publish.mock.lastCall?.[0].theme.app?.tokens).toEqual({ '--background': '#112233' })
  await service.handle({ op: 'disable', id })
  expect(publish.mock.lastCall?.[0].theme).toEqual({})
  approve.mockResolvedValueOnce(false)
  expect((await service.handle({ op: 'uninstall', id })).cancelled).toBe(true)
  expect((await service.handle({ op: 'uninstall', id })).installed).toEqual([])
  await expect(store.verify(row)).rejects.toThrow()
  expect(await readFile(join(source, 'dark.json'), 'utf8')).toBe('modified')
})

it('blocks changed installs, leaves a removable record, and rejects caller paths', async () => {
  await fixture()
  await expect(service.handle({ op: 'import', path: source })).rejects.toThrow()
  await install()
  await writeFile(join(store.root((await store.records())[0]), 'dark.json'), 'changed')
  await expect(enable()).rejects.toThrow(/integrity/)
  expect((await restart()).installed[0]).toMatchObject({ enabled: false, blocked: true })
  expect((await service.handle({ op: 'uninstall', id })).installed).toEqual([])
})

it('rejects links, traversal, case collisions and unsupported grants before consent', async () => {
  await fixture({ capabilities: [{ kind: 'terminal:send' }] })
  await expect(install()).rejects.toThrow(/Capability/)
  await symlink(join(source, 'dark.json'), join(source, 'alias'))
  await expect(install()).rejects.toThrow(/Links/)
  expect(approve).not.toHaveBeenCalled()
  for (const path of ['../x', '/file', 'a\\b', './file', 'app.asar/x', 'a/.git/b', 'AUX.txt'])
    expect(() => checkPath(path)).toThrow()
  expect(() =>
    orcaContentHash(
      new Map([
        ['X/a', Buffer.alloc(0)],
        ['x/b', Buffer.alloc(0)]
      ])
    )
  ).toThrow(/Conflicting/)
})

it('recognizes legacy commands, enforces the action list and denies unregistered calls', async () => {
  await fixture({
    manifestVersion: 1,
    execution: undefined,
    pluginApi: 1,
    contributes: {
      commands: [
        { id: 'left', label: 'Left', action: 'sidebar.left.toggle' },
        { id: 'ignored', title: 'Unsafe', action: 'unsupported' }
      ]
    }
  })
  const result = await install()
  expect(result.installed[0].execution).toBe('declarative')
  expect(result.installed[0].commands).toEqual([{ id: 'left', title: 'Left' }])
  await enable()
  expect((await service.handle({ op: 'command', id, action: 'left' })).action).toBe('sidebar.left.toggle')
  await expect(service.handle({ op: 'command', id, action: 'ignored' })).rejects.toThrow(/Unknown/)
})

it('limits sandbox panels to their grants and revokes outstanding requests on disable', async () => {
  await fixture({
    execution: 'sandboxed-ui',
    capabilities: [{ kind: 'storage:own' }],
    contributes: { panels: [{ id: 'view', title: 'View', entry: 'index.html' }] }
  })
  await writeFile(join(source, 'index.html'), '<p>ok</p>')
  await install()
  await enable()
  await service.handle({ op: 'panel', id, action: 'view' })
  const { request } = panel.mock.calls[0][0]
  await expect(request('workspace.readContext', [])).rejects.toThrow(/Not granted/)
  await request('storage.set', [{ key: 'value', value: 32 }])
  expect(await request('storage.get', [{ key: 'value' }])).toEqual({ value: 32 })
  await service.handle({ op: 'disable', id })
  expect(close).toHaveBeenCalled()
  await expect(request('storage.keys', [])).rejects.toThrow(/disabled/)
})

it('runs an approved fixture worker with real broker, panel messages, events and persistent storage; never autoruns Node on restart', async () => {
  await fixture({
    execution: 'trusted-worker',
    main: 'worker.mjs',
    pluginApi: 1,
    capabilities: ['workspace:read', 'agent:read', 'storage:own', 'settings:own'].map((kind) => ({ kind })),
    contributes: {
      commands: [{ id: 'run', title: 'Run' }],
      settings: [{ key: 'dark', type: 'boolean', default: false }],
      panels: [{ id: 'view', title: 'View', entry: 'p.html' }],
      events: [{ on: 'agent.status.changed' }, { on: 'workspace.changed' }]
    }
  })
  await writeFile(join(source, 'p.html'), '<p>Test</p>')
  await writeFile(
    join(source, 'worker.mjs'),
    `export default function activate(api){
    let agent,workspace
    api.events.on('agent.status.changed',event=>{agent=event.status})
    api.events.on('workspace.changed',event=>{workspace=event.context.workspace.path})
    api.commands.register('run',async()=>{await api.storage.set('ran',true);await api.settings.set('dark',true)})
    api.panels.handle('test', async()=>({agent,workspace,granted:api.grantedCapabilities,ran:await api.storage.get('ran'),dark:await api.settings.get('dark')}))
  }`
  )
  await install()
  await enable()
  await service.handle({ op: 'context', context: { agent: 'chat', root: '/test', running: true } })
  await service.handle({ op: 'command', id, action: 'run' })
  await service.handle({ op: 'panel', id, action: 'view' })
  const { request } = panel.mock.calls[0][0]
  expect(await request('plugin.request', [{ name: 'test' }])).toMatchObject({
    output: {
      agent: 'running',
      workspace: '/test',
      ran: true,
      dark: true,
      granted: expect.arrayContaining(['agent:read'])
    }
  })
  expect((await restart()).installed[0].enabled).toBe(false)
  await enable()
  await service.handle({ op: 'panel', id, action: 'view' })
  expect(await panel.mock.calls[1][0].request('storage.get', [{ key: 'ran' }])).toEqual({ value: true })
})

it('flags unsupported marketplace contributions and validates actual identity and execution', () => {
  const release = {
    commit: 'a'.repeat(40),
    version: '1.0.0',
    contentHash: 'b'.repeat(64),
    execution: 'data',
    contributes: [{ kind: 'syntaxes' }]
  }
  const { entries } = readCatalog(
    {
      owner: 'stablyai',
      catalogVersion: 2,
      plugins: [
        {
          id,
          source: { kind: 'git', url: 'https://github.com/stablyai/orca-community-mirror.git' },
          releases: [release]
        }
      ]
    },
    'community'
  )
  expect(analyzeOrcaListing(entries[0]).blocked).toBe(true)
  const files = new Map([
    ['orca-plugin.json', Buffer.from(JSON.stringify(base))],
    ['dark.json', Buffer.from(theme)]
  ])
  expect(() => inspectPackage(files, 'community', 'other.sample')).toThrow(/publisher/)
  files.set('orca-plugin.json', Buffer.from(JSON.stringify({ ...base, main: 'worker.js' })))
  expect(() => inspectPackage(files, 'local')).toThrow(/execution/)
})

it('rejects incompatible versions and unknown grants before consent and explains failed catalog preflight', async () => {
  const entry = {
    ...base,
    id,
    tier: 'community' as const,
    execution: 'data' as const,
    description: '',
    kinds: ['themes'],
    issues: [],
    blocked: false
  }
  const blocked = analyzeOrcaListing({ ...entry, minimumOrca: '9.9.9', capabilities: ['terminal:send'] })
  expect(blocked.blocked).toBe(true)
  expect(issueSummary(blocked.issues)).toMatch(/terminal:send.*9\.9\.9/)
  await fixture({ engines: { orca: '>=9.9.9' } })
  await expect(install()).rejects.toThrow(/9\.9\.9/)
  await fixture({ capabilities: [{ kind: 'unlisted:read' }] })
  await expect(install()).rejects.toThrow(/Unknown capability/)
  expect(approve).not.toHaveBeenCalled()
})

it('publishes only registered status commands, enforces workspace scope and removes items on disable', async () => {
  await fixture({
    execution: 'declarative',
    contributes: {
      commands: [{ id: 'board', title: 'Board', when: 'workspace', action: 'workspace.openBoard' }],
      statusBarItems: [
        { id: 'entry', text: 'Board', command: 'board' },
        { id: 'missing', text: 'Info', command: 'unknown' },
        { id: 'hidden', text: 'Hide', visible: false }
      ]
    }
  })
  await install()
  await enable()
  expect(publish.mock.lastCall?.[0].status).toEqual([
    { id, text: 'Board', command: 'board' },
    { id, text: 'Info', command: undefined }
  ])
  const run = () => service.handle({ op: 'command', id, action: 'board' })
  await expect(run()).rejects.toThrow(/workspace/)
  await service.handle({ op: 'context', context: { root: '/app', agent: 'a', running: false } })
  expect((await run()).action).toBe('workspace.openBoard')
  await service.handle({ op: 'disable', id })
  expect(publish.mock.lastCall?.[0].status).toEqual([])
  await expect(run()).rejects.toThrow(/disabled/)
})

it('restricts panel method discovery, validates settings and delivers only subscribed events without disclosing workspace identity', async () => {
  await fixture({
    execution: 'sandboxed-ui',
    capabilities: [{ kind: 'agent:read' }, { kind: 'settings:own' }],
    contributes: {
      panels: [{ id: 'view', title: 'View', entry: 'page.html' }],
      settings: [
        { key: 'count', type: 'integer', minimum: 0, maximum: 3, default: 2 },
        { key: 'style', type: 'string', enum: ['a', 'b'] }
      ]
    }
  })
  await writeFile(join(source, 'page.html'), '<p>fixture</p>')
  const post = vi.fn()
  panel.mockResolvedValue({ post, close })
  await install()
  await enable()
  await service.handle({ op: 'panel', id, action: 'view' })
  const { request, supportedMethods, onClose } = panel.mock.calls[0][0]
  expect(supportedMethods).toContain('events.subscribe')
  for (const key of ['storage.set', 'plugin.request', 'workspace.list', 'secrets.get', 'statusBar.update'])
    expect(supportedMethods).not.toContain(key)
  const context = (root: string, running: boolean) =>
    service.handle({ op: 'context', context: { root, agent: 'session', running } })
  await context('/private', false)
  expect(post).not.toHaveBeenCalled()
  await expect(request('events.subscribe', [{ event: 'workspace.changed' }])).rejects.toThrow(/not granted/)
  await request('events.subscribe', [{ event: 'agent.status.changed' }])
  await context('/hidden', false)
  expect(post).not.toHaveBeenCalled()
  await context('/hidden', true)
  expect(post).toHaveBeenCalledExactlyOnceWith({
    kind: 'event',
    event: 'agent.status.changed',
    payload: { id: 'session', sessionId: 'session', agentId: 'session', status: 'running', workspaceId: null }
  })
  await expect(request('agents.list', [{ workspaceId: 'unavailable' }])).resolves.toEqual({ agents: [] })
  for (const value of [-1, 1.2, 4, '1'])
    await expect(request('settings.set', [{ key: 'count', value }])).rejects.toThrow(/Invalid value/)
  await expect(request('settings.set', [{ key: 'style', value: 'other' }])).rejects.toThrow(/Invalid value/)
  await request('settings.set', [{ key: 'count', value: 3 }])
  expect(await request('settings.get', [])).toMatchObject({ settings: { count: 3 } })
  post.mockClear()
  onClose()
  await context('/other', false)
  expect(post).not.toHaveBeenCalled()
})

it('persists a restricted permission selection and enforces it on restored panel calls and events', async () => {
  await fixture({
    execution: 'sandboxed-ui',
    capabilities: [{ kind: 'workspace:read' }, { kind: 'agent:read' }],
    contributes: { panels: [{ id: 'view', title: 'View', entry: 'page.html' }] }
  })
  await writeFile(join(source, 'page.html'), '<p>test</p>')
  await install()
  const select = (grants: string[]) => service.handle({ op: 'grants', id, grants })
  await expect(select(['storage:own'])).rejects.toThrow(/Undeclared/)
  await select(['agent:read'])
  await enable()
  expect(approve).toHaveBeenLastCalledWith(
    'enable',
    expect.objectContaining({ grants: ['agent:read'] }),
    expect.any(String)
  )
  await expect(select([])).rejects.toThrow(/Disable/)
  expect((await restart()).installed[0].grants).toEqual(['agent:read'])
  await service.handle({ op: 'panel', id, action: 'view' })
  const { request, supportedMethods } = panel.mock.calls[0][0]
  expect(supportedMethods).not.toContain('workspace.readContext')
  expect(supportedMethods).toContain('agents.list')
  await expect(request('workspace.list', [])).rejects.toThrow(/Not granted/)
  await expect(request('events.subscribe', [{ event: 'workspace.changed' }])).rejects.toThrow(/not granted/)
  await service.handle({ op: 'disable', id })
  await select([])
  await enable()
  expect((await restart()).installed[0].grants).toEqual([])
})

it('leaves a running plugin unchanged if persisting disable fails', async () => {
  await fixture()
  await install()
  await enable()
  vi.spyOn(store, 'save').mockRejectedValueOnce(Error('disk'))
  await expect(service.handle({ op: 'disable', id })).rejects.toThrow(/Disable failed/)
  expect((await service.handle({ op: 'list' })).installed[0].enabled).toBe(true)
  expect((await store.records())[0].enabled).toBe(true)
})

it('pins updates, rejects source changes, preserves the old registration on failure and verifies rollback', async () => {
  const id = 'stablyai.sample'
  const catalog = await import('./catalog')
  const pack = (version: string) =>
    new Map([
      ['orca-plugin.json', Buffer.from(JSON.stringify({ ...base, publisher: 'stablyai', version }))],
      ['dark.json', Buffer.from(theme)]
    ])
  const old = pack('1.0.0'),
    next = pack('2.0.0')
  const release = {
    ...inspectPackage(old, 'official').listing,
    tier: 'official' as const,
    commit: 'a'.repeat(40),
    contentHash: orcaContentHash(old),
    sourcePath: 'themes/a'
  }
  const fetch = vi.spyOn(catalog, 'fetchOrcaCatalog').mockResolvedValue({ releases: [release], warnings: [] })
  const download = vi.spyOn(catalog, 'downloadOrcaRelease').mockResolvedValue(old)
  try {
    const refresh = () => service.handle({ op: 'catalog' })
    const update = () => service.handle({ op: 'update', id })
    await refresh()
    await service.handle({ op: 'install', id })
    const [original] = await store.records()
    const latest = { ...release, version: '2.0.0', contentHash: orcaContentHash(next) }
    fetch.mockResolvedValueOnce({ releases: [{ ...latest, sourcePath: 'other' }], warnings: [] })
    await refresh()
    await expect(update()).rejects.toThrow(/eligible/)
    fetch.mockResolvedValue({ releases: [latest], warnings: [] })
    download.mockResolvedValue(next)
    expect((await refresh()).installed[0].updateVersion).toBe('2.0.0')
    approve.mockResolvedValueOnce(false)
    expect((await update()).cancelled).toBe(true)
    vi.spyOn(store, 'save').mockRejectedValueOnce(Error('disk'))
    await expect(update()).rejects.toThrow(/disk/)
    expect(await store.records()).toEqual([original])
    expect((await update()).installed[0]).toMatchObject({
      enabled: false,
      version: '2.0.0',
      canRollback: true,
      grants: []
    })
    await restart()
    expect((await service.handle({ op: 'rollback', id })).installed[0].version).toBe('1.0.0')
    await refresh()
    await update()
    await writeFile(join(store.root(original), 'dark.json'), 'tampered')
    await expect(service.handle({ op: 'rollback', id })).rejects.toThrow(/integrity/)
    expect((await restart()).installed[0].version).toBe('2.0.0')
  } finally {
    fetch.mockRestore()
    download.mockRestore()
  }
})

it('distinguishes unavailable sources from an empty market', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
  try {
    await expect(service.handle({ op: 'catalog' })).rejects.toThrow('offline')
    fetch.mockResolvedValueOnce(Response.json({ catalogVersion: 2, owner: 'stablyai', plugins: [] }))
    const result = await service.handle({ op: 'catalog' })
    expect(result.catalog).toEqual([])
    expect(result.warnings).toEqual(['community: Error: offline'])
  } finally {
    fetch.mockRestore()
  }
})
