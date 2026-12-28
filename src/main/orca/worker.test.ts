import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startOrcaWorker } from './worker'

let root: string
const workers = new Set<Awaited<ReturnType<typeof startOrcaWorker>>>()
const request = vi.fn<(method: string, args: unknown[]) => Promise<unknown>>()
const onExit = vi.fn<(error?: string) => void>()

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca #fixture-')))
  request.mockReset().mockResolvedValue(null)
  onExit.mockReset()
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await Promise.all(Array.from(workers, worker => worker.stop()))
  workers.clear()
  await rm(root, { recursive: true, force: true })
})
async function start(source: string, main = 'entry.mjs') {
  await writeFile(join(root, main), source)
  const worker = await startOrcaWorker({ root, main, id: 'fixture', request, onExit })
  workers.add(worker)
  return worker
}

it.each(['js', 'mjs', 'ts', 'mts'])('isolates .%s and loads local ESM dependencies without inheriting flags', async ext => {
  vi.stubEnv('ORCA_TEST_SECRET', 'do-not-inherit')
  vi.stubEnv('NODE_OPTIONS', '--invalid-if-inherited')
  await writeFile(join(root, 'package.json'), '{"type":"commonjs"}')
  await writeFile(join(root, 'number.ts'), 'export enum Count { Six = 6 }')
  const worker = await start(`
    import { Count } from './number.js'
    const value${ext.endsWith('ts') ? ': number' : ''} = Count.Six
    export default function activate(orca) {
      orca.commands.register('check', () => ({ pid: process.pid, file: process.argv[1],
        args: process.argv.slice(2), flags: process.execArgv, env: process.env, value }))
    }
  `, 'sample.' + ext)
  const result = await worker.command('check') as { pid: number; file: string; env: Record<string, string> }
  expect(result).toMatchObject({ value: 6, args: [], flags: [] })
  expect(result.pid).not.toBe(process.pid)
  expect(result.env).not.toHaveProperty('ORCA_TEST_SECRET')
  expect(result.env).not.toHaveProperty('NODE_OPTIONS')
  expect(existsSync(result.file)).toBe(true)
  await Promise.all([worker.stop(), worker.stop()])
  expect(existsSync(result.file)).toBe(false)
  expect(onExit.mock.calls).toEqual([[undefined]])
  await expect(worker.command('check')).rejects.toThrow(/stopped/)
})

it('adapts Orca host envelopes, command, panel, listeners and awaited deactivate', async () => {
  request.mockImplementation(async method => {
    switch (method) {
      case 'storage.get': return { value: false }
      case 'storage.keys': return { keys: ['state', 42] }
      case 'settings.get': return { settings: { title: 'Fixture' } }
      case 'secrets.get': return { value: 'fake' }
      case 'workspace.readContext': return { workspaceId: 'current' }
      case 'terminal.sendText': throw Error('capability denied')
    }
  })
  const worker = await start(`
    let api, changes = []
    export default async function activate(orca) {
      api = orca
      const state = await api.storage.get('state')
      const old = api.commands.register('view', () => 'stale')
      api.commands.register('view', async (args, { signal }) => ({ state, live: !signal.aborted,
        title: await api.settings.get('title'), keys: await api.storage.keys(), changes,
        secret: await api.secrets.get('key'), has: api.host.has('workspace.readContext') }))
      old.dispose()
      api.commands.register('denied', () => api.host.call('terminal.sendText', { text: 'fixture' }))
      api.commands.register('unknown', () => api.host.call('process.spawn', {}))
      api.events.on('workspace.changed', ({context}) => api.log(context.workspaceId))
      api.events.on('worktree.created', data => changes.push(data.worktreeId))
      api.events.on('workspace.created', () => changes.push('disposed')).dispose()
      api.storage.onDidChange(({ key }) => changes.push(key))
      api.settings.onDidChange(({ key }) => changes.push(key))
      api.panels.handle('select', async (input, { panel, signal }) => {
        await api.settings.set('title', input)
        api.panels.post('selection', input, { panel: panel.id })
        return { input, panel, live: !signal.aborted }
      })
    }
    export async function deactivate() {
      await api.storage.set('state', true)
      await api.host.call('notifications.show', { title: 'Bye' })
    }
  `)
  worker.event('workspace.created', { workspaceId: 'added' })
  worker.event('data.changed', { area: 'storage', key: 'state' })
  worker.event('settings.changed', { key: 'title' })
  const [view, selection] = await Promise.all([
    worker.command('view'), worker.message('left', { name: 'select', input: 0 })
  ])
  expect(view).toEqual({ state: false, live: true, title: 'Fixture', keys: ['state'],
    changes: ['added', 'state', 'title'], secret: 'fake', has: true })
  expect(selection).toEqual({ input: 0, panel: { id: 'left', surface: 'panel', contributionId: 'left' }, live: true })
  await expect(worker.command('missing')).rejects.toThrow(/Unknown command/)
  await expect(worker.message('left', { name: 'other' })).rejects.toThrow(/Unknown panel/)
  await expect(worker.command('denied')).rejects.toThrow(/capability denied/)
  await expect(worker.command('unknown')).rejects.toThrow(/Unsupported/)
  expect(request).not.toHaveBeenCalledWith('process.spawn', expect.anything())
  await worker.stop()
  expect(request.mock.calls).toEqual(expect.arrayContaining([
    ['storage.get', [{ key: 'state' }]], ['workspace.readContext', []], ['log', ['current']],
    ['settings.get', []], ['storage.keys', []], ['secrets.get', [{ key: 'key' }]],
    ['settings.set', [{ key: 'title', value: 0 }]],
    ['panel.post', [{ event: 'selection', payload: 0, panel: 'left' }]]
  ]))
  expect(request.mock.calls.slice(-2)).toEqual([
    ['storage.set', [{ key: 'state', value: true }]], ['notifications.show', [{ title: 'Bye' }]]
  ])
  expect(onExit.mock.calls).toEqual([[undefined]])
})

it('rejects non-source and escaped entries before spawning', async () => {
  const subdir = join(root, 'reviewed')
  await mkdir(subdir)
  await writeFile(join(root, 'outside.js'), 'throw Error("not loaded")')
  await writeFile(join(subdir, 'entry.json'), '{}')
  await symlink(join(root, 'outside.js'), join(subdir, 'escape.mjs'))
  for (const main of ['../outside.js', 'escape.mjs', 'entry.json']) {
    await expect(startOrcaWorker({ root: subdir, main, id: 'fixture', request, onExit })).rejects.toThrow(/Invalid/)
  }
  expect(onExit).not.toHaveBeenCalled()
})

it.each([
  ['export function activate() {}', /default/],
  ['export default () => {}; export const deactivate = 1', /deactivate/],
  ['export default () => { throw Error("broken") }', /broken/]
] as const)('reaps failed activation: %s', async (source, message) => {
  await expect(start(source)).rejects.toThrow(message)
  expect(onExit).toHaveBeenCalledOnce()
  expect(onExit.mock.calls[0][0]).toMatch(message)
})

it('rejects every outstanding call on abrupt exit, including when the Broker is still pending', async () => {
  let finish!: () => void
  request.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  const worker = await start(`export default api => {
    api.commands.register('pending', () => api.storage.keys())
    api.commands.register('exit', () => process.exit(5))
  }`)
  const pending = worker.command('pending')
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  const results = await Promise.allSettled([pending, worker.command('exit')])
  expect(results.map(r => r.status)).toEqual(['rejected', 'rejected'])
  await worker.stop()
  finish()
  expect(onExit).toHaveBeenCalledOnce()
  expect(onExit.mock.calls[0][0]).toBeTruthy()
})

it('times out a stuck command from the parent, even when the child blocks its event loop', async () => {
  const worker = await start(`export default api => {
    api.commands.register('hang', () => { api.log('running'); while (true) {} })
  }`)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = expect(worker.command('hang')).rejects.toThrow(/timeout/)
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('log', ['running']))
  vi.advanceTimersByTime(30000)
  await pending
  await worker.stop()
  expect(onExit).toHaveBeenCalledWith(expect.stringMatching(/command timeout/))
})

it('reaps a hung activation before rejecting start', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = expect(start(`export default async api => {
    api.log(process.argv[1]); await new Promise(() => {})
  }`)).rejects.toThrow(/start timeout/)
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  vi.advanceTimersByTime(10000)
  await pending
  expect(existsSync(String(request.mock.calls[0][1][0]))).toBe(false)
  expect(onExit.mock.calls).toEqual([['Orca start timeout']])
})

it('discards a cancelled Broker call without timing out the worker', async () => {
  request.mockImplementation(() => new Promise(() => {}))
  const worker = await start(`export default api => {
    api.commands.register('cancel', () => {
      const controller = new AbortController()
      const result = api.host.call('workspace.list', {}, { signal: controller.signal })
      controller.abort()
      return result
    })
    api.commands.register('ok', () => true)
  }`)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await expect(worker.command('cancel')).rejects.toThrow(/abort/i)
  vi.advanceTimersByTime(31000)
  await expect(worker.command('ok')).resolves.toBe(true)
})

it('bounds hung deactivate and rejects concurrent work on stop', async () => {
  const worker = await start(`export default api => {
    api.commands.register('wait', () => new Promise(() => {}))
  }
  export function deactivate() { return new Promise(() => {}) }`)
  const pending = expect(worker.command('wait')).rejects.toThrow(/timeout/)
  await worker.stop()
  await pending
  expect(onExit.mock.calls).toEqual([['Orca stop timeout']])
})
