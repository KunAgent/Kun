import { readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installProcessCrashBoundary } from '../../kun/src/shared/process-crash-boundary'
import { reportDesktopFatal } from './desktop-fatal-log'
import { configureLogger, logInfo } from './logger'

let logDir = ''

beforeEach(async () => {
  logDir = await mkdtemp(join(tmpdir(), 'kun-main-log-'))
  configureLogger({ dir: logDir, enabled: true, retentionDays: 7 })
})

afterEach(async () => {
  vi.restoreAllMocks()
  configureLogger({ dir: '', enabled: true, retentionDays: 7 })
  await rm(logDir, { recursive: true, force: true })
})

describe('main logger', () => {
  it('records a bounded desktop fatal diagnostic before immediate exit without copying user content', () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const existing = new Set(process.listeners('unhandledRejection'))
    let contentsAtExit = ''
    const exit = vi.fn(() => {
      const [file] = readdirSync(logDir)
      if (file) contentsAtExit = readFileSync(join(logDir, file), 'utf8')
    })
    const remove = installProcessCrashBoundary({ component: 'desktop', onFatal: reportDesktopFatal, exit })
    try {
      const handler = process.listeners('unhandledRejection').find((fn) => !existing.has(fn))!
      const error = Object.assign(new Error('token=secret message body\n    at /src/main/private.ts:3:9'), {
        name: 'ServiceManagerTransportError', kind: 'timeout'
      })
      error.stack = [
        error.toString(),
        '    at privateLabel (/Users/private/Kun.app/Contents/Resources/app.asar/out/main/chunks/main-A.js:3:42)',
        '    at privateLabel (C:\\Users\\private\\src\\main\\schedule-runtime.ts:421:5)',
        '    at /Users/private/workspace/private.js:5:10'
      ].join('\n')
      handler(error, Promise.resolve())
      handler('second failure', Promise.resolve())
      expect(exit).toHaveBeenCalledExactlyOnceWith(70)
      expect(readdirSync(logDir)).toEqual([expect.stringMatching(/^kun-\d{4}-\d{2}-\d{2}\.log$/u)])
      expect(contentsAtExit).toContain('[desktop-fatal]')
      expect(contentsAtExit).toContain('"kind":"unhandledRejection"')
      expect(contentsAtExit).toContain('"transport":"timeout"')
      expect(contentsAtExit).toContain('out/main/chunks/main-A.js:3:42')
      expect(contentsAtExit).toContain('src/main/schedule-runtime.ts:421:5')
      expect(contentsAtExit).not.toMatch(/secret|private|message body|second failure/u)
    } finally { remove() }
  })

  it('respects disabled logging and excludes arbitrary rejection values', () => {
    configureLogger({ enabled: false })
    reportDesktopFatal('uncaughtException', new Error('private'), 70)
    expect(readdirSync(logDir)).toEqual([])
    configureLogger({ enabled: true })
    reportDesktopFatal('unhandledRejection', 'private', 70)
    const line = readFileSync(join(logDir, readdirSync(logDir)[0]), 'utf8')
    expect(line).toContain('non-error')
    expect(line).not.toContain('private')
  })

  it('preserves fatal exit if the synchronous log cannot be written', () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    configureLogger({ dir: join(logDir, 'logger-invalid\0') })
    const existing = new Set(process.listeners('uncaughtException'))
    const exit = vi.fn()
    const remove = installProcessCrashBoundary({ component: 'desktop', onFatal: reportDesktopFatal, exit })
    try {
      const handler = process.listeners('uncaughtException').find((fn) => !existing.has(fn))!
      handler(new Error('fatal'), 'uncaughtException')
      expect(exit).toHaveBeenCalledExactlyOnceWith(70)
    } finally { remove() }
  })

  it('persists structured detail for informational diagnostics', async () => {
    logInfo('approval', 'Protected native approval dialog resolved.', {
      approvalRef: 'sha256:0123456789abcdef',
      response: 1
    })

    let contents = ''
    await vi.waitFor(async () => {
      const [entry] = await readdir(logDir)
      contents = await readFile(join(logDir, entry!), 'utf8')
      expect(contents).toContain('sha256:0123456789abcdef')
    })

    expect(contents).toContain('"response": 1')
  })
})
