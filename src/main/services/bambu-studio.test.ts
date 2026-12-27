import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dialog, shell, type BrowserWindow } from 'electron'
import { exportDesignModel, pickDesignModel } from './design-model-file'
import { handoffSculta, issuePrintReceipt } from './bambu-studio'

const { execFile, spawn, binary } = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn(), binary: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile, spawn }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const system = (path: string) => /^\/(usr|opt)\//.test(path)
  return {
    ...fs,
    realpath: (path: string) => system(path) ? binary(path).path : fs.realpath(path),
    lstat: (path: string, options: { bigint: true }) => system(path) ? binary(path) : fs.lstat(path, options),
    access: (path: string, mode: number) => system(path) ? binary(path).access : fs.access(path, mode)
  }
})

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() }, shell: { showItemInFolder: vi.fn() } }))
vi.mock('./design-sculta', () => ({ buildSculta: async () => ({ ok: true, bytes: new Uint8Array([1, 2, 3]).buffer }) }))
const parent = { webContents: {} } as BrowserWindow
const live = () => true
let dir: string
beforeEach(async () => {
  vi.resetAllMocks()
  dir = await realpath(await mkdtemp(join(tmpdir(), 'kun-print-')))
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it.each(['3mf', 'stl'] as const)('restricts %s handoff to the saving window and unchanged file, including after the picker', async format => {
  const path = join(dir, `五孔板-V1.${format}`)
  vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: path })
  const saved = await exportDesignModel({ filename: 'plate', source: 'plate=box(2,3,4)', format }, parent, live)
  if (!saved.ok || !saved.printToken) throw new Error('Missing handoff')
  const request = { action: 'reveal' as const, printToken: saved.printToken }
  expect(await handoffSculta(request, { webContents: {} } as BrowserWindow, live)).toBe('changed')
  expect(await handoffSculta(request, parent, () => false)).toBe('canceled')
  expect(shell.showItemInFolder).not.toHaveBeenCalled()
  expect(await handoffSculta(request, parent, live)).toBe('revealed')
  expect(shell.showItemInFolder).toHaveBeenCalledWith(path)
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] })
    .mockResolvedValueOnce({ canceled: false, filePaths: [path] })
  const choose = () => handoffSculta({ ...request, action: 'choose' }, parent, live)
  expect(await choose()).toBe('canceled')
  expect(await choose()).toBe('failed')
  await writeFile(path, 'different')
  expect(await choose()).toBe('changed')
  expect(await handoffSculta(request, parent, live)).toBe('changed')
  expect(dialog.showOpenDialog).toHaveBeenCalledTimes(2)
})

describe('Linux Bambu Studio discovery', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const flatpak = '/usr/bin/flatpak'
  const appId = 'com.bambulab.BambuStudio'
  const trusted = { path: flatpak, uid: 0, mode: 0o755, isFile: () => true }
  let path: string
  let printToken: string
  const open = () => handoffSculta({ action: 'open', printToken }, parent, live)

  beforeEach(async () => {
    path = join(dir, '模型 ; $plate.3mf')
    await writeFile(path, 'model')
    printToken = issuePrintReceipt(parent.webContents, path, await lstat(path, { bigint: true }))
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    binary.mockImplementation(candidate => {
      if (candidate !== flatpak) throw new Error('not installed')
      return trusted
    })
    execFile.mockImplementation((_file, _args, _options, callback) => callback(null, 'installed'))
    spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
      queueMicrotask(() => child.emit('spawn'))
      return child
    })
  })
  afterEach(() => { Object.defineProperty(process, 'platform', platform) })

  it('probes the fixed app ID and forwards only the receipt file without a shell', async () => {
    expect(await open()).toBe('requested')
    expect(execFile).toHaveBeenCalledExactlyOnceWith(flatpak, ['info', appId],
      expect.objectContaining({ shell: false, timeout: 5_000 }), expect.any(Function))
    expect(spawn).toHaveBeenCalledExactlyOnceWith(flatpak, ['run', '--file-forwarding', appId, '@@', path, '@@'],
      expect.objectContaining({ shell: false, detached: true, stdio: 'ignore' }))
  })

  it('prefers the native installation without probing Flatpak', async () => {
    const native = '/usr/bin/bambu-studio'
    binary.mockReturnValue({ ...trusted, path: resolve(native) })
    expect(await open()).toBe('requested')
    expect(execFile).not.toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledExactlyOnceWith(native, [path], expect.objectContaining({ shell: false }))
  })

  it.each([{ uid: 1000 }, { mode: 0o775 }, { path: '/tmp/flatpak' }, { isFile: () => false }])(
    'does not probe an untrusted launcher #%#', async patch => {
      binary.mockReturnValue({ ...trusted, ...patch })
      expect(await open()).toBe('missing')
      expect(execFile).not.toHaveBeenCalled()
      expect(spawn).not.toHaveBeenCalled()
    })

  it('does not launch when the app is missing or the exported file changed during detection', async () => {
    execFile.mockImplementationOnce((_file, _args, _options, callback) => callback(new Error('missing')))
    expect(await open()).toBe('missing')
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      void writeFile(path, 'replaced').then(() => callback(null, 'installed'), callback)
    })
    expect(await open()).toBe('changed')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('never accepts the Flatpak launcher as a manually selected Studio', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [flatpak] })
    expect(await handoffSculta({ action: 'choose', printToken }, parent, live)).toBe('failed')
    expect(execFile).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})

it('does not import another format through the parametric-only picker', async () => {
  vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [join(dir, 'plate.stl')] })
  expect(await pickDesignModel({ workspaceRoot: dir, scultaOnly: true }, parent)).toMatchObject({ ok: false, message: 'Expected a .sculta file.' })
  expect(dialog.showOpenDialog).toHaveBeenCalledWith(parent, expect.objectContaining({ filters: [{ name: 'Sculta', extensions: ['sculta'] }] }))
})
