import { afterEach, describe, expect, it, vi } from 'vitest'
import { homedir } from 'node:os'
import { statfs } from 'node:fs/promises'
import { ipcMain, ipcRenderer, session } from 'electron'
import { join } from 'node:path'
import { createStorageCleanupApi } from '../../preload/storage-cleanup-api'
import { assertTrustedWorkbenchSender } from './app-ipc-handler-utils'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }, ipcRenderer: { invoke: vi.fn() },
  session: { defaultSession: {
    storagePath: 'd:\\Kun', getCacheSize: vi.fn(), clearCache: vi.fn(), clearCodeCaches: vi.fn(), clearStorageData: vi.fn()
  } }
}))
const { cacheStat, cacheEntries } = vi.hoisted(() => ({ cacheStat: vi.fn(), cacheEntries: vi.fn() }))
vi.mock('./app-ipc-handler-utils', () => ({ assertTrustedWorkbenchSender: vi.fn() }))
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, statfs: vi.fn(fs.statfs), lstat: cacheStat, readdir: cacheEntries }
})
const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => {
  const cp = await importOriginal<typeof import('node:child_process')>()
  const execFile = Object.defineProperty(() => {}, Symbol.for('nodejs.util.promisify.custom'), { value: run })
  return { ...cp, execFile }
})

import { listSystemDrives, memoryUsage, readSystemResources, registerSystemResourcesIpc } from './register-system-resources-ipc'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value })
}
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  Reflect.deleteProperty(process, 'getSystemMemoryInfo')
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('counts reclaimable memory as available on each platform', () => {
  expect(memoryUsage({ total: 1000, free: 10, fileBacked: 200, purgeable: 40 }))
    .toEqual({ totalBytes: 1000 * 1024, availableBytes: 250 * 1024 })
  expect(memoryUsage({ total: 1000, free: 10, available: 600 }).availableBytes).toBe(600 * 1024)
  expect(memoryUsage({ total: 1000, free: 300 }).availableBytes).toBe(300 * 1024)
})

const stats = { bsize: 4096, blocks: 50, bavail: 17, bfree: 20, files: 0, ffree: 0, type: 0 }
const usage = { totalBytes: 50 * 4096, availableBytes: 17 * 4096 }

it('still reports the disk when the memory reading fails', async () => {
  Object.assign(process, { getSystemMemoryInfo: () => { throw new Error('unavailable') } })
  // The mocked Windows profile is on D:, which need not exist on the test machine.
  vi.mocked(statfs).mockResolvedValueOnce(stats)
  const { memory, disk } = await readSystemResources()
  expect(memory).toBeNull()
  expect(disk).toEqual(usage)
})

it.each(['darwin', 'linux'] as const)('keeps the home volume on %s regardless of drive preferences', async platform => {
  setPlatform(platform)
  const result = await readSystemResources(['D:'])
  expect(statfs).toHaveBeenCalledExactlyOnceWith(homedir())
  expect(result.windowsDrives).toBeUndefined()
  expect(await listSystemDrives()).toEqual([])
  expect(run).not.toHaveBeenCalled()
})

describe('Windows drives', () => {
  it('defaults to the cache drive and never passes arbitrary paths to statfs', async () => {
    setPlatform('win32')
    vi.mocked(statfs).mockResolvedValue(stats)
    const resources = await readSystemResources()
    expect(resources.windowsDrives).toEqual({ 'D:': usage })
    expect(resources.cacheDrive).toBe('D:')
    await readSystemResources(['..', 'C:\\Users', '\\\\host\\share', 123])
    expect(vi.mocked(statfs).mock.calls).toEqual([['D:\\'], ['D:\\']])
    expect((await readSystemResources(['C:'])).windowsDrives).toEqual({ 'D:': usage, 'C:': usage })
    expect(run).not.toHaveBeenCalled()
  })

  it('only polls selected roots, isolates unavailable drives and recovers on reconnect', async () => {
    setPlatform('win32')
    vi.mocked(statfs).mockResolvedValue(stats).mockRejectedValueOnce(new Error('device offline'))
    const selected = ['e:', 'D:', 'E:', 'F:\\path', 'Z:..']
    expect((await readSystemResources(selected)).windowsDrives).toEqual({ 'D:': null, 'E:': usage })
    expect(vi.mocked(statfs).mock.calls).toEqual([['D:\\'], ['E:\\']])
    expect((await readSystemResources(selected)).windowsDrives).toEqual({ 'D:': usage, 'E:': usage })
    expect(run).not.toHaveBeenCalled()
  })

  it('bounds the wait for a slow disk without queuing duplicate reads', async () => {
    setPlatform('win32')
    vi.useFakeTimers()
    let finish!: (value: typeof stats) => void
    vi.mocked(statfs).mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(stats)
    const reading = readSystemResources(['D:', 'E:'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await reading).windowsDrives).toEqual({ 'D:': null, 'E:': usage })
    expect((await readSystemResources(['D:'])).disk).toBeNull()
    expect(statfs).toHaveBeenCalledTimes(2)
    finish(stats)
    await vi.advanceTimersByTimeAsync(0)
    expect((await readSystemResources(['D:'])).disk).toEqual(usage)
  })

  it('discovers ready local drives on demand and handles blocked discovery', async () => {
    setPlatform('win32')
    run.mockResolvedValueOnce({ stdout: 'E:\r\nC:\r\ne:\r\ninvalid\r\n' }).mockRejectedValueOnce(new Error('blocked'))
    expect(await listSystemDrives()).toEqual(['C:', 'E:'])
    expect(run).toHaveBeenCalledWith(expect.stringMatching(/\\powershell\.exe$/i),
      ['-NoProfile', '-NonInteractive', '-Command', expect.stringContaining('IsReady')],
      expect.objectContaining({ windowsHide: true, timeout: 5000 }))
    expect(await listSystemDrives()).toEqual([])
  })

  it('checks the sender before all resource IPC operations', () => {
    setPlatform('win32')
    registerSystemResourcesIpc(() => null)
    vi.mocked(assertTrustedWorkbenchSender).mockImplementation(() => { throw new Error('untrusted') })
    const handlers = vi.mocked(ipcMain.handle).mock.calls
    expect(handlers.map(([channel]) => channel)).toEqual([
      'system-resources:get', 'system-resources:list-drives', 'system-resources:clear-browser-caches'
    ])
    for (const [, handler] of handlers) {
      expect(() => handler({} as Electron.IpcMainInvokeEvent, ['D:'])).toThrow('untrusted')
    }
    expect(statfs).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    expect(session.defaultSession.clearCache).not.toHaveBeenCalled()
  })
})

describe('one-click disk cleanup', () => {
  const browser = session.defaultSession
  const cacheRoot = join('d:\\Kun', 'Code Cache')
  const directory = { isDirectory: () => true }
  const file = (size: number) => ({ isDirectory: () => false, isFile: () => true, size })
  function install() {
    setPlatform('win32')
    cacheStat.mockResolvedValue(directory)
    cacheEntries.mockResolvedValue([])
    registerSystemResourcesIpc(() => null)
    vi.mocked(ipcRenderer.invoke).mockImplementation(async (channel, ...args) => {
      const handler = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)![1]
      return handler({} as Electron.IpcMainInvokeEvent, ...args)
    })
    return createStorageCleanupApi().clearBrowserCachesOnly
  }

  it('only clears HTTP and compiled code, reporting their net decrease through preload', async () => {
    const clear = install()
    vi.mocked(browser.getCacheSize).mockResolvedValueOnce(500).mockResolvedValueOnce(75)
    cacheEntries.mockResolvedValue(['index'])
    cacheStat.mockResolvedValueOnce(directory).mockResolvedValueOnce(file(100))
      .mockResolvedValueOnce(directory).mockResolvedValueOnce(file(25))
    expect(await clear()).toBe(500)
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith('system-resources:clear-browser-caches')
    expect(cacheEntries).toHaveBeenCalledWith(cacheRoot)
    expect(browser.clearCache).toHaveBeenCalledOnce()
    expect(browser.clearCodeCaches).toHaveBeenCalledExactlyOnceWith({})
    expect(browser.clearStorageData).not.toHaveBeenCalled()
    expect(statfs).not.toHaveBeenCalled()
  })

  it('excludes duplicate cleanups, unlocks after errors and never fabricates freed bytes', async () => {
    const clear = install()
    vi.mocked(browser.getCacheSize).mockRejectedValue(new Error('no measurement'))
    let fail!: (error: Error) => void
    vi.mocked(browser.clearCache).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    const first = clear()
    await vi.waitFor(() => expect(browser.clearCache).toHaveBeenCalledOnce())
    await expect(clear()).rejects.toThrow('already running')
    fail(new Error('busy'))
    await expect(first).rejects.toThrow('busy')
    expect(await clear()).toBeNull()
    vi.mocked(browser.getCacheSize).mockResolvedValueOnce(10).mockResolvedValueOnce(20)
    expect(await clear()).toBeNull()
    vi.mocked(browser.getCacheSize).mockResolvedValue(10)
    expect(await clear()).toBeNull()
    vi.mocked(browser.getCacheSize).mockResolvedValue(0)
    expect(await clear()).toBe(0)
  })

  it.each(['stat', 'list', 'child'])('does not count a failed second %s scan as freed space', async failure => {
    const clear = install()
    const error = Object.assign(new Error('I/O error'), { code: 'EIO' })
    vi.mocked(browser.getCacheSize).mockResolvedValue(0)
    cacheEntries.mockResolvedValue(['index'])
    cacheStat.mockResolvedValueOnce(directory).mockResolvedValueOnce(file(25 * 1024 ** 2))
    if (failure === 'list') cacheEntries.mockResolvedValueOnce(['index']).mockRejectedValueOnce(error)
    else {
      if (failure === 'child') cacheStat.mockResolvedValueOnce(directory)
      cacheStat.mockRejectedValueOnce(error)
    }
    expect(await clear()).toBeNull()
    expect(browser.clearCodeCaches).toHaveBeenCalledOnce()
  })

  it('bounds optional measurement and releases the lock without skipping cleanup', async () => {
    const clear = install()
    vi.useFakeTimers()
    vi.mocked(browser.getCacheSize).mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(0)
    const result = clear()
    await vi.waitFor(() => expect(browser.getCacheSize).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(2_500)
    expect(browser.clearCodeCaches).toHaveBeenCalledOnce()
    expect(await result).toBeNull()
    expect(await clear()).toBe(0)
  })
})
