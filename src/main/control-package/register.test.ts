import { afterEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(),
  trust: vi.fn(), current: vi.fn(() => true), configure: vi.fn(), ready: vi.fn(), operation: vi.fn(),
  status: vi.fn(() => ({phase: 'not_installed'})) }))
vi.mock('electron', () => ({ipcMain: {handle: (name: string, run: (...args: any[]) => any) => h.handlers.set(name, run)}}))
vi.mock('../ipc/app-ipc-handler-utils', () => ({assertTrustedWorkbenchSender: h.trust, trustedWorkbenchSenderIsCurrent: h.current}))
vi.mock('../control-host/runtime-host', () => ({controlRuntimeHost: () => ({
  ready: h.ready, packageOperation: h.operation, manager: {status: h.status}, configurePackageUpdates: h.configure
})}))
import { registerControlPackage } from './register'
const account = {} as Parameters<typeof registerControlPackage>[1]
afterEach(() => {h.handlers.clear(); vi.clearAllMocks()})
it('routes passive status/check through the package API without demanding a runtime', async () => {
  registerControlPackage({getMainWindow: () => undefined} as any, account)
  const event = {}
  expect(await h.handlers.get('control-package:status')!(event)).toEqual({phase: 'not_installed'})
  await h.handlers.get('control-package:check')!(event)
  expect(h.operation).toHaveBeenCalledWith('check')
  expect(h.ready).not.toHaveBeenCalled()
  expect(h.operation).not.toHaveBeenCalledWith('install')
  await h.handlers.get('control-package:install')!(event)
  expect(h.operation).toHaveBeenCalledWith('install')
})
it('notifies only the trusted workbench without sending account or version data', () => {
  const sender = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() }
  const window = { webContents: sender, isDestroyed: () => false }
  registerControlPackage({ getMainWindow: () => window } as any, account)
  const changed = h.configure.mock.calls[0]![1]
  h.current.mockReturnValueOnce(false)
  changed()
  expect(sender.send).not.toHaveBeenCalled()
  changed()
  expect(sender.send).toHaveBeenCalledExactlyOnceWith('control-package:changed')
})
