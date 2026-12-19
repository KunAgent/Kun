import { describe, expect, it } from 'vitest'
import { enrichKunLaunchPath } from './kun-launch-path'

describe('enrichKunLaunchPath', () => {
  it('appends existing macOS user CLI and ego lite helper directories without overriding PATH precedence', () => {
    const existingDirs = new Set([
      '/Users/dev/.local/bin',
      '/opt/homebrew/bin',
      '/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers'
    ])
    const result = enrichKunLaunchPath(
      { PATH: '/usr/bin:/bin', HOME: '/Users/dev' },
      { platform: 'darwin', dirExists: (dir) => existingDirs.has(dir) }
    )
    expect(result.PATH).toBe([
      '/usr/bin',
      '/bin',
      '/Users/dev/.local/bin',
      '/opt/homebrew/bin',
      '/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers'
    ].join(':'))
  })

  it('does not duplicate directories already present on PATH', () => {
    const env = { PATH: '/Users/dev/.local/bin:/usr/bin', HOME: '/Users/dev' }
    const result = enrichKunLaunchPath(env, {
      platform: 'darwin',
      dirExists: (dir) => dir === '/Users/dev/.local/bin'
    })
    expect(result).toBe(env)
  })

  it('appends Windows local bin and ego helper directories preserving Path casing', () => {
    const existingDirs = new Set([
      'C:\\Users\\dev\\.local\\bin',
      'C:\\Users\\dev\\AppData\\Local\\ego\\active_version_dir\\Helpers'
    ])
    const result = enrichKunLaunchPath(
      {
        Path: 'C:\\Windows\\System32',
        USERPROFILE: 'C:\\Users\\dev',
        LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local'
      },
      { platform: 'win32', dirExists: (dir) => existingDirs.has(dir) }
    )
    expect(result.Path).toBe([
      'C:\\Windows\\System32',
      'C:\\Users\\dev\\.local\\bin',
      'C:\\Users\\dev\\AppData\\Local\\ego\\active_version_dir\\Helpers'
    ].join(';'))
  })
})
