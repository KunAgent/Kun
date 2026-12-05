import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseStartupFailureAction,
  sanitizeStartupFailureMessage,
  startupFailurePresentation,
  startupFailureHtml,
  startupFailureDiagnostics
} from './startup-failure-content'
import {
  ClientRuntimeOwnerBusyError,
  KunHandoffError
} from './runtime/kun-installed-build-handoff'
import { OrphanedAppSessionError } from '../../kun/src/manager/app-session-reservation.js'
import { ManagerStartLockError } from '../../kun/src/manager/manager-start-lock-diagnostics.js'
import { homedir } from 'node:os'

const electron = vi.hoisted(() => {
  const webHandlers = new Map<string, (...args: unknown[]) => void>()
  const windowHandlers = new Map<string, (...args: unknown[]) => void>()
  const window = {
    webContents: {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn((name: string, handler: (...args: unknown[]) => void) => {
        webHandlers.set(name, handler)
      })
    },
    once: vi.fn((name: string, handler: (...args: unknown[]) => void) => {
      windowHandlers.set(name, handler)
    }),
    loadURL: vi.fn().mockResolvedValue(undefined),
    isDestroyed: vi.fn(() => false),
    show: vi.fn()
  }
  return {
    app: {
      isPackaged: true,
      getVersion: vi.fn(() => '0.3.10'),
      getLocale: vi.fn(() => 'en-US'),
      relaunch: vi.fn(),
      quit: vi.fn()
    },
    BrowserWindow: vi.fn(function MockBrowserWindow(_options?: unknown) {
      return window
    }),
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    dialog: { showErrorBox: vi.fn() },
    shell: { openPath: vi.fn().mockResolvedValue('') },
    webHandlers,
    windowHandlers,
    window
  }
})

vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: electron.BrowserWindow,
  clipboard: electron.clipboard,
  dialog: electron.dialog,
  shell: electron.shell
}))

vi.mock('./main-app-context', () => ({
  appIcon: { isEmpty: () => true }
}))

vi.mock('./logger', () => ({
  logError: vi.fn(),
  logWarn: vi.fn()
}))

import { showStartupFailureWindow, STARTUP_RECOVERY_TIMEOUT_MS } from './startup-failure-window'

beforeEach(() => {
  vi.clearAllMocks()
  electron.webHandlers.clear()
  electron.windowHandlers.clear()
  electron.window.loadURL.mockResolvedValue(undefined)
  electron.window.isDestroyed.mockReturnValue(false)
  electron.clipboard.writeText.mockResolvedValue(undefined)
  electron.shell.openPath.mockResolvedValue('')
})

function runtimeHandoffError(retryable = true): KunHandoffError {
  return new KunHandoffError(
    'runtime_stop_failed',
    'stop-runtimes',
    'installed-build-change',
    retryable,
    {
      kind: 'runtime',
      flavor: 'production',
      instanceId: 'runtime-instance',
      pid: 4312,
      port: 18899,
      buildId: 'a'.repeat(64)
    },
    'The previous Runtime did not exit; runtimeToken=do-not-render'
  )
}

function lastRenderedHtml(): string {
  const value = electron.window.loadURL.mock.calls.at(-1)?.[0]
  if (typeof value !== 'string') return ''
  return decodeURIComponent(value.slice(value.indexOf(',') + 1))
}

describe('startup failure recovery helpers', () => {
  it('redacts credentials and OAuth secrets from startup diagnostics', () => {
    const message = sanitizeStartupFailureMessage(
      'failed https://user:pass@proxy.test/?access_token=secret Bearer abc.def '
      + '{"refresh_token":"hidden"}'
    )

    expect(message).not.toContain('user:pass')
    expect(message).not.toContain('secret')
    expect(message).not.toContain('abc.def')
    expect(message).not.toContain('hidden')
    expect(message).toContain('[redacted]')
  })

  it('explains Runtime authentication failures without exposing the JSON envelope', () => {
const presentation = startupFailurePresentation(
new Error('{"code":"unauthorized","message":"unauthorized"}')
)

expect(presentation.message).toContain('rejected the desktop access credential')
expect(presentation.message).not.toContain('{"code"')
})

it('gives a client owner conflict an actionable, non-destructive recovery', () => {
const presentation = startupFailurePresentation(Object.assign(
new Error('Kun Runtime is already owned by tui process 4313'),
{ code: 'client_runtime_owner_busy' }
))

expect(presentation.message).toContain('Close the other Kun GUI or TUI')
expect(presentation.message).toContain('will not stop another client automatically')
})

it('presents a typed handoff failure with safe owner details and task continuity', () => {
    const presentation = startupFailurePresentation(runtimeHandoffError())
    const html = startupFailureHtml(presentation.message, '/tmp/logs', {
      handoff: presentation.handoff,
      retryable: presentation.retryable
    })

    expect(presentation.message).toContain('Phase: stop-runtimes')
    expect(presentation.message).toContain('Owner: runtime/production')
    expect(presentation.message).toContain('PID: 4312')
    expect(presentation.message).toContain(`Build: ${'a'.repeat(12)}`)
    expect(presentation.message).not.toContain('do-not-render')
    expect(html).toContain('pause and checkpoint active work')
    expect(html).toContain('Safely stop old Kun and retry')
  })

  it('does not render retry or force actions for an unverified owner', () => {
    const presentation = startupFailurePresentation(runtimeHandoffError(false))
    const html = startupFailureHtml(presentation.message, '/tmp/logs', {
      handoff: presentation.handoff,
      retryable: presentation.retryable
    })

    expect(html).not.toContain('kun-startup-action:retry')
    expect(html).not.toContain('force')
    expect(html).toContain('left the process, active work, and saved data untouched')
    expect(html).toContain('kun-startup-action:open-logs')
    expect(html).toContain('kun-startup-action:quit')
  })

  it('explains a leftover incompatible Service Manager without treating it as silent loading', async () => {
    const { ServiceManagerUnavailableError } = await import('../../kun/src/manager/manager-resolution-error.js')
    const presentation = startupFailurePresentation(new ServiceManagerUnavailableError('capability_incompatible', 18435))
    const html = startupFailureHtml(presentation.message, '/tmp/logs', {
      retryable: presentation.retryable,
      recheck: presentation.recheck,
      appVersion: '0.3.10',
      execPath: '/Applications/Kun.app/Contents/MacOS/Kun'
    })

    expect(presentation.recheck).toBe(true)
    expect(presentation.message).toContain('leftover Kun data service')
    expect(presentation.message).toContain('pid 18435')
    expect(html).toContain('Recheck Kun')
    expect(html).toContain('This app version: 0.3.10')
    expect(html).toContain('/Applications/Kun.app/Contents/MacOS/Kun')
  })

  it('escapes diagnostic content before rendering static recovery HTML', () => {
    const html = startupFailureHtml('<script>alert(1)</script>', 'C:\\Users\\<name>')

    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('C:\\Users\\&lt;name&gt;')
  })

  it('accepts only known recovery actions', () => {
    expect(parseStartupFailureAction('kun-startup-action:retry')).toBe('retry')
    expect(parseStartupFailureAction('kun-startup-action:open-logs')).toBe('open-logs')
    expect(parseStartupFailureAction('kun-startup-action:quit')).toBe('quit')
    expect(parseStartupFailureAction('kun-startup-action:erase-data')).toBeNull()
    expect(parseStartupFailureAction('https://example.test')).toBeNull()
  })
})

describe('showStartupFailureWindow', () => {
  it('presents orphan recovery as Runtime cleanup followed by data-service cleanup', async () => {
    const recoverRetry = vi.fn(async () => undefined)
    showStartupFailureWindow(new OrphanedAppSessionError('/tmp/profile', 'owner exited'), '/tmp/logs', { recoverRetry })
    expect(lastRenderedHtml()).toContain('Recover Kun')
    expect(lastRenderedHtml()).toContain('stops its recorded leftover Runtime processes, then stops its data service')
    expect(lastRenderedHtml()).not.toContain('Live Runtime processes block recovery')
    expect(lastRenderedHtml()).toContain('Saved conversations and settings are preserved')
    electron.webHandlers.get('will-navigate')?.({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
    expect(lastRenderedHtml()).toContain('Recovering leftover Kun processes')
    await vi.waitFor(() => expect(electron.app.relaunch).toHaveBeenCalledOnce())
  })

  it('ends a stalled retry and never relaunches on its late success', async () => {
    vi.useFakeTimers()
    try {
      let finish!: () => void
      const recoverRetry = vi.fn((_signal: AbortSignal) => new Promise<void>((resolve) => { finish = resolve }))
      showStartupFailureWindow(new Error('failed'), '/tmp/logs', { recoverRetry })
      const navigate = electron.webHandlers.get('will-navigate')!
      navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
      navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
      expect(recoverRetry).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(STARTUP_RECOVERY_TIMEOUT_MS)
      expect(lastRenderedHtml()).toContain('Recovery timed out')
      expect(lastRenderedHtml()).not.toContain('>Retry Kun</a>')
      navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
      expect(recoverRetry).toHaveBeenCalledOnce()
      expect(recoverRetry.mock.calls[0]![0].aborted).toBe(true)
      finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(electron.app.relaunch).not.toHaveBeenCalled()
      recoverRetry.mockResolvedValueOnce(undefined)
      navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
      await vi.advanceTimersByTimeAsync(0)
      expect(electron.app.relaunch).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('restores the retry action when cleanup throws synchronously', () => {
    showStartupFailureWindow(new Error('failed'), '/tmp/logs', {
      recoverRetry: () => { throw new Error('synchronous cleanup failure') }
    })
    electron.webHandlers.get('will-navigate')?.({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
    expect(lastRenderedHtml()).toContain('Retry failed: synchronous cleanup failure')
    expect(lastRenderedHtml()).toContain('Retry Kun')
    expect(electron.app.relaunch).not.toHaveBeenCalled()
  })

  it('cancels recovery when the user quits and does not relaunch on completion', async () => {
    let finish!: () => void
    showStartupFailureWindow(new Error('failed'), '/tmp/logs', {
      recoverRetry: () => new Promise<void>((resolve) => { finish = resolve })
    })
    const navigate = electron.webHandlers.get('will-navigate')!
    navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
    navigate({ preventDefault: vi.fn() }, 'kun-startup-action:quit')
    finish()
    await vi.waitFor(() => expect(lastRenderedHtml()).toContain('Recovery cancelled by Quit'))
    expect(electron.app.quit).toHaveBeenCalledOnce()
    expect(electron.app.relaunch).not.toHaveBeenCalled()
  })

  it('keeps a real recovery window alive without automatically quitting', () => {
    const window = showStartupFailureWindow(new Error('manager failed'), 'C:\\Kun\\logs')

    expect(window).toBe(electron.window)
    expect(electron.BrowserWindow).toHaveBeenCalledOnce()
    expect(electron.window.loadURL).toHaveBeenCalledWith(expect.stringMatching(/^data:text\/html/))
    expect(electron.app.quit).not.toHaveBeenCalled()

    electron.windowHandlers.get('ready-to-show')?.()
    expect(electron.window.show).toHaveBeenCalledOnce()
  })

  it('creates the recovery window before destroying the workbench window', () => {
    const workbenchWindow = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn()
    }

    const window = showStartupFailureWindow(
      new Error('manager failed'),
      'C:\\Kun\\logs',
      { replaceWindow: workbenchWindow as never }
    )

    expect(window).toBe(electron.window)
    expect(workbenchWindow.destroy).toHaveBeenCalledOnce()
    expect(electron.BrowserWindow.mock.invocationCallOrder[0])
      .toBeLessThan(workbenchWindow.destroy.mock.invocationCallOrder[0]!)
  })

  it('preserves the workbench window when recovery window creation fails', () => {
    const workbenchWindow = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn()
    }
    electron.BrowserWindow.mockImplementationOnce(() => {
      throw new Error('window creation failed')
    })

    const window = showStartupFailureWindow(
      new Error('manager failed'),
      'C:\\Kun\\logs',
      { replaceWindow: workbenchWindow as never }
    )

    expect(window).toBeNull()
    expect(workbenchWindow.destroy).not.toHaveBeenCalled()
    expect(electron.dialog.showErrorBox).toHaveBeenCalledWith(
      'Kun failed to start',
      'manager failed'
    )
  })

  it('runs only an explicit recovery action from intercepted navigation', async () => {
    const recoverRetry = vi.fn().mockResolvedValue(undefined)
    showStartupFailureWindow(new Error('manager failed'), 'C:\\Kun\\logs', { recoverRetry })
    const preventDefault = vi.fn()
    const navigate = electron.webHandlers.get('will-navigate')

    navigate?.({ preventDefault }, 'kun-startup-action:open-logs')
    await Promise.resolve()
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(electron.shell.openPath).toHaveBeenCalledWith('C:\\Kun\\logs')
    expect(electron.app.quit).not.toHaveBeenCalled()

    navigate?.({ preventDefault }, 'kun-startup-action:retry')
    await vi.waitFor(() => expect(electron.app.relaunch).toHaveBeenCalledOnce())
    expect(recoverRetry).toHaveBeenCalledOnce()
    expect(electron.app.quit).toHaveBeenCalledOnce()
  })

  it('relaunches without authorizing handoff cleanup for a client-owned Runtime conflict', async () => {
    const recoverHandoff = vi.fn().mockResolvedValue(undefined)
    const recoverRetry = vi.fn().mockResolvedValue(undefined)
    const error = new ClientRuntimeOwnerBusyError('tui', {
      kind: 'runtime',
      flavor: 'production',
      instanceId: 'tui-runtime',
      pid: 4313,
      port: 18899
    })

    showStartupFailureWindow(error, '/tmp/kun-logs', { recoverHandoff, recoverRetry })
    expect(lastRenderedHtml()).toContain('Retry Kun')
    expect(lastRenderedHtml()).not.toContain('Safely stop old Kun')

    electron.webHandlers.get('will-navigate')?.(
      { preventDefault: vi.fn() },
      'kun-startup-action:retry'
    )

    expect(recoverHandoff).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(electron.app.relaunch).toHaveBeenCalledOnce())
    expect(recoverRetry).toHaveBeenCalledOnce()
    expect(electron.app.quit).toHaveBeenCalledOnce()
  })

  it('keeps a failed Manager recheck visible and does not relaunch on repeated clicks', async () => {
    const { ServiceManagerUnavailableError } = await import('../../kun/src/manager/manager-resolution-error.js')
    let reject!: (error: Error) => void
    const recoverRetry = vi.fn(() => new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise }))
    showStartupFailureWindow(new ServiceManagerUnavailableError('transport_refused', 11288), '/tmp/logs', { recoverRetry })
    expect(lastRenderedHtml()).toContain('Recheck Kun')
    const navigate = electron.webHandlers.get('will-navigate')!
    navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
    navigate({ preventDefault: vi.fn() }, 'kun-startup-action:retry')
    expect(recoverRetry).toHaveBeenCalledOnce()
    reject(new Error('Runtime ownership cannot be verified; managerToken=secret'))
    await vi.waitFor(() => expect(lastRenderedHtml()).toContain('Runtime ownership cannot be verified'))
    expect(lastRenderedHtml()).not.toContain('managerToken=secret')
    expect(electron.app.relaunch).not.toHaveBeenCalled()
    navigate({ preventDefault: vi.fn() }, 'kun-startup-action:quit')
    expect(electron.app.quit).toHaveBeenCalledOnce()
  })

  it('keeps recovery open when ordinary retry cleanup fails', async () => {
    const recoverRetry = vi.fn().mockRejectedValue(new Error('cleanup failed'))
    showStartupFailureWindow(new Error('manager failed'), '/tmp/kun-logs', { recoverRetry })

    electron.webHandlers.get('will-navigate')?.(
      { preventDefault: vi.fn() },
      'kun-startup-action:retry'
    )

    await vi.waitFor(() => expect(lastRenderedHtml()).toContain('Retry failed: cleanup failed'))
    expect(electron.app.relaunch).not.toHaveBeenCalled()
    expect(electron.app.quit).not.toHaveBeenCalled()
  })

  it('runs handoff recovery once and relaunches only after it succeeds', async () => {
    let finishRecovery!: () => void
    const recovery = new Promise<void>((resolve) => {
      finishRecovery = resolve
    })
    const recoverHandoff = vi.fn(() => recovery)
    showStartupFailureWindow(runtimeHandoffError(), '/tmp/kun-logs', { recoverHandoff })
    const navigate = electron.webHandlers.get('will-navigate')
    const preventDefault = vi.fn()

    navigate?.({ preventDefault }, 'kun-startup-action:retry')
    navigate?.({ preventDefault }, 'kun-startup-action:retry')

    expect(recoverHandoff).toHaveBeenCalledOnce()
    expect(electron.app.relaunch).not.toHaveBeenCalled()
    expect(electron.app.quit).not.toHaveBeenCalled()
    expect(lastRenderedHtml()).toContain('Safely stopping old Kun')

    finishRecovery()
    await vi.waitFor(() => expect(electron.app.relaunch).toHaveBeenCalledOnce())
    expect(electron.app.quit).toHaveBeenCalledOnce()
  })

  it('keeps the recovery window open and sanitized when a safe retry fails', async () => {
    const recoverHandoff = vi.fn().mockRejectedValue(
      new Error('shutdown rejected runtimeToken=secret-value')
    )
    showStartupFailureWindow(runtimeHandoffError(), '/tmp/kun-logs', { recoverHandoff })

    electron.webHandlers.get('will-navigate')?.(
      { preventDefault: vi.fn() },
      'kun-startup-action:retry'
    )

    await vi.waitFor(() => expect(lastRenderedHtml()).toContain('Retry failed'))
    expect(lastRenderedHtml()).toContain('runtimeToken=[redacted]')
    expect(lastRenderedHtml()).not.toContain('secret-value')
    expect(lastRenderedHtml()).toContain('kun-startup-action:retry')
    expect(electron.app.relaunch).not.toHaveBeenCalled()
    expect(electron.app.quit).not.toHaveBeenCalled()
  })

  it('does not relaunch after the user closes the recovery window', async () => {
    let finishRecovery!: () => void
    const recoverHandoff = vi.fn(() => new Promise<void>((resolve) => {
      finishRecovery = resolve
    }))
    showStartupFailureWindow(runtimeHandoffError(), '/tmp/kun-logs', { recoverHandoff })
    electron.webHandlers.get('will-navigate')?.(
      { preventDefault: vi.fn() },
      'kun-startup-action:retry'
    )
    electron.window.isDestroyed.mockReturnValue(true)
    electron.windowHandlers.get('closed')?.()

    finishRecovery()
    await new Promise((resolve) => setImmediate(resolve))
    expect(electron.app.relaunch).not.toHaveBeenCalled()
    expect(electron.app.quit).not.toHaveBeenCalled()
  })

  it('keeps the recovery page without any privileged preload', () => {
    showStartupFailureWindow(new Error('failed'), '/tmp/kun-logs')

    const constructorOptions = electron.BrowserWindow.mock.calls[0]?.[0] as {
      webPreferences?: { preload?: string; contextIsolation?: boolean; sandbox?: boolean }
    }
    expect(constructorOptions.webPreferences?.preload).toBeUndefined()
    expect(constructorOptions.webPreferences?.contextIsolation).toBe(true)
    expect(constructorOptions.webPreferences?.sandbox).toBe(true)
  })

  it('ignores a forged retry navigation when owner verification failed', () => {
    const recoverHandoff = vi.fn().mockResolvedValue(undefined)
    showStartupFailureWindow(runtimeHandoffError(false), '/tmp/kun-logs', { recoverHandoff })

    expect(lastRenderedHtml()).not.toContain('kun-startup-action:retry')
    electron.webHandlers.get('will-navigate')?.(
      { preventDefault: vi.fn() },
      'kun-startup-action:retry'
    )

    expect(recoverHandoff).not.toHaveBeenCalled()
    expect(electron.app.relaunch).not.toHaveBeenCalled()
  })
  it('copies a sanitized diagnostics report and confirms it on the page', async () => {
    showStartupFailureWindow(new Error('Owned Manager exited before readiness; managerToken=secret'), '/tmp/kun-missing-logs')
    electron.webHandlers.get('will-navigate')?.({ preventDefault: vi.fn() }, 'kun-startup-action:copy-diagnostics')
    await vi.waitFor(() => {
      expect(electron.clipboard.writeText).toHaveBeenCalledOnce()
      expect(lastRenderedHtml()).toContain('Diagnostics copied to the clipboard.')
    })

    const report = electron.clipboard.writeText.mock.calls[0]?.[0] as string
    expect(report).toContain('manager-exited')
    expect(report).toContain('0.3.10')
    expect(report).not.toContain('secret')
    expect(electron.app.relaunch).not.toHaveBeenCalled()
  })

  it('opens only the log file named by the diagnostic message', async () => {
    showStartupFailureWindow(
      new Error('Owned Manager exited before readiness; inspect /tmp/kun-missing/control/manager.log'),
      '/tmp/kun-logs'
    )
    expect(lastRenderedHtml()).toContain('No log file was found.')
    electron.webHandlers.get('will-navigate')?.({ preventDefault: vi.fn() }, 'kun-startup-action:open-log-file')
    await Promise.resolve()
    expect(electron.shell.openPath).toHaveBeenCalledWith('/tmp/kun-missing/control/manager.log')
  })
})


describe('structured startup diagnostics', () => {
  it('copies only startup facts and redacts the home directory', () => {
    const error = new ManagerStartLockError('unverifiable', {
      scope: 'settingsPath', path: homedir() + '/Kun/settings.election/.manager-start.lock',
      phase: 'inspect', waitedMs: 123, attemptId: 'attempt-a', ownerState: 'unknown', ownerPid: 42
    })
    Object.assign(error, { environment: { SECRET: 'never-copy' }, managerToken: 'never-copy', cause: 'chat contents' })
    const diagnostic = startupFailureDiagnostics(error)
    expect(diagnostic).toContain('[home]')
    expect(diagnostic).toContain('attempt-a')
    expect(diagnostic).not.toContain(homedir())
    expect(diagnostic).not.toContain('never-copy')
    expect(diagnostic).not.toContain('chat contents')
    expect(startupFailurePresentation(error).message).toContain('cannot verify')
    expect(parseStartupFailureAction('kun-startup-action:copy-diagnostics')).toBe('copy-diagnostics')
    expect(startupFailureHtml('failed', '/logs')).toContain('Copy diagnostics')
  })
})
