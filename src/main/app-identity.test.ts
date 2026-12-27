import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const setName = vi.fn()
const setAppUserModelId = vi.fn()
const getPath = vi.fn(() => '/profiles')
const setPath = vi.fn()

vi.mock('electron', () => ({
  app: {
    setName,
    setAppUserModelId,
    getPath,
    setPath
  }
}))

describe('app identity bootstrap', () => {
  beforeEach(() => {
    setName.mockReset()
    setAppUserModelId.mockReset()
    getPath.mockClear()
    setPath.mockReset()
    vi.resetModules()
  })

  it('calls app.setName with the project productName', async () => {
    const { configureAppIdentity, APP_PRODUCT_NAME } = await import('./app-identity')
    configureAppIdentity()
    expect(setName).toHaveBeenCalledTimes(1)
    expect(setName).toHaveBeenCalledWith(APP_PRODUCT_NAME)
    expect(APP_PRODUCT_NAME).toBe('Kun')
    expect(setPath).not.toHaveBeenCalled()
  })

  it('uses a separate kun-dv identity and profile', async () => {
    const { configureAppIdentity, resolveDesktopAppIdentity } = await import('./app-identity')
    const identity = configureAppIdentity({
      identity: resolveDesktopAppIdentity({ env: { KUN_APP_FLAVOR: 'development' } }),
      appDataPath: '/app-data'
    })
    expect(identity).toEqual({
      flavor: 'development',
      appName: 'kun-dv',
      appId: 'com.xingyuzhong.deepseekgui.dv',
      runtimeFlavor: 'development'
    })
    expect(setName).toHaveBeenCalledWith('kun-dv')
    expect(setPath).toHaveBeenCalledWith('userData', join('/app-data', 'kun-dv'))
  })

  it.each(['win32', 'darwin'] as const)('isolates packaged %s acceptance even with production overrides and protocol opt-in', async platform => {
    const { configureAppIdentity, resolveDesktopAppIdentity, shouldRegisterKunProtocol } = await import('./app-identity')
    const appPath = mkdtempSync(join(tmpdir(), 'kundive-identity-'))
    try {
      writeFileSync(join(appPath, 'package.json'), JSON.stringify({
        name: 'kundive-acceptance', productName: 'KunDive Acceptance', kunAppFlavor: 'development'
      }))
      const env = { KUN_APP_FLAVOR: 'production', KUN_DEV_REGISTER_PROTOCOL: '1' }
      const identity = configureAppIdentity({
        identity: resolveDesktopAppIdentity({ appPath, platform, env, argv: ['--kun-app-flavor=production'] }),
        appDataPath: '/app-data'
      })
      expect(identity).toEqual({
        flavor: 'development', runtimeFlavor: 'development', appName: 'KunDive Acceptance',
        appId: 'com.xingyuzhong.deepseekgui.kundive.acceptance'
      })
      expect(setName).toHaveBeenCalledWith(identity.appName)
      expect(setPath).toHaveBeenCalledWith('userData', join('/app-data', identity.appName))
      expect(shouldRegisterKunProtocol(identity, true, env)).toBe(false)
      expect(resolveDesktopAppIdentity({ appPath, platform: 'win32' })).toEqual(identity)
      expect(resolveDesktopAppIdentity({ appPath, platform: 'darwin' })).toEqual(identity)
    } finally {
      rmSync(appPath, { recursive: true, force: true })
    }
  })

  it('retains protocol registration rules for normal packaged, smoke and unpackaged builds', async () => {
    const { resolveDesktopAppIdentity, shouldRegisterKunProtocol } = await import('./app-identity')
    const identity = resolveDesktopAppIdentity({ platform: 'win32' })
    expect(shouldRegisterKunProtocol(identity, true, {})).toBe(true)
    expect(shouldRegisterKunProtocol(identity, true, { KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE: '1' })).toBe(false)
    expect(shouldRegisterKunProtocol(identity, false, {})).toBe(false)
    expect(shouldRegisterKunProtocol(identity, false, { KUN_DEV_REGISTER_PROTOCOL: '1' })).toBe(true)
  })

  it('does not call app.setAppUserModelId (caller responsibility on win32)', async () => {
    // setAppUserModelId 仍然由 main/index.ts 里的 win32 分支调用,
    // 这里只验证 configureAppIdentity 自己不重复设置。
    const { configureAppIdentity } = await import('./app-identity')
    configureAppIdentity()
    expect(setAppUserModelId).not.toHaveBeenCalled()
  })

  it('pins appData to the existing isolated desktop smoke directory', async () => {
    const { configureDesktopSmokeAppDataPath } = await import('./app-identity')
    expect(configureDesktopSmokeAppDataPath({
      KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE: '1',
      APPDATA: ' C:\\smoke\\app-data '
    })).toBe('C:\\smoke\\app-data')
    expect(setPath).toHaveBeenCalledWith('appData', 'C:\\smoke\\app-data')
    expect(getPath).not.toHaveBeenCalled()
  })

  it('leaves appData untouched outside isolated desktop smoke launches', async () => {
    const { configureDesktopSmokeAppDataPath } = await import('./app-identity')
    expect(configureDesktopSmokeAppDataPath({ APPDATA: 'C:\\ordinary\\app-data' })).toBeUndefined()
    expect(setPath).not.toHaveBeenCalled()
  })

  it('fails closed when an isolated desktop smoke omits APPDATA', async () => {
    const { configureDesktopSmokeAppDataPath } = await import('./app-identity')
    expect(() => configureDesktopSmokeAppDataPath({
      KUN_PACKAGED_EXTENSION_DESKTOP_SMOKE: '1'
    })).toThrow('requires an APPDATA path')
    expect(setPath).not.toHaveBeenCalled()
  })
})
