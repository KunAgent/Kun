import { afterEach, describe, expect, it, vi } from 'vitest'
import process from 'node:process'
import { installServeCrashHandlers } from './serve-crash-handlers.js'

type Listener = (...args: unknown[]) => void

/**
 * installServeCrashHandlers registers process-wide listeners. Snapshot the
 * existing ones so we can invoke (and later remove) only the pair this call
 * added, without disturbing vitest's own handlers.
 */
function install(getHandle: Parameters<typeof installServeCrashHandlers>[0] = () => null): {
  unhandled: Listener[]
  uncaught: Listener[]
  cleanup: () => void
} {
  const beforeRejection = new Set(process.listeners('unhandledRejection'))
  const beforeException = new Set(process.listeners('uncaughtException'))
  installServeCrashHandlers(getHandle)
  const unhandled = process
    .listeners('unhandledRejection')
    .filter((l) => !beforeRejection.has(l)) as unknown as Listener[]
  const uncaught = process
    .listeners('uncaughtException')
    .filter((l) => !beforeException.has(l)) as unknown as Listener[]
  return {
    unhandled,
    uncaught,
    cleanup: () => {
      for (const l of unhandled) process.removeListener('unhandledRejection', l as never)
      for (const l of uncaught) process.removeListener('uncaughtException', l as never)
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('serve crash handlers (#639)', () => {
  it('keeps the runtime alive on an unhandledRejection (e.g. an MCP transport drop)', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const writes: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk))
      return true
    }) as never)

    const handlers = install()
    try {
      expect(handlers.unhandled).toHaveLength(1)
      handlers.unhandled[0](new Error('SSE stream disconnected: socket hang up'))

      expect(exitSpy).not.toHaveBeenCalled()
      expect(writes.join('')).toContain('unhandledRejection (non-fatal, runtime stays up)')
      expect(writes.join('')).toContain('socket hang up')
    } finally {
      handlers.cleanup()
    }
  })

  it('treats an unknown rejection as fatal even if the stream error code looks familiar', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const handlers = install()
    try {
      handlers.unhandled[0](Object.assign(new Error('data write failed: token=credential ' + 'x'.repeat(32_768)), { code: 'EIO' }))
      expect(exit).toHaveBeenCalledWith(70)
      expect(write.mock.calls[0][0]).not.toContain('credential')
      expect(String(write.mock.calls[0][0]).length).toBeLessThan(5000)
    } finally { handlers.cleanup() }
  })

  it('retains a hard exit deadline if stderr and cleanup both fail', async () => {
    vi.useFakeTimers()
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => { throw new Error('broken stderr') })
    const close = vi.fn(() => new Promise<void>(() => {}))
    const handlers = install(() => ({ close }) as never)
    try {
      handlers.uncaught[0](new Error('SSE stream disconnected: still fatal when thrown'))
      handlers.unhandled[0](new Error('second failure'))
      expect(close).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(3000)
      expect(exit).toHaveBeenCalledExactlyOnceWith(70)
    } finally { handlers.cleanup() }
  })

  it('still exits non-zero on an uncaughtException so the supervisor restarts a clean process', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never)

    const handlers = install()
    try {
      expect(handlers.uncaught).toHaveLength(1)
      handlers.uncaught[0](new Error('boom'))

      // ServeExitCode.runtime === 70
      expect(exitSpy).toHaveBeenCalledWith(70)
    } finally {
      handlers.cleanup()
    }
  })
})
