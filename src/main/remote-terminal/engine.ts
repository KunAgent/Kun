import { logWarn } from '../logger'
import { RemoteTerminalService, type TerminalServiceDependencies } from './session-service'
import { spawnRemoteTerminal, terminalSupported, tmuxExecutable } from './pty-host'
import { createReplayScreens, loadTerminalScreens, type TerminalScreenFactory } from './screen'
import { TerminalActivityIndicator } from './indicator'
import { resolveOriginWorkspace, type RuntimeInvoke, type WorkspaceReader } from './origin-workspace'

/**
 * Main-process terminal engine for phone sessions.
 *
 * One service per app with real PTY and headless-screen backends behind ports,
 * a bounded sweep timer and an app-quit stop. A project origin requires the
 * authorized runtime read and the host's own thread record (`readWorkspace`).
 * An explicit standalone shell starts in the host user's home instead.
 */
const SWEEP_MS = 5_000
const engines = new Set<{ service: RemoteTerminalService; timer: ReturnType<typeof setInterval> }>()

export type TerminalEnginePorts = {
  /** Authorized runtime read (`code.history`/`agent.history`) through the relay lease. */
  invoke: RuntimeInvoke
  /** Host-side lookup of the approved project directory for that origin. */
  readWorkspace: WorkspaceReader
  readDirectory?: TerminalServiceDependencies['readDirectory']
  resolveFolder?: TerminalServiceDependencies['resolveFolder']
}

export function createTerminalEngine(ports: TerminalEnginePorts): RemoteTerminalService {
  let screens: TerminalScreenFactory = createReplayScreens()
  let supported = false
  let probe: Promise<void> | undefined
  // The native PTY and headless emulator are only paid for once a connected
  // phone asks for terminal capability or starts one, never at app startup.
  // Catalog negotiation awaits `whenReady`, so a healthy backend is still
  // advertised on the first capability query.
  const ensureBackend = (): Promise<void> => {
    const pending = probe ?? Promise.all([loadTerminalScreens(), terminalSupported()])
      .then(([loaded, ready]) => {
        screens = loaded
        supported = ready && loaded.fullScreen === true
        if (!supported) logWarn('remote-terminal', 'PTY or headless emulator unavailable; phone terminals are not advertised')
      })
      .catch((error) => logWarn('remote-terminal', 'terminal backend probe failed', {
        message: error instanceof Error ? error.message : String(error)
      }))
    probe = pending
    return pending
  }
  const service = new RemoteTerminalService({
    readDirectory: ports.readDirectory,
    resolveFolder: ports.resolveFolder,
    tmuxAvailable: () => Boolean(tmuxExecutable()),
    resolveOrigin: (authority, origin) => resolveOriginWorkspace(ports.invoke, ports.readWorkspace, authority, origin),
    spawn: async (spec, receive, cancelled) => {
      await ensureBackend()
      return spawnRemoteTerminal(spec, receive, cancelled)
    },
    screens: {
      get fullScreen() { return screens.fullScreen },
      create: (cols, rows) => screens.create(cols, rows)
    },
    supported: () => {
      void ensureBackend()
      return supported
    },
    whenReady: ensureBackend,
    activity: new TerminalActivityIndicator(),
    log: (message, detail) => logWarn('remote-terminal', message, detail)
  })
  const timer = setInterval(() => { void service.sweep() }, SWEEP_MS)
  if (typeof timer.unref === 'function') timer.unref()
  engines.add({ service, timer })
  return service
}

export async function stopBuiltinTerminalEngines(): Promise<void> {
  const results = await Promise.allSettled([...engines].map(async (engine) => {
    await engine.service.stopAll('application_quit')
    clearInterval(engine.timer)
    engines.delete(engine)
  }))
  const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length) throw new AggregateError(failures, 'TERMINAL_CLOSE_UNCONFIRMED')
}
