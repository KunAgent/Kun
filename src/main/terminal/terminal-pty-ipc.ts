/**
 * Main-process PTY lifecycle for the built-in terminal.
 *
 * Architecture mirrors `runtime-sse-ipc.ts`: the main process owns the real
 * resource (a node-pty pseudo-terminal), streams chunks to the renderer over
 * `terminal:data`, and reports exit via `terminal:exit`. node-pty is loaded
 * lazily so a missing/broken native build disables the terminal gracefully
 * instead of crashing app startup.
 *
 * Cross-platform notes:
 *  - macOS / Linux: node-pty uses forkpty; the `$SHELL` env var (fallback
 *    /bin/zsh on mac, /bin/bash on linux) selects the program.
 *  - Windows: node-pty uses ConPTY (`useConpty: true`); Git Bash is preferred
 *    when Git for Windows is installed, followed by PowerShell and cmd.exe.
 *  - `useConpty` is a no-op on non-Windows, so we always pass it.
 */
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { spawnPtyBehindGate } from './pty-launch-gate'
import { applyShellIntegration, detectTerminalShells } from './terminal-shell-integration'
import { registerOwnedProcessGroup } from '../../../kun/src/process/owned-process.js'
import { mergeProcessEnvironments } from '../../../kun/src/process/process-environment.js'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { IPty } from 'node-pty'
import { buildShellEnv, loadNodePty, resolveTerminalShellCandidates } from './pty-environment'
export { resolveTerminalShellCandidates }
import {
  applyKunCliEnv,
  type KunCliLaunch
} from './terminal-agent-cli-env'
import {
  TERMINAL_AGENT_CALLBACK_APPENDIX,
  TERMINAL_DEFAULT_COLS,
  TERMINAL_DEFAULT_ROWS,
  TERMINAL_MAX_SESSIONS,
  TERMINAL_RING_BUFFER_BYTES
} from '../../shared/terminal'
import type { TerminalColorMode } from '../../shared/app-settings-terminal'
import type { TerminalProcessInfo } from '../../shared/terminal'
import {
  terminalCreatePayloadSchema,
  terminalResizePayloadSchema,
  terminalSessionIdSchema,
  terminalWritePayloadSchema
} from '../ipc/app-ipc-schemas'
import { trustedRendererSenderIsCurrent } from '../renderer-trust-policy'

type TerminalSession = {
  pty: IPty
  sender: WebContents
  /** Last ~64KB of output, replayed when a panel re-attaches. */
  ringBuffer: string
  exited: boolean
  ready: boolean
  cleanupPromise: Promise<void> | null
  exitPromise: Promise<void>
  ownership?: { stop(): Promise<void> }
  /** ADE terminal-agent unit this PTY hosts. */
  agent?: { unitId: string }
  /** Last interrupt-hint report; Esc bursts in TUIs would spam otherwise. */
  lastInterruptHintAt?: number
  /** Base name of the program the PTY started (shell or agent CLI). */
  program: string
  shell?: string
  profileEnvKey: string
}



/**
 * ADE terminal-agent launch plan. The command comes from the kun
 * Runtime admission snapshot (never renderer argv or a fresh PATH lookup).
 * The execution unit is registered before spawn; final validation checks the
 * exact enabled profile and the command whose readiness proof was captured.
 */
type AgentLaunchPlan = {
  file: string
  args: string[]
  env: Record<string, string>
  unitId: string
  admissionId: string
  kunCli: KunCliLaunch | null
}

type RuntimeFetch = NonNullable<RegisterTerminalPtyIpcOptions['runtimeFetch']>

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const body = (await response.json()) as unknown
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function resolveAgentLaunch(
  agent: {
    harnessId: string
    title: string
    task?: string
    taskWorkspaceId?: string
    parentThreadId?: string
    workspaceKind?: 'worktree' | 'local' | 'directory'
    report?: boolean
  },
  cwd: string,
  runtimeFetch: RuntimeFetch,
  resolveKunCli?: () => Promise<KunCliLaunch | null>
): Promise<AgentLaunchPlan | { error: string }> {
  const unitRes = await runtimeFetch('/v1/execution-units', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'terminal-agent',
      harnessId: agent.harnessId,
      ...(agent.taskWorkspaceId ? { workspaceId: agent.taskWorkspaceId } : {}),
      workspace: { path: cwd, kind: agent.workspaceKind ?? 'local' },
      title: agent.title,
      ...(agent.parentThreadId ? { parentThreadId: agent.parentThreadId } : {})
    })
  }).catch(() => null)
  const unit = unitRes ? await readJson(unitRes) : null
  if (!unitRes?.ok) return { error: typeof unit?.message === 'string' ? unit.message.slice(0, 512)
    : 'Kun could not prepare this terminal Agent. Test and enable its profile in Agent settings.' }
  const unitId = typeof unit?.unitId === 'string' ? unit.unitId : null
  if (!unitId) {
    return { error: 'Failed to register the terminal agent with kun.' }
  }
  const tokens = unit?.tokens as { workerCallback?: unknown; hookIngest?: unknown } | undefined
  const launch = unit?.launch as { command?: unknown; argv?: unknown; taskFlag?: unknown;
    args?: unknown; env?: unknown; admissionId?: unknown } | undefined
  if (typeof launch?.command !== 'string' || !isAbsolute(launch.command) ||
    !Array.isArray(launch.argv) || !launch.argv.every((arg) => typeof arg === 'string') ||
    typeof launch.admissionId !== 'string' || !launch.admissionId.trim()) {
    reportAgentEvent(runtimeFetch, `/v1/execution-units/${encodeURIComponent(unitId)}/exit`, { exitCode: 1, signal: 'invalid-launch' })
    return { error: 'Kun did not provide a checked terminal Agent command. Test and enable its profile again.' }
  }
  const endpoint = typeof unit?.endpoint === 'string' ? unit.endpoint : ''
  const env: Record<string, string> = { KUN_UNIT_ID: unitId }
  if (endpoint) env.KUN_WORKER_ENDPOINT = endpoint
  if (typeof tokens?.workerCallback === 'string') env.KUN_WORKER_TOKEN = tokens.workerCallback
  if (typeof tokens?.hookIngest === 'string') env.KUN_HOOK_TOKEN = tokens.hookIngest
  if (launch?.env && typeof launch.env === 'object') {
    for (const [key, value] of Object.entries(launch.env as Record<string, unknown>)) {
      if (typeof value === 'string') env[key] = value
    }
  }
  const argv = [...launch.argv]
  let task = agent.task?.trim()
  if (task) {
    // `argv` injection is the design-doc default; a harness may also declare
    // a flag that carries the initial task. The callback appendix
    // rides along only when the credentials it relies on exist.
    if (agent.report !== false && env.KUN_WORKER_ENDPOINT && env.KUN_WORKER_TOKEN) {
      task += TERMINAL_AGENT_CALLBACK_APPENDIX
    }
    if (typeof launch.taskFlag === 'string' && launch.taskFlag) {
      argv.push(launch.taskFlag, task)
    } else {
      argv.push(task)
    }
  }
  const extraArgs = Array.isArray(launch?.args) ? launch.args.filter((a): a is string => typeof a === 'string') : []
  const kunCli = (await resolveKunCli?.().catch(() => null)) ?? null
  return { file: launch.command, args: [...argv, ...extraArgs], env, unitId, admissionId: launch.admissionId, kunCli }
}

async function validateAgentLaunch(plan: AgentLaunchPlan, runtimeFetch: RuntimeFetch): Promise<void> {
  const response = await runtimeFetch(`/v1/execution-units/${encodeURIComponent(plan.unitId)}/validate-launch`, {
    method: 'POST', body: JSON.stringify({ admissionId: plan.admissionId })
  }).catch(() => null)
  const body = response ? await readJson(response) : null
  if (!response?.ok) throw new Error(typeof body?.message === 'string' ? body.message.slice(0, 512)
    : 'Terminal Agent launch is no longer ready. Test and enable its profile in Agent settings.')
  if (body?.command !== plan.file) throw new Error('Terminal Agent command changed before launch. Test and enable its profile again.')
}

function reportAgentEvent(
  runtimeFetch: RuntimeFetch | undefined,
  path: string,
  body: unknown
): void {
  if (!runtimeFetch) return
  void runtimeFetch(path, { method: 'POST', body: JSON.stringify(body) }).catch(() => undefined)
}

function pushToRingBuffer(session: TerminalSession, chunk: string): void {
  session.ringBuffer += chunk
  if (session.ringBuffer.length > TERMINAL_RING_BUFFER_BYTES) {
    session.ringBuffer = session.ringBuffer.slice(-TERMINAL_RING_BUFFER_BYTES)
  }
}

function sendToSender(sender: WebContents, channel: string, payload: unknown): void {
  if (sender.isDestroyed()) return
  sender.send(channel, payload)
}

export type RegisterTerminalPtyIpcOptions = {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  logError: (category: string, message: string, detail?: unknown) => void
  /**
   * Resolve the current terminal color mode so the spawned shell's env can be
   * tuned (e.g. dropping COLORTERM in monochrome mode). Defaults to 'none'
   * when not provided.
   */
  getTerminalColorMode?: () => TerminalColorMode | Promise<TerminalColorMode>
  /**
   * Kun runtime HTTP access for terminal-agent registration/exit/hints.
   * Required only when a create carries `agent`.
   */
  runtimeFetch?: (path: string, init?: { method?: string; body?: string }) => Promise<Response>
  /**
   * Resolve the bundled `kun` CLI for terminal-agent PTYs: the
   * launch's bin dir is prepended to PATH and `KUN_CLI` exports the
   * absolute command. Only consulted when a create carries `agent`.
   */
  resolveKunCli?: () => Promise<KunCliLaunch | null>
  /** Test seam for native PTY and setup cancellation. */
  loadPty?: () => Promise<Pick<typeof import('node-pty'), 'spawn'> | null>
  /** Directory for the shell-integration hook files (OSC 633 command marks). */
  shellIntegrationDir?: string
  /** Returns the trusted workbench renderer entry URL used to authenticate IPC senders. */
  getTrustedRendererUrl: () => string
}

export type TerminalPtyController = {
  hasOpenOrPendingSessions: () => boolean
  listSessionIds: () => string[]
  processInfo: (sessionId: string) => TerminalProcessInfo | null
  disposeAll: () => void
  disposeAllAndWait: () => Promise<void>
}

export function registerTerminalPtyIpc(options: RegisterTerminalPtyIpcOptions): TerminalPtyController {
  const { ipcMain, getMainWindow, getTrustedRendererUrl, logError, getTerminalColorMode } = options
  const assertTrustedSender = (
    event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>
  ): void => {
    if (!trustedRendererSenderIsCurrent(event, getMainWindow(), {
      trustedRendererUrl: getTrustedRendererUrl(),
      surface: 'workbench'
    })) {
      throw new Error('IPC sender is not the trusted workbench frame.')
    }
  }
  const sessions = new Map<string, TerminalSession>()

  let stopping = false
  let stopPromise: Promise<void> | null = null
  const pendingCreates = new Map<string, { promise: Promise<unknown>; cancelled: boolean }>()

  const disposeSession = (sessionId: string): Promise<boolean> => {
    const session = sessions.get(sessionId)
    if (!session) return Promise.resolve(false)
    if (!session.cleanupPromise) {
      // Publish cleanup before stop/kill can synchronously trigger onExit.
      session.cleanupPromise = Promise.resolve().then(async () => {
        const failures: unknown[] = []
        // Even a naturally exited leader may have left owned descendants.
        try { await session.ownership?.stop() } catch (error) { failures.push(error) }
        // On POSIX kill() signals a numeric PID; never target an exited leader.
        if (!session.exited) {
          try { session.pty.kill() } catch { /* Confirm exit below. */ }
        }
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Terminal native session did not exit.')), 2_000)
            void session.exitPromise.then(() => { clearTimeout(timer); resolve() })
          })
        } catch (error) { failures.push(error) }
        if (failures.length) throw new AggregateError(failures, 'Failed to close terminal session.')
        if (sessions.get(sessionId) === session) sessions.delete(sessionId)
      })
    }
    return session.cleanupPromise.then(() => true)
  }

  const logCleanupFailure = (sessionId: string, error: unknown): void => {
    logError('terminal', 'Failed to stop PTY process tree', {
      sessionId, message: error instanceof Error ? error.message : String(error)
    })
  }
  const disposeForSender = (sender: WebContents): void => {
    for (const [sessionId, session] of sessions) {
      // A starting session checks sender destruction itself after acquiring ownership.
      if (session.sender === sender && session.ready) void disposeSession(sessionId).catch((error) => logCleanupFailure(sessionId, error))
    }
  }

  // When the renderer window closes, tear down any PTY it owned. Listening
  // on the main window's webContents covers the normal single-window case.
  const watchedSenders = new WeakSet<WebContents>()
  const attachSenderCleanup = (sender: WebContents): void => {
    if (sender.isDestroyed()) {
      disposeForSender(sender)
      return
    }
    if (watchedSenders.has(sender)) return
    watchedSenders.add(sender)
    sender.once('destroyed', () => disposeForSender(sender))
  }

  const createSession = async (event: { sender: WebContents }, request: ReturnType<typeof terminalCreatePayloadSchema.parse>) => {
    const cancelled = () => stopping || event.sender.isDestroyed() || pendingCreates.get(request.sessionId)?.cancelled === true
    if (cancelled()) return { ok: false as const, message: 'Terminal service is stopping.' }

    // Re-attach to an existing session: replay the ring buffer so reopening
    // the panel shows recent output instead of a blank screen.
    const existing = sessions.get(request.sessionId)
    if (existing && !existing.ready && !existing.cleanupPromise) {
      return { ok: false as const, message: 'Terminal session is already starting.' }
    }
    if (existing && !existing.exited && !existing.cleanupPromise) {
      if (request.env && JSON.stringify(Object.entries(request.env).sort()) !== existing.profileEnvKey) {
        return { ok: false as const, message: 'A terminal environment cannot be changed after launch. Open a new terminal.' }
      }
      if (existing.ringBuffer) {
        sendToSender(event.sender, 'terminal:data', {
          sessionId: request.sessionId,
          data: existing.ringBuffer
        })
      }
      // Rebind to the current sender in case the window was recreated.
      existing.sender = event.sender
      attachSenderCleanup(event.sender)
      return { ok: true as const, sessionId: request.sessionId, replayed: true, ...(existing.shell ? { shell: existing.shell } : {}) }
    }
    if (existing) {
      await disposeSession(request.sessionId)
      if (cancelled()) return { ok: false as const, message: 'Terminal service is stopping.' }
    }

    const ptyModule = await (options.loadPty ?? loadNodePty)()
    if (!ptyModule) {
      return {
        ok: false as const,
        message: 'The terminal backend (node-pty) is not available on this system.'
      }
    }

    const cols = request.cols ?? TERMINAL_DEFAULT_COLS
    const rows = request.rows ?? TERMINAL_DEFAULT_ROWS
    const cwd = request.cwd && request.cwd.trim() ? request.cwd.trim() : homedir()
    let colorMode: TerminalColorMode = 'none'
    try {
      colorMode = (await getTerminalColorMode?.()) ?? 'none'
    } catch (error) {
      logError('terminal', 'Failed to resolve terminal color mode', {
        sessionId: request.sessionId,
        message: error instanceof Error ? error.message : String(error)
      })
    }

    if (cancelled()) return { ok: false as const, message: 'Terminal service is stopping.' }
    if (sessions.has(request.sessionId)) return { ok: false as const, message: 'Terminal session is already starting.' }

    let agentPlan: AgentLaunchPlan | undefined
    if (request.agent) {
      if (!options.runtimeFetch) {
        return { ok: false as const, message: 'Terminal agents require a kun runtime connection.' }
      }
      const resolved = await resolveAgentLaunch(
        request.agent,
        cwd,
        options.runtimeFetch,
        options.resolveKunCli
      )
      if ('error' in resolved) return { ok: false as const, message: resolved.error }
      agentPlan = resolved
      if (cancelled()) {
        reportAgentEvent(options.runtimeFetch,
          `/v1/execution-units/${agentPlan.unitId}/exit`, { exitCode: 1, signal: 'cancelled' })
        return { ok: false as const, message: 'Terminal service is stopping.' }
      }
    }

    let pty: IPty | undefined
    let launch: Awaited<ReturnType<typeof spawnPtyBehindGate>> | undefined
    const spawnAttempts: Array<{ file: string; message: string }> = []
    // A requested shell is honoured only when it is one this machine lists.
    const requestedShell = request.shell && !agentPlan
      ? detectTerminalShells().find((shell) => shell.path === request.shell)
      : undefined
    const candidates = agentPlan
      ? [{ file: agentPlan.file, args: agentPlan.args, gitBash: false }]
      : requestedShell ? [{ file: requestedShell.path, args: [], gitBash: false }] : resolveTerminalShellCandidates()
    let integrated = false
    let spawnedFile = ''
    for (const candidate of candidates) {
      try {
        let env = buildShellEnv(colorMode)
        if (candidate.gitBash) env.CHERE_INVOKING = '1'
        if (agentPlan) {
          Object.assign(env, agentPlan.env)
          if (agentPlan.kunCli) applyKunCliEnv(env, agentPlan.kunCli)
        } else if (request.env) {
          env = mergeProcessEnvironments(process.platform, env, request.env)
        }
        const integration = !agentPlan && request.shellIntegration
          ? await applyShellIntegration(candidate.file, options.shellIntegrationDir, env)
          : null
        if (integration) Object.assign(env, integration.env)
        integrated = integration !== null
        launch = await spawnPtyBehindGate(ptyModule, candidate.file, integration ? [...candidate.args, ...integration.args] : candidate.args, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env,
          // ConPTY on Windows, ignored elsewhere.
          useConpty: true
        }, cancelled, agentPlan ? () => validateAgentLaunch(agentPlan!, options.runtimeFetch!) : undefined)
        pty = launch.pty
        spawnedFile = candidate.file
        break
      } catch (error) {
        spawnAttempts.push({
          file: candidate.file,
          message: error instanceof Error ? error.message : String(error)
        })
      }
    }
    // A registered unit whose PTY never started must not linger as a live row.
    if (!pty && agentPlan) {
      reportAgentEvent(options.runtimeFetch,
        `/v1/execution-units/${agentPlan.unitId}/exit`, { exitCode: 1, signal: 'spawn-failed' })
    }

    if (!pty) {
      const message = spawnAttempts.length > 0
        ? `Failed to start a terminal shell: ${spawnAttempts.map((attempt) => attempt.message).join('; ')}`
        : 'No terminal shell is available on this system.'
      logError('terminal', 'Failed to spawn PTY', { sessionId: request.sessionId, spawnAttempts })
      return { ok: false as const, message }
    }

    try {
      const session: TerminalSession = {
        pty,
        sender: event.sender,
        ringBuffer: '',
        exited: false,
        ready: false,
        cleanupPromise: null,
        exitPromise: launch!.exited,
        ownership: launch?.ownership,
        program: spawnedFile.split(/[\\/]/).pop() ?? '',
        profileEnvKey: JSON.stringify(Object.entries(request.env ?? {}).sort()),
        ...(agentPlan ? { agent: { unitId: agentPlan.unitId } } : { shell: spawnedFile })
      }
      sessions.set(request.sessionId, session)
      pty.onExit(({ exitCode, signal }) => {
        if (session.exited || sessions.get(request.sessionId) !== session) return
        session.exited = true
        // During setup the create path must finish acquiring ownership first.
        if (session.ready && !session.cleanupPromise) {
          void disposeSession(request.sessionId).catch((error) => logCleanupFailure(request.sessionId, error))
        }
        if (session.agent) {
          reportAgentEvent(options.runtimeFetch,
            `/v1/execution-units/${session.agent.unitId}/exit`,
            { exitCode, ...(signal !== undefined ? { signal: String(signal) } : {}) })
        }
        sendToSender(session.sender, 'terminal:exit', { sessionId: request.sessionId, exitCode })
      })
      await launch?.ready
      if (session.exited) throw new Error('Terminal exited during setup.')
      if (process.platform !== 'win32') {
        session.ownership = await registerOwnedProcessGroup(pty.pid, { trackDescendants: true, ownerLossGraceMs: 5_000 })
      }
      attachSenderCleanup(event.sender)

      pty.onData((data) => {
        if (session.exited || sessions.get(request.sessionId) !== session) return
        pushToRingBuffer(session, data)
        sendToSender(session.sender, 'terminal:data', { sessionId: request.sessionId, data })
      })

      const initialOutput = launch?.takeInitialOutput()
      if (initialOutput) {
        pushToRingBuffer(session, initialOutput)
        sendToSender(session.sender, 'terminal:data', { sessionId: request.sessionId, data: initialOutput })
      }

      if (session.exited) throw new Error('Terminal exited during setup.')
      if (cancelled()) {
        await disposeSession(request.sessionId)
        return { ok: false as const, message: 'Terminal service is stopping.' }
      }
      if (agentPlan) await validateAgentLaunch(agentPlan, options.runtimeFetch!)
      // Validation can yield while shutdown closes admission. Neither platform
      // may release its suspended shell after that cancellation.
      if (session.exited) throw new Error('Terminal exited during setup.')
      if (cancelled()) {
        await disposeSession(request.sessionId)
        return { ok: false as const, message: 'Terminal service is stopping.' }
      }
      session.ready = true
      launch?.release()
      return {
        ok: true as const,
        sessionId: request.sessionId,
        ...(agentPlan ? { unitId: agentPlan.unitId } : { shell: spawnedFile }),
        ...(integrated ? { shellIntegration: true } : {})
      }
    } catch (error) {
      try {
        await disposeSession(request.sessionId)
      } catch (cleanupError) {
        logCleanupFailure(request.sessionId, cleanupError)
      }
      const message = error instanceof Error ? error.message : String(error)
      logError('terminal', 'Failed to spawn PTY', { sessionId: request.sessionId, message })
      return { ok: false as const, message }
    }
  }

  ipcMain.handle('terminal:create', async (event, args: unknown) => {
    assertTrustedSender(event)
    const request = terminalCreatePayloadSchema.parse(args)
    const current = pendingCreates.get(request.sessionId)
    if (current) return request.env
      ? { ok: false as const, message: 'Terminal session is already starting; open a new terminal to apply its environment.' }
      : current.promise
    // Count each starting/live ID once, including pre-spawn awaits. Exited
    // leaders still draining their trees block workspace cleanup, not new tabs.
    const occupied = new Set(pendingCreates.keys())
    for (const [id, session] of sessions) {
      if (!session.exited) occupied.add(id)
    }
    if (!occupied.has(request.sessionId) && occupied.size >= TERMINAL_MAX_SESSIONS) {
      return { ok: false as const, message: `Too many terminal sessions (limit ${TERMINAL_MAX_SESSIONS}).` }
    }
    const promise = Promise.resolve().then(() => createSession(event, request))
    pendingCreates.set(request.sessionId, { promise, cancelled: false })
    try { return await promise } finally { pendingCreates.delete(request.sessionId) }
  })

  ipcMain.handle('terminal:write', async (event, args: unknown) => {
    assertTrustedSender(event)
    const request = terminalWritePayloadSchema.parse(args)
    const session = sessions.get(request.sessionId)
    if (stopping || !session || !session.ready || session.exited || session.cleanupPromise) return false
    // Interrupt inference: a Ctrl+C or a bare Escape inside a
    // terminal-agent PTY is recorded so the next Stop hook reads cancelled.
    if (session.agent && (request.data === '\x03' || request.data === '\x1b')) {
      const now = Date.now()
      if (!session.lastInterruptHintAt || now - session.lastInterruptHintAt > 1_500) {
        session.lastInterruptHintAt = now
        reportAgentEvent(options.runtimeFetch,
          `/v1/execution-units/${session.agent.unitId}/interrupt-hint`, {})
      }
    }
    try {
      session.pty.write(request.data)
      return true
    } catch (error) {
      logError('terminal', 'Failed to write to PTY', {
        sessionId: request.sessionId,
        message: error instanceof Error ? error.message : String(error)
      })
      return false
    }
  })

  ipcMain.handle('terminal:resize', async (event, args: unknown) => {
    assertTrustedSender(event)
    const request = terminalResizePayloadSchema.parse(args)
    const session = sessions.get(request.sessionId)
    if (stopping || !session || !session.ready || session.exited || session.cleanupPromise) return false
    try {
      session.pty.resize(request.cols, request.rows)
      return true
    } catch (error) {
      logError('terminal', 'Failed to resize PTY', {
        sessionId: request.sessionId,
        message: error instanceof Error ? error.message : String(error)
      })
      return false
    }
  })

  ipcMain.handle('terminal:dispose', async (event, sessionId: unknown) => {
    assertTrustedSender(event)
    const normalized = terminalSessionIdSchema.parse(sessionId)
    const pending = pendingCreates.get(normalized)
    const session = sessions.get(normalized)
    if (pending && (!session?.ready || session.cleanupPromise)) {
      pending.cancelled = true
      await pending.promise
      // Setup owns cleanup until registration completes, including late handles.
      await sessions.get(normalized)?.cleanupPromise
      return true
    }
    return disposeSession(normalized)
  })

  // If the main window is recreated (e.g. on macOS reactivation), make sure
  // stale sessions bound to a destroyed window are torn down.
  const mainWindow = getMainWindow()
  if (mainWindow && !mainWindow.isDestroyed()) {
    attachSenderCleanup(mainWindow.webContents)
  }
  const disposeAllAndWait = (): Promise<void> => {
    if (stopPromise) return stopPromise
    stopping = true
    stopPromise = (async () => {
      await Promise.allSettled([...pendingCreates.values()].map(({ promise }) => promise))
      const results = await Promise.allSettled([...sessions.keys()].map(disposeSession))
      const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Failed to stop terminal process trees.')
    })()
    return stopPromise
  }
  return {
    hasOpenOrPendingSessions: () => pendingCreates.size > 0 || sessions.size > 0,
    listSessionIds: () => [...sessions.keys()],
    processInfo: (sessionId) => {
      const session = sessions.get(sessionId)
      if (!session || session.exited || !session.ready || session.cleanupPromise) return null
      let foreground: string | null = null
      try { foreground = session.pty.process || null } catch { /* PTY already closed. */ }
      const shell = session.program.replace(/^-/, '')
      const current = foreground?.split(/[\\/]/).pop()?.replace(/^-/, '') ?? null
      return { process: current, shell, busy: Boolean(session.agent) || (current !== null && current !== shell) }
    },
    disposeAllAndWait,
    disposeAll: () => { void disposeAllAndWait().catch((error) => logCleanupFailure('all', error)) }
  }
}
