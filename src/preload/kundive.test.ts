import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KundiveLauncherApi, KundivePanelApi } from '../shared/kundive'
import { exposeKundiveLauncher } from './kundive-launcher'

const bridge = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() }))
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: bridge.expose }, ipcRenderer: bridge }))
const workbench = 'file:///fixture/index.html'
const panel = 'file:///fixture/kundive.html'
const runtime = (href: string, platform = 'darwin', isMainFrame = true) => {
  vi.stubGlobal('location', { href })
  vi.stubGlobal('process', { ...process, platform, isMainFrame, argv: [
    `--kundive-panel=${encodeURIComponent(panel)}`, `--kundive-workbench=${encodeURIComponent(workbench)}`
  ] })
}
beforeEach(() => { vi.resetModules(); vi.clearAllMocks() })
afterEach(() => vi.unstubAllGlobals())

it.each(['darwin', 'win32'])('exposes only the launcher on the designated %s workbench and never forwards IPC events', platform => {
  runtime(workbench, 'linux'); exposeKundiveLauncher()
  runtime(workbench, platform, false); exposeKundiveLauncher()
  runtime('https://remote.invalid/index.html', platform); exposeKundiveLauncher()
  runtime(workbench + '?runtimeMigrationRecovery=1', platform); exposeKundiveLauncher()
  expect(bridge.expose).not.toHaveBeenCalled()
  runtime(workbench, platform); exposeKundiveLauncher()
  const [key, api] = bridge.expose.mock.calls[0] as [string, KundiveLauncherApi]
  expect(key).toBe('kundiveLauncher')
  expect(Object.keys(api).sort()).toEqual(['onSelection', 'onSettings', 'onState', 'open'])
  void api.open()
  expect(bridge.invoke).toHaveBeenCalledWith('kundive:open')
  const listener = vi.fn()
  const off = api.onState(listener)
  const [channel, wrapped] = bridge.on.mock.calls[0]
  wrapped({ sender: {} }, { phase: 'done' })
  expect(listener).toHaveBeenCalledWith({ phase: 'done' })
  off()
  expect(bridge.removeListener).toHaveBeenCalledWith(channel, wrapped)
  const changed = vi.fn()
  const unsubscribe = api.onSelection(changed)
  const selection = { providerId: 'one', accountId: 'a', model: 'writer' }
  expect(bridge.on.mock.calls[1][0]).toBe('kundive:selection')
  bridge.on.mock.calls[1][1]({ sender: {} }, selection)
  expect(changed).toHaveBeenCalledExactlyOnceWith(selection)
  unsubscribe()
  expect(bridge.removeListener).toHaveBeenCalledWith('kundive:selection', bridge.on.mock.calls[1][1])
})

it.each(['darwin', 'win32'])('pins the %s panel preload to its own document without a generic IPC method', async platform => {
  runtime(panel + '?other', platform)
  await import('./kundive')
  expect(bridge.expose).not.toHaveBeenCalled()
  vi.resetModules()
  runtime(panel, platform)
  await import('./kundive')
  const [key, api] = bridge.expose.mock.calls[0] as [string, KundivePanelApi]
  expect(key).toBe('kundivePanel')
  await api.annotate!({ shape: 'circle' })
  expect(bridge.invoke).toHaveBeenCalledWith('kundive:annotate', { shape: 'circle' })
  expect(Object.keys(api).sort()).toEqual(['annotate', 'approve', 'close', 'config', 'dictate', 'interruptLive', 'onConfigChange', 'onDictation', 'onLive', 'onState', 'openSettings',
    'pauseDrive', 'permissions', 'resume', 'select', 'setLayout', 'start', 'startDrive', 'startLive', 'stop', 'transcribe', 'windows'])
  const destination = { windowId: 2, mode: 'guide' as const, controls: true, image: false,
    revision: 1, selection: { providerId: 'one', accountId: 'a', model: 'test' } }
  await api.startDrive(destination)
  expect(bridge.invoke).toHaveBeenCalledWith('kundive:drive-start', destination)
  await api.pauseDrive()
  expect(bridge.invoke).toHaveBeenCalledWith('kundive:drive-pause')
  await api.permissions()
  expect(bridge.invoke).toHaveBeenCalledWith('kundive:permissions', undefined)
  const listener = vi.fn()
  api.onConfigChange(listener)
  bridge.on.mock.calls[0][1]({ sender: {} }, 'unexpected')
  expect(listener).toHaveBeenCalledWith()
  await api.dictate({ action: 'begin', id: 1 })
  expect(bridge.invoke).toHaveBeenCalledWith('kundive:dictate', { action: 'begin', id: 1 })
  const receive = vi.fn()
  const off = api.onDictation(receive)
  const message = { id: 1, type: 'partial', text: '查找' }
  bridge.on.mock.calls[1][1]({ sender: {} }, message)
  expect(receive).toHaveBeenCalledExactlyOnceWith(message)
  off()
  expect(bridge.removeListener).toHaveBeenCalledWith('kundive:dictation', bridge.on.mock.calls[1][1])
})
