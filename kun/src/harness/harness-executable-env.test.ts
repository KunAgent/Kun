import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveExecutable } from '../process/owned-process.js'
import { harnessExecutableEnv } from './harness-executable-env.js'

describe('GUI harness executable search path', () => {
  it.each(['darwin', 'linux'] as const)('appends stable Node launchers once on %s', (platform) => {
    const base = { HOME: '/home/me', Path: '/unrelated', PATH: '/first:/First:/home/me/.volta/bin/:/first::/usr/local/bin' }
    const env = harnessExecutableEnv(base, platform)
    const dirs = env.PATH!.split(':')
    expect(dirs.slice(0, 4)).toEqual(['/first', '/First', '/home/me/.volta/bin/', '/usr/local/bin'])
    expect(env.Path).toBe('/unrelated')
    expect(dirs).not.toContain('/home/me/.volta/bin')
    expect(dirs).toContain('/home/me/.local/bin')
    expect(dirs).toContain('/home/me/.grok/bin')
    expect(dirs).toContain('/home/me/.nvm/current/bin')
    expect(harnessExecutableEnv(env, platform)).toEqual(env)
    expect(base.PATH).toBe('/first:/First:/home/me/.volta/bin/:/first::/usr/local/bin')
  })

  it('uses absolute manager hints without treating relative paths or path lists as directories', () => {
    const env = harnessExecutableEnv({ HOME: '/home/me', PATH: '/first', NVM_BIN: '/active/bin',
      NVM_DIR: '/opt/nvm', VOLTA_HOME: '/custom/volta' }, 'linux')
    expect(env.PATH!.split(':').slice(-3)).toEqual(['/active/bin', '/opt/nvm/current/bin', '/custom/volta/bin'])
    const unsafe = harnessExecutableEnv({ HOME: '/home/me', NVM_BIN: '/bad:./bin', NVM_DIR: '../bad', VOLTA_HOME: 'bad' }, 'darwin')
    expect(unsafe.PATH).toBe(harnessExecutableEnv({ HOME: '/home/me' }, 'darwin').PATH)
  })

  it('retains Windows PATH spelling and order across quotes, case and separator variants', () => {
    const env = harnessExecutableEnv({ UserProfile: 'C:\\Users\\Me', Path: '"D:/Node/";C:\\First;;d:\\node',
      Nvm_Symlink: 'D:\\NODE', Volta_Home: 'D:\\My Volta', LocalAppData: 'D:\\Local' }, 'win32')
    const dirs = env.PATH!.split(';')
    expect(dirs.slice(0, 2)).toEqual(['D:/Node/', 'C:\\First'])
    expect(dirs.filter((entry) => /node/iu.test(entry))).toEqual(['D:/Node/'])
    expect(dirs).toContain('D:\\My Volta\\bin')
    expect(dirs).toContain('D:\\Local\\agy\\bin')
    expect(dirs).toContain('C:\\Users\\Me\\.grok\\bin')
    expect(env).not.toHaveProperty('Path')
    expect(harnessExecutableEnv(env, 'win32')).toEqual(env)
    const home = { UserProfile: 'C:\\Users\\Me' }
    expect(harnessExecutableEnv({ ...home, NVM_SYMLINK: 'D:\\Node' }, 'win32').PATH!.split(';')).toContain('D:\\Node')
    const unsafe = { ...home, NVM_SYMLINK: 'D:\\Node;.\\bin', VOLTA_HOME: '\\relative' }
    expect(harnessExecutableEnv(unsafe, 'win32').PATH).toBe(harnessExecutableEnv(home, 'win32').PATH)
  })

  it('resolves a cold-start launcher without scanning versions or shadowing PATH or an explicit path', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kun-harness-path-'))
    try {
      const name = process.platform === 'win32' ? 'kun-test-cli.exe' : 'kun-test-cli'
      const fallback = process.platform === 'win32' ? join(home, 'AppData', 'Local', 'Volta', 'bin') : join(home, '.volta', 'bin')
      const first = join(home, 'first')
      const pinned = join(home, 'pinned')
      const version = join(home, '.nvm', 'versions', 'node', 'v99.0.0', 'bin')
      for (const dir of [version, first, pinned, fallback]) await mkdir(dir, { recursive: true })
      for (const dir of [version, first, pinned]) await writeFile(join(dir, name), '', { mode: 0o755 })
      const cold = harnessExecutableEnv({ HOME: home, PATH: '' })
      expect(await resolveExecutable(name, { env: cold })).toBeUndefined()
      await writeFile(join(fallback, name), '', { mode: 0o755 })
      expect(await resolveExecutable(name, { env: cold })).toBe(join(fallback, name))
      const env = harnessExecutableEnv({ HOME: home, PATH: first })
      expect(await resolveExecutable(name, { env })).toBe(join(first, name))
      expect(await resolveExecutable(join(pinned, name), { env })).toBe(join(pinned, name))
    } finally { await rm(home, { recursive: true, force: true }) }
  })
})
