import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { spawnCaptured } from './harness-detector.js'
import { buildHarnessEnv } from './harness-env.js'
import { harnessExecutableEnv } from './harness-executable-env.js'
import { harnessExecutableIdentity } from './harness-executable-identity.js'

afterEach(() => vi.unstubAllEnvs())

it('keeps host credentials out of metadata subprocesses while retaining explicit native bindings', async () => {
  vi.stubEnv('KUN_RUNTIME_TOKEN', 'runtime-secret')
  vi.stubEnv('OPENAI_API_KEY', 'unrelated-provider-secret')
  vi.stubEnv('WINDSURF_API_KEY', 'inherited-native-secret')
  const result = await spawnCaptured(process.execPath, ['-e',
    'console.log(JSON.stringify({runtime:!!process.env.KUN_RUNTIME_TOKEN,other:!!process.env.OPENAI_API_KEY,native:process.env.WINDSURF_API_KEY=== "selected-native",home:!!process.env.HOME||!!process.env.USERPROFILE}))'
  ], { timeoutMs: 5_000, env: { WINDSURF_API_KEY: 'selected-native' } })
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout.trim())).toEqual({ runtime: false, other: false, native: true, home: true })
  expect(result.stdout + result.stderr).not.toContain('secret')
})

it('aborts a metadata process when its stderr reports an interactive login prompt', async () => {
  const controller = new AbortController()
  const pending = spawnCaptured(process.execPath, ['-e',
    'process.stderr.write("Authentication "); setTimeout(() => process.stderr.write("required"), 25); setInterval(() => {}, 1000)'
  ], { timeoutMs: 5_000, signal: controller.signal, onStderr: (stderr) => {
    if (stderr.includes('Authentication required')) controller.abort(new Error('login required'))
  } })
  await expect(pending).rejects.toThrow('login required')
})

it('streams stdout to onStdout so probes can settle once complete output arrives', async () => {
  const controller = new AbortController()
  let observed = ''
  const pending = spawnCaptured(process.execPath, ['-e',
    'process.stdout.write("{\\"status\\":\\"SUCCESS\\"}\\n"); setInterval(() => {}, 1000)'
  ], { timeoutMs: 5_000, signal: controller.signal, onStdout: (stdout) => {
    observed = stdout
    if (stdout.includes('"SUCCESS"')) controller.abort(new Error('complete'))
  } })
  await expect(pending).rejects.toThrow('complete')
  expect(observed.trim()).toBe('{"status":"SUCCESS"}')
})

it('retains the stderr tail past 64 KiB and preserves late diagnostics', async () => {
  const controller = new AbortController()
  const pending = spawnCaptured(process.execPath, ['-e',
    'process.stderr.write("x".repeat(80000)); setTimeout(() => process.stderr.write("Authentication required"), 20); setInterval(() => {}, 1000)'
  ], { timeoutMs: 5_000, signal: controller.signal, onStderr: (stderr) => {
    if (stderr.includes('Authentication required')) controller.abort(new Error('late-login'))
  } })
  await expect(pending).rejects.toThrow('late-login')
})

it('decodes multibyte UTF-8 characters split across stdout chunks', async () => {
  const result = await spawnCaptured(process.execPath, ['-e',
    'const b = Buffer.from("额度正常", "utf8"); process.stdout.write(b.subarray(0, 2)); setTimeout(() => { process.stdout.write(b.subarray(2)); }, 15)'
  ], { timeoutMs: 5_000 })
  expect(result.exitCode).toBe(0)
  expect(result.stdout).toBe('额度正常')
})

it('merges Windows env keys case-insensitively and resolves Windows PATH/identity safely', async () => {
  const merged = buildHarnessEnv({
    base: { No_Proxy: 'corp.local', Https_Proxy: 'http://old:1', KEEP: 'ok' },
    add: { NO_PROXY: 'corp.local,localhost', https_proxy: 'http://new:7890', IGNORED: undefined },
    platform: 'win32'
  })
  expect(merged).toEqual({ KEEP: 'ok', NO_PROXY: 'corp.local,localhost', https_proxy: 'http://new:7890' })

  const winEnv = harnessExecutableEnv({
    Path: '"C:\\Tools\\Bin";;c:\\tools\\bin\\',
    UserProfile: 'C:\\Users\\Alice',
    AppData: 'D:\\Roaming',
    LocalAppData: 'D:\\Local'
  }, 'win32')
  expect(winEnv.PATH?.split(';')).toEqual([
    'C:\\Tools\\Bin',
    'D:\\Roaming\\npm',
    'C:\\Users\\Alice\\.local\\bin',
    'C:\\Users\\Alice\\.bun\\bin',
    'D:\\Local\\agy\\bin',
    'C:\\Users\\Alice\\.codemaker\\bin',
    'C:\\Users\\Alice\\.grok\\bin',
    'D:\\Local\\Volta\\bin'
  ])
  expect(winEnv).not.toHaveProperty('Path')

  const dir = await mkdtemp(join(tmpdir(), 'kun-win-id-'))
  try {
    await writeFile(join(dir, 'agy'), '#!/bin/sh\n')
    await mkdir(join(dir, 'agy.com'))
    await writeFile(join(dir, 'agy.cmd'), '@echo cmd')
    await writeFile(join(dir, 'agy.exe'), 'exe-v1')
    const id1 = harnessExecutableIdentity('agy', { platform: 'win32', env: { Path: `"${dir}";;`, PATHEXT: '.COM;.EXE;.CMD' } })
    const exeId = harnessExecutableIdentity(join(dir, 'agy.exe'), { platform: 'win32' })
    expect(id1).toBe(exeId)
    const cmdId = harnessExecutableIdentity('agy', { platform: 'win32', env: { PATH: dir, PATHEXT: '.CMD;.EXE' } })
    expect(cmdId).toBe(harnessExecutableIdentity(join(dir, 'agy.cmd'), { platform: 'win32' }))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
