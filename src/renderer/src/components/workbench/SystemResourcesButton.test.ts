// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SystemResources } from '@shared/system-resources'
import i18n from '../../i18n'
import { trimRendererMemoryCaches } from '../../lib/renderer-memory-caches'
import { SystemResourcesButton } from './SystemResourcesButton'

vi.mock('../../lib/renderer-memory-caches', () => ({ trimRendererMemoryCaches: vi.fn() }))

const GB = 1024 ** 3
let host: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18n.changeLanguage('zh')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.localStorage.removeItem('kun.systemResources.windowsDrives')
  vi.mocked(trimRendererMemoryCaches).mockReset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const render = async (resources: SystemResources, extra = {}) => {
  const getSystemResources = vi.fn(async () => resources)
  vi.stubGlobal('kunGui', { getSystemResources, ...extra })
  await act(async () => root.render(createElement(SystemResourcesButton)))
  return getSystemResources
}
const button = () => host.querySelector<HTMLButtonElement>('[data-rail-entry="system-resources"]')
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')

it('shows live usage, opens the details and returns focus on Escape', async () => {
  const read = await render({
    memory: { totalBytes: 16 * GB, availableBytes: 4 * GB }, disk: { totalBytes: 460 * GB, availableBytes: 29 * GB }
  })
  expect(button()!.dataset.tooltip).toBe('内存 75% · 磁盘 可用 29.0 GB')
  expect(host.querySelector('[data-system-disk-alert]')).toBeNull()
  await act(async () => { vi.advanceTimersByTime(5_000) })
  expect(read).toHaveBeenCalledTimes(2)

  act(() => button()!.click())
  expect(dialog()!.textContent).toContain('12.0 GB / 16.0 GB')
  expect(dialog()!.textContent).not.toContain('选择磁盘')
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(button())
})

it('flags a nearly full disk and tolerates a missing memory reading', async () => {
  const disk = { totalBytes: 460 * GB, availableBytes: GB }
  await render({ memory: { totalBytes: 16 * GB, availableBytes: 8 * GB }, disk })
  expect(host.querySelector<HTMLElement>('[data-system-disk-alert]')!.dataset.systemDiskAlert).toBe('danger')
  act(() => root.render(null))
  await render({ memory: null, disk })
  expect(button()!.dataset.tooltip).toBe('磁盘 可用 1.0 GB')
})

it('stays out of remote clients', async () => {
  const read = await render({ memory: null, disk: { totalBytes: GB, availableBytes: GB } }, { isRemoteWeb: true, platform: 'win32' })
  expect(button()).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

const picker = () => dialog()!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
const drive = (id: string) => Array.from(dialog()!.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'))
  .find(option => option.textContent?.startsWith(id))!
const row = (id: string) => dialog()!.querySelector(`[data-system-resource="${id}"]`)
const click = async (target: HTMLButtonElement) => act(async () => target.click())

const action = (id: string) => row(id)!.querySelector<HTMLButtonElement>('button')!
const readings = {
  memory: { totalBytes: 16 * GB, availableBytes: 4 * GB },
  disk: { totalBytes: 460 * GB, availableBytes: 29 * GB }
}

it('releases only idle memory, refreshes immediately and never attributes a system delta to Kun', async () => {
  const storageCleanup = { clearBrowserCachesOnly: vi.fn(), clearCaches: vi.fn() }
  const read = await render(readings, { storageCleanup })
  await click(button()!)
  expect(action('memory').textContent).toBe('释放内存')
  expect(action('disk').textContent).toBe('清理磁盘')
  expect(dialog()!.querySelectorAll('button')).toHaveLength(2)
  expect(dialog()!.textContent).toContain('仅优化 Kun，不删对话和文件')
  vi.mocked(trimRendererMemoryCaches).mockReturnValueOnce(true).mockReturnValueOnce(false)
  let finish!: (next: SystemResources) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const release = action('memory')
  release.focus()
  await click(release)
  expect(release.textContent).toBe('已释放闲置内存')
  expect(release.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(release)
  expect(action('disk').getAttribute('aria-disabled')).not.toBe('true')
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => finish({ ...readings, memory: { ...readings.memory, availableBytes: 5 * GB } }))
  expect(row('memory')!.textContent).toContain('可用 5.0 GB')
  expect(row('memory')!.querySelector('[role="status"]')!.textContent).toBe('已释放闲置内存')
  await click(release)
  expect(trimRendererMemoryCaches).toHaveBeenCalledOnce()
  act(() => { vi.advanceTimersByTime(3000) })
  expect(action('memory')).toBe(release)
  expect(document.activeElement).toBe(release)
  await click(action('memory'))
  expect(row('memory')!.textContent).toContain('暂时无需优化')
  expect(trimRendererMemoryCaches).toHaveBeenCalledTimes(2)
  expect(storageCleanup.clearBrowserCachesOnly).not.toHaveBeenCalled()
  expect(storageCleanup.clearCaches).not.toHaveBeenCalled()
})

it('keeps a disk-only cleanup in flight across a reopen and shows its measured bytes', async () => {
  let finish!: (bytes: number) => void
  const clearBrowserCachesOnly = vi.fn(() => new Promise<number>(resolve => { finish = resolve }))
  const clearCaches = vi.fn()
  const read = await render(readings, { storageCleanup: { clearBrowserCachesOnly, clearCaches } })
  await click(button()!)
  await click(action('disk'))
  await click(button()!)
  await click(button()!)
  expect(action('disk').textContent).toBe('清理中…')
  expect(action('disk').getAttribute('aria-disabled')).toBe('true')
  expect(action('memory').getAttribute('aria-disabled')).not.toBe('true')
  await click(action('disk'))
  expect(clearBrowserCachesOnly).toHaveBeenCalledExactlyOnceWith()
  expect(clearCaches).not.toHaveBeenCalled()
  expect(trimRendererMemoryCaches).not.toHaveBeenCalled()
  read.mockResolvedValue({ ...readings, disk: { ...readings.disk, availableBytes: 30 * GB } })
  await act(async () => finish(352 * 1024 ** 2))
  expect(row('disk')!.textContent).toContain('可用 30.0 GB')
  expect(row('disk')!.textContent).toContain('已清理 352 MB')
  act(() => { vi.advanceTimersByTime(3000) })
  expect(action('disk').textContent).toBe('清理磁盘')
})

it('keeps both results independent and ignores a late reading from the first action', async () => {
  const clearBrowserCachesOnly = vi.fn().mockResolvedValue(8 * 1024 ** 2)
  const read = await render(readings, { storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  vi.mocked(trimRendererMemoryCaches).mockReturnValueOnce(true)
  let finishMemoryRefresh!: (next: SystemResources) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finishMemoryRefresh = resolve }))
    .mockResolvedValueOnce({ ...readings, disk: { ...readings.disk, availableBytes: 31 * GB } })
  await click(action('memory'))
  await click(action('disk'))
  expect(action('memory').textContent).toBe('已释放闲置内存')
  expect(row('disk')!.textContent).toContain('已清理 8.0 MB')
  await act(async () => finishMemoryRefresh(readings))
  expect(row('memory')!.textContent).toContain('已释放闲置内存')
  expect(row('disk')!.textContent).toContain('可用 31.0 GB')
  expect(row('disk')!.textContent).toContain('已清理 8.0 MB')
})

it('finishes independently of a hung refresh, ignores expired readings and keeps polling', async () => {
  const read = await render(readings)
  await click(button()!)
  let late!: (next: SystemResources) => void
  read.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
  vi.mocked(trimRendererMemoryCaches).mockReturnValueOnce(true)
  await click(action('memory'))
  expect(action('memory').textContent).toBe('已释放闲置内存')
  await act(async () => { await vi.advanceTimersByTimeAsync(4_500) })
  expect(action('memory').textContent).toBe('释放内存')
  await act(async () => late({ ...readings, memory: { ...readings.memory, availableBytes: GB } }))
  expect(row('memory')!.textContent).toContain('可用 4.0 GB')
  read.mockResolvedValue({ ...readings, memory: { ...readings.memory, availableBytes: 6 * GB } })
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(row('memory')!.textContent).toContain('可用 6.0 GB')
})

it('keeps the result and focus on the same button when the refresh loses both readings', async () => {
  let finish!: (bytes: number) => void
  const clearBrowserCachesOnly = vi.fn(() => new Promise<number>(resolve => { finish = resolve }))
  const read = await render(readings, { storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  const disk = action('disk')
  disk.focus()
  await click(disk)
  expect(document.activeElement).toBe(disk)
  expect(disk.getAttribute('aria-busy')).toBe('true')
  read.mockResolvedValueOnce({ memory: null, disk: null })
  await act(async () => finish(16 * 1024 ** 2))
  expect(action('disk')).toBe(disk)
  expect(document.activeElement).toBe(disk)
  expect(disk.textContent).toBe('已清理 16 MB')
  expect(row('disk')!.textContent).toContain('上次读数')
  expect(row('disk')!.textContent).toContain('可用 29.0 GB')
  expect(row('memory')!.textContent).toContain('可用 4.0 GB')
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
  expect(row('disk')!.textContent).not.toContain('上次读数')
  expect(disk.textContent).toBe('清理磁盘')
  expect(document.activeElement).toBe(disk)
})

it('times out a stuck disk IPC without treating a late response as a new result', async () => {
  let finish!: (bytes: number) => void
  const clearBrowserCachesOnly = vi.fn().mockImplementationOnce(() => new Promise<number>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(12 * 1024 ** 2)
  await render(readings, { storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  await click(action('disk'))
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
  expect(action('disk').textContent).toBe('未完成，重试')
  await click(action('disk'))
  await act(async () => finish(100))
  expect(action('disk').textContent).toBe('已清理 12 MB')
})

it('offers an independent retry and distinguishes unknown size from zero', async () => {
  const clearBrowserCachesOnly = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(null).mockResolvedValueOnce(0)
  await render(readings, { storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  await click(action('disk'))
  expect(action('disk').textContent).toBe('未完成，重试')
  expect(action('memory').textContent).toBe('释放内存')
  await click(action('disk'))
  expect(row('disk')!.textContent).toContain('已清理缓存')
  act(() => { vi.advanceTimersByTime(3000) })
  await click(action('disk'))
  expect(row('disk')!.textContent).toContain('暂时无需优化')
})

it('never falls back to broader history cleanup with an older preload', async () => {
  const clearCaches = vi.fn()
  await render(readings, { storageCleanup: { clearCaches } })
  await click(button()!)
  expect(action('disk')).toBeNull()
  expect(action('memory').textContent).toBe('释放内存')
  expect(clearCaches).not.toHaveBeenCalled()
})

it('pins the cache volume even when saved preferences exclude it or the reading fails', async () => {
  const key = 'kun.systemResources.windowsDrives'
  window.localStorage.setItem(key, 'C:')
  const clearBrowserCachesOnly = vi.fn().mockResolvedValue(42)
  const resources = { ...readings, windowsDrives: { 'C:': readings.disk, 'D:': null }, cacheDrive: 'D:' }
  const read = await render(resources, { platform: 'win32', storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  expect(window.localStorage.getItem(key)).toBe('C:')
  expect(row('D:')!.textContent).toContain('暂不可用')
  expect(action('C:')).toBeNull()
  const clean = action('D:')
  clean.focus()
  read.mockResolvedValueOnce({ ...resources, windowsDrives: { 'C:': readings.disk, 'D:': readings.disk } })
  await click(clean)
  expect(clean.textContent).toBe('已清理 42 B')
  expect(document.activeElement).toBe(clean)
  expect(row('D:')!.textContent).toContain('可用 29.0 GB')
})

it('offers a separate Kun cache action instead of attributing an unknown volume to C:', async () => {
  const clearBrowserCachesOnly = vi.fn().mockResolvedValue(null)
  await render({ ...readings, windowsDrives: { 'C:': readings.disk } },
    { platform: 'win32', storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  expect(action('C:')).toBeNull()
  expect(row('disk')!.textContent).toContain('Kun 缓存')
  await click(action('disk'))
  expect(clearBrowserCachesOnly).toHaveBeenCalledOnce()
})

it('keeps the focused cleanup control when Windows recovers from a failed initial poll', async () => {
  const getSystemResources = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({
    ...readings, cacheDrive: 'D:', windowsDrives: { 'D:': readings.disk }
  })
  const clearBrowserCachesOnly = vi.fn().mockResolvedValue(64)
  await render(readings, { platform: 'win32', getSystemResources, storageCleanup: { clearBrowserCachesOnly } })
  await click(button()!)
  const disk = action('disk')
  disk.focus()
  await click(disk)
  expect(action('D:')).toBe(disk)
  expect(document.activeElement).toBe(disk)
  expect(disk.textContent).toBe('已清理 64 B')
  expect(row('D:')!.textContent).toContain('可用 29.0 GB')
})

it('defaults to the cache drive, lets users combine other drives and remembers their selection', async () => {
  const listSystemDrives = vi.fn(async () => ['E:', 'D:', 'C:'])
  const memory = { totalBytes: 16 * GB, availableBytes: 4 * GB }
  const windowsDrives = {
    'C:': { totalBytes: 460 * GB, availableBytes: 80 * GB },
    'D:': { totalBytes: 128 * GB, availableBytes: GB },
    'E:': { totalBytes: 64 * GB, availableBytes: 6 * GB }
  }
  const desktop = { platform: 'win32', listSystemDrives, storageCleanup: { clearBrowserCachesOnly: vi.fn() } }
  const resources = { memory, disk: windowsDrives['C:'], windowsDrives, cacheDrive: 'D:' }
  const read = await render(resources, desktop)
  expect(read).toHaveBeenCalledExactlyOnceWith([])
  await click(button()!)
  expect(row('C:')).toBeNull()
  expect(action('D:').textContent).toBe('清理磁盘')
  expect(listSystemDrives).not.toHaveBeenCalled()
  await click(picker())
  expect(drive('D:').disabled).toBe(true)
  expect(drive('D:').textContent).toContain('Kun 缓存')
  await click(drive('C:'))
  expect(row('C:')!.textContent).toContain('磁盘 C:')
  expect(drive('D:').disabled).toBe(true)
  expect(row('D:')!.textContent).toContain('127.0 GB / 128.0 GB')
  expect(action('C:')).toBeNull()
  expect(action('D:').textContent).toBe('清理磁盘')
  expect(button()!.dataset.tooltip).toBe('内存 75% · D: 可用 1.0 GB')
  expect(host.querySelector('[data-system-disk-alert="danger"]')).not.toBeNull()
  await click(drive('C:'))
  expect(row('C:')).toBeNull()
  expect(drive('D:').disabled).toBe(true)
  await click(drive('E:'))
  await click(drive('D:'))
  expect(action('D:').textContent).toBe('清理磁盘')
  read.mockResolvedValue({ ...resources, windowsDrives: { ...windowsDrives, 'D:': windowsDrives['C:'] } })
  await act(async () => { vi.advanceTimersByTime(5_000) })
  expect(host.querySelector('[data-system-disk-alert="warning"]')).not.toBeNull()
  expect(read).toHaveBeenLastCalledWith(['E:'])
  expect(listSystemDrives).toHaveBeenCalledTimes(1)
  act(() => root.render(null))
  const reread = await render(resources, desktop)
  expect(reread).toHaveBeenCalledExactlyOnceWith(['E:'])
  await click(button()!)
  expect(dialog()!.querySelectorAll('[role="progressbar"]')).toHaveLength(3)
  expect(picker().getAttribute('aria-expanded')).toBe('false')
})

it('keeps disconnected drives editable and restores the reading when reconnected', async () => {
  window.localStorage.setItem('kun.systemResources.windowsDrives', 'e:,E:,invalid')
  const resources: SystemResources = { memory: null, disk: null, windowsDrives: { 'E:': null } }
  const read = await render(resources, { platform: 'win32', listSystemDrives: async () => ['C:'] })
  expect(read).toHaveBeenCalledExactlyOnceWith(['E:'])
  await click(button()!)
  expect(row('E:')!.textContent).toContain('暂不可用')
  await click(picker())
  expect(drive('E:').getAttribute('aria-pressed')).toBe('true')
  resources.windowsDrives!['E:'] = { totalBytes: 32 * GB, availableBytes: 12 * GB }
  read.mockResolvedValue({ ...resources })
  await act(async () => { vi.advanceTimersByTime(5_000) })
  expect(row('E:')!.textContent).toContain('可用 12.0 GB')
  await click(drive('C:'))
  await click(drive('E:'))
  expect(read).toHaveBeenLastCalledWith(['C:'])
})

it('falls back to manual drive selection when discovery fails', async () => {
  const read = await render({ memory: null, disk: null, windowsDrives: { 'C:': null } },
    { platform: 'win32', listSystemDrives: vi.fn().mockRejectedValue(new Error('blocked')) })
  await click(button()!)
  await click(picker())
  expect(dialog()!.textContent).toContain('手动选择盘符')
  await click(drive('F:'))
  expect(read).toHaveBeenLastCalledWith(['C:', 'F:'])
})
