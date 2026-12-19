import { describe, expect, it } from 'vitest'
import {
  discoverEgoBrowser,
  KUN_EGO_BROWSER_BINARY_ENV
} from './ego-browser-binary.js'

function mockFs(files: readonly string[], dirs: readonly string[] = []) {
  const fileSet = new Set(files)
  const dirSet = new Set(dirs)
  for (const file of files) {
    const sep = file.includes('\\') ? '\\' : '/'
    const parts = file.split(sep)
    for (let index = 1; index < parts.length; index += 1) {
      const prefix = parts.slice(0, index).join(sep) || sep
      dirSet.add(prefix)
    }
  }
  return {
    fileExists: (path: string) => fileSet.has(path),
    isDirectory: (path: string) => dirSet.has(path),
    readDir: (path: string) => {
      const sep = path.includes('\\') ? '\\' : '/'
      const normalized = path.endsWith(sep) ? path : `${path}${sep}`
      const children = new Set<string>()
      for (const candidate of [...fileSet, ...dirSet]) {
        if (!candidate.startsWith(normalized)) continue
        const rest = candidate.slice(normalized.length)
        const next = rest.split(sep)[0]
        if (next) children.add(next)
      }
      return [...children]
    }
  }
}

describe('discoverEgoBrowser', () => {
  it('prefers explicit KUN_EGO_BROWSER_BINARY override when present', () => {
    const explicit = '/custom/bin/ego-browser'
    const fs = mockFs([explicit, '/Users/dev/.local/bin/ego-browser'])
    expect(discoverEgoBrowser({
      platform: 'darwin',
      homeDir: '/Users/dev',
      env: { [KUN_EGO_BROWSER_BINARY_ENV]: explicit, PATH: '/usr/bin:/bin' },
      ...fs
    })).toEqual({
      available: true,
      binaryPath: explicit,
      source: 'env',
      platform: 'darwin'
    })
  })

  it('finds ego-browser in ~/.local/bin when GUI PATH is stripped on macOS', () => {
    const userBin = '/Users/dev/.local/bin/ego-browser'
    const appBinary = '/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser'
    const fs = mockFs([userBin, appBinary])
    expect(discoverEgoBrowser({
      platform: 'darwin',
      homeDir: '/Users/dev',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      ...fs
    })).toEqual({
      available: true,
      binaryPath: userBin,
      source: 'user-bin',
      appPath: '/Applications/ego lite.app',
      platform: 'darwin'
    })
  })

  it('falls back to the highest version inside /Applications/ego lite.app when Current is missing', () => {
    const oldVersion = '/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/0.6.4.32/Helpers/ego-browser'
    const newVersion = '/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/0.6.4.33/Helpers/ego-browser'
    const fs = mockFs([oldVersion, newVersion])
    expect(discoverEgoBrowser({
      platform: 'darwin',
      homeDir: '/Users/dev',
      env: { PATH: '/usr/bin:/bin' },
      ...fs
    })).toEqual({
      available: true,
      binaryPath: newVersion,
      source: 'app-bundle',
      appPath: '/Applications/ego lite.app',
      platform: 'darwin'
    })
  })

  it('resolves ego-browser.exe from Windows LOCALAPPDATA when PATH does not contain it yet', () => {
    const helper = 'C:\\Users\\dev\\AppData\\Local\\ego\\active_version_dir\\Helpers\\ego-browser.exe'
    const fs = mockFs([helper])
    expect(discoverEgoBrowser({
      platform: 'win32',
      homeDir: 'C:\\Users\\dev',
      env: {
        Path: 'C:\\Windows\\System32',
        LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local'
      },
      ...fs
    })).toEqual({
      available: true,
      binaryPath: helper,
      source: 'ego-data',
      platform: 'win32'
    })
  })

  it('reports unavailable cleanly when neither CLI nor app bundle exists', () => {
    const fs = mockFs([])
    expect(discoverEgoBrowser({
      platform: 'darwin',
      homeDir: '/Users/dev',
      env: { PATH: '/usr/bin:/bin' },
      ...fs
    })).toEqual({
      available: false,
      platform: 'darwin'
    })
  })
})
