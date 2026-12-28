import hostProcess from 'node:process'
import type { MoveToApplicationsFolderOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFromMacDmg, isMacDmgLaunch } from './macos-dmg-install'

const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    isInApplicationsFolder: vi.fn(() => false),
    whenReady: vi.fn(async () => {}),
    getLocale: vi.fn(() => 'zh-CN'),
    getVersion: () => '0.4.11',
    moveToApplicationsFolder: vi.fn<(_: MoveToApplicationsFolderOptions) => boolean>(),
    quit: vi.fn(), exit: vi.fn(), on: vi.fn()
  },
  showMessageBox: vi.fn(), desktop: vi.fn(), originalPath: vi.fn(), lstat: vi.fn(), access: vi.fn()
}))
vi.mock('electron', () => ({
  app: mocks.app, dialog: { showMessageBox: mocks.showMessageBox },
  protocol: { registerSchemesAsPrivileged: vi.fn() }
}))
vi.mock('node:child_process', () => ({ execFileSync: mocks.originalPath }))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(), lstatSync: mocks.lstat, accessSync: mocks.access
}))
vi.mock('./main-desktop-entry', () => ({ startDesktopMainEntry: mocks.desktop }))

const dmg = '/Volumes/Kun Installer 0.4.11/Kun.app/Contents/MacOS/Kun'
const launch = { platform: 'darwin' as const, execPath: dmg, argv: [dmg], env: {} }
const { app, showMessageBox } = mocks

beforeEach(() => {
  vi.resetAllMocks()
  app.isPackaged = true
  vi.stubGlobal('process', Object.create(hostProcess, {
    platform: { value: 'darwin' }, execPath: { value: dmg }, argv: { value: [dmg] }
  }))
  showMessageBox.mockResolvedValue({ response: 0 })
  app.moveToApplicationsFolder.mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('macOS installer routing', () => {
  it('handles only packaged Kun installer volumes, including duplicate and DV mounts', () => {
    expect(isMacDmgLaunch()).toBe(true)
    for (const execPath of [dmg.replace('0.4.11', '0.4.11-rc.2 1'),
      '/Volumes/kun-dv Installer 20260819.1200/kun-dv.app/Contents/MacOS/kun-dv']) {
      expect(isMacDmgLaunch({ ...launch, execPath })).toBe(true)
    }
    for (const directory of ['/Applications', '/Users/me/Applications', '/Users/me/Downloads',
      '/Volumes/Data', '/Volumes/Data/Kun Installer 0.4.11', '/Volumes/Kun Installer 0.4.11/Apps']) {
      expect(isMacDmgLaunch({ ...launch, execPath: `${directory}/Kun.app/Contents/MacOS/Kun` })).toBe(false)
    }
    expect(isMacDmgLaunch({ ...launch, platform: 'linux' })).toBe(false)
    app.isPackaged = false
    expect(isMacDmgLaunch()).toBe(false)
    expect(mocks.originalPath).not.toHaveBeenCalled()
  })

  it('checks the original volume for Gatekeeper translocation, not a translocated ZIP', () => {
    const execPath = '/private/var/folders/xy/AppTranslocation/uuid/d/Kun.app/Contents/MacOS/Kun'
    mocks.originalPath.mockReturnValueOnce('Original Path:\n\t/Volumes/Kun Installer 0.4.11/Kun.app\n')
      .mockReturnValueOnce('Original Path:\n\t/Users/me/Downloads/Kun.app\n')
    expect(isMacDmgLaunch({ ...launch, execPath })).toBe(true)
    expect(isMacDmgLaunch({ ...launch, execPath })).toBe(false)
  })

  it('does not interrupt schedule servers or packaged smoke probes', () => {
    for (const flag of ['--gui-schedule-mcp-server', '--claw-schedule-mcp-server']) {
      expect(isMacDmgLaunch({ ...launch, argv: [dmg, flag] })).toBe(false)
    }
    expect(isMacDmgLaunch({ ...launch, env: { KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE: '1' } })).toBe(false)
  })

  it('exits on Cancel before importing the desktop or acquiring its single-instance lock', async () => {
    vi.resetModules()
    showMessageBox.mockResolvedValueOnce({ response: 1 })
    await import('./index')
    await vi.dynamicImportSettled()
    expect(app.quit).toHaveBeenCalledOnce()
    expect(app.moveToApplicationsFolder).not.toHaveBeenCalled()
    expect(mocks.desktop).not.toHaveBeenCalled()
  })
})

describe('macOS installation', () => {
  it('asks first, then lets Electron install and relaunch without a second quit', async () => {
    await installFromMacDmg()
    expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      buttons: ['安装并打开', '取消'], cancelId: 1
    }))
    expect(app.whenReady).toHaveBeenCalledBefore(showMessageBox)
    expect(showMessageBox).toHaveBeenCalledBefore(app.moveToApplicationsFolder)
    expect(app.moveToApplicationsFolder).toHaveBeenCalledOnce()
    expect(app.quit).not.toHaveBeenCalled()
  })

  it('requires explicit replacement consent and never takes over a running app', async () => {
    mocks.lstat.mockReturnValue({ isDirectory: () => true })
    app.moveToApplicationsFolder.mockImplementation(({ conflictHandler }) => conflictHandler!('existsAndRunning'))
    await installFromMacDmg()
    expect(showMessageBox).toHaveBeenNthCalledWith(1, expect.objectContaining({
      buttons: ['替换并打开', '取消'], defaultId: 1
    }))
    expect(showMessageBox).toHaveBeenNthCalledWith(2, expect.objectContaining({ detail: expect.stringContaining('⌘Q') }))
    expect(app.quit).toHaveBeenCalledOnce()
  })

  it.each([false, true])('only permits an existing copy to be replaced if confirmed: %s', async existing => {
    if (existing) mocks.lstat.mockReturnValue({ isDirectory: () => true })
    app.moveToApplicationsFolder.mockImplementation(({ conflictHandler }) => conflictHandler!('exists'))
    await installFromMacDmg()
    expect(showMessageBox).toHaveBeenCalledTimes(existing ? 1 : 2)
    expect(app.quit).toHaveBeenCalledTimes(existing ? 0 : 1)
  })

  it.each(['move', 'permissions'])('offers Finder instead of launching from the DMG on %s failure', async failure => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    app.getLocale.mockReturnValue('en-US')
    const fail = (): never => { throw new Error('permission denied') }
    if (failure === 'permissions') {
      mocks.lstat.mockReturnValue({ isDirectory: () => true })
      mocks.access.mockImplementation(fail)
    } else app.moveToApplicationsFolder.mockImplementation(fail)
    await installFromMacDmg()
    expect(app.moveToApplicationsFolder).toHaveBeenCalledTimes(failure === 'permissions' ? 0 : 1)
    expect(showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({ detail: expect.stringContaining('Drag Kun') }))
    expect(app.quit).toHaveBeenCalledOnce()
  })
})
