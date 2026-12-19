import { spawn, type ChildProcess } from 'node:child_process'
import type { ApprovalActionEnvelope } from '../../contracts/approvals.js'
import type { ToolCallLike, ToolHostContext } from '../../ports/tool-host.js'
import type { SkillRuntime } from '../../skills/skill-runtime.js'
import { shellSpawnEnv, waitForSpawnExit, withToolBoundary } from './builtin-tool-utils.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import {
  discoverEgoBrowser,
  type EgoBrowserDiscovery,
  type EgoBrowserDiscoveryOptions
} from './ego-browser-binary.js'
import { LocalToolHost, type LocalTool } from './local-tool-host.js'

export const EGO_BROWSER_SKILL_ID = 'ego-browser'
export const EGO_BROWSER_TOOL_NAME = 'ego_browser'

const EGO_BROWSER_ACTIONS = ['status', 'skill', 'run', 'import_list', 'upgrade'] as const
type EgoBrowserAction = (typeof EGO_BROWSER_ACTIONS)[number]

const READ_ONLY_ACTIONS = new Set<EgoBrowserAction>(['status', 'skill', 'import_list'])
const SERVER_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u
const DEFAULT_RUN_TIMEOUT_MS = 120_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 600_000
const UTILITY_TIMEOUT_MS = 30_000
const UPGRADE_TIMEOUT_MS = 300_000
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024
const MAX_OUTPUT_CHARS = 64_000
const END_OF_GUIDE_MARKER = '[ego-browser:skill] end of guide'

export type EgoBrowserCommandRequest = {
  binaryPath: string
  args: readonly string[]
  stdin?: string
  timeoutMs: number
  signal?: AbortSignal
}

export type EgoBrowserCommandResult = {
  exitCode: number | null
  stdout: string
  stderr: string
  truncated: boolean
  durationMs: number
  timedOut?: boolean
}

export type EgoBrowserCommandRunner = (
  request: EgoBrowserCommandRequest
) => Promise<EgoBrowserCommandResult>

export type EgoBrowserToolProviderOptions = {
  skillRuntime?: Pick<SkillRuntime, 'hasAvailableSkill'>
  discover?: (options?: EgoBrowserDiscoveryOptions) => EgoBrowserDiscovery
  runCommand?: EgoBrowserCommandRunner
  /** Test seam: always advertise even when skillRuntime is omitted. */
  alwaysAdvertise?: boolean
}

const TOOL_DESCRIPTION = [
  'Control the local ego lite Chromium browser via the ego-browser CLI.',
  'Use action="status" to verify ego lite installation and CLI version.',
  'Use action="skill" before your first browser task to read the live usage guide matching the installed ego lite version.',
  'Use action="run" with an ESM Node.js script (piped directly into `ego-browser nodejs` without shell quoting issues) to manage task spaces, navigate pages, take snapshots/screenshots, interact with elements, upload/download files, hand off login/CAPTCHA to the user, and finish the space.',
  'Use action="import_list" to inspect importable browser profiles.',
  'Use action="upgrade" only with explicit user approval (requires confirm_upgrade=true).',
  'Never use ego_browser to inspect Kun in-app design canvas or component previews.'
].join(' ')

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [...EGO_BROWSER_ACTIONS],
      description: 'Operation to perform: status, skill, run, import_list, or upgrade.'
    },
    script: {
      type: 'string',
      description: 'Required when action="run". ESM JavaScript executed by `ego-browser nodejs` via stdin.'
    },
    server_name: {
      type: 'string',
      description: 'Optional named browser service passed as --ego-server-name=<name> (1-64 ASCII letters, digits, ".", "_", "-").'
    },
    timeout_ms: {
      type: 'integer',
      minimum: MIN_TIMEOUT_MS,
      maximum: MAX_TIMEOUT_MS,
      description: `Optional execution timeout in milliseconds for action="run" (default ${DEFAULT_RUN_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS}).`
    },
    confirm_upgrade: {
      type: 'boolean',
      description: 'Required and must be true for action="upgrade", only after the user explicitly approved upgrading ego lite.'
    }
  },
  required: ['action'],
  additionalProperties: false
} as const

function isEgoBrowserAction(value: unknown): value is EgoBrowserAction {
  return typeof value === 'string' && (EGO_BROWSER_ACTIONS as readonly string[]).includes(value)
}

function isReadOnlyAction(value: unknown): boolean {
  return isEgoBrowserAction(value) && READ_ONLY_ACTIONS.has(value)
}

function clampTimeout(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(value)))
}

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  return {
    text: `${text.slice(0, maxChars)}\n...[output truncated at ${maxChars} chars]`,
    truncated: true
  }
}

function summarizeScript(script: string): string {
  const firstLines = script
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'))
    .slice(0, 3)
    .join(' ; ')
  if (!firstLines) return '(empty script)'
  return firstLines.length > 220 ? `${firstLines.slice(0, 217)}...` : firstLines
}

function missingInstallHint(discovery: EgoBrowserDiscovery): string {
  if (discovery.platform === 'darwin') {
    return discovery.appPath
      ? `Found ego lite app at "${discovery.appPath}", but the ego-browser helper binary was not found. Open ego lite and complete onboarding or reinstall from https://lite.ego.app/.`
      : 'ego lite is not installed. Load the ego-browser skill reference "references/install.md" and "references/install-macos.md" (or run scripts/install.sh) to install ego lite, then complete onboarding.'
  }
  if (discovery.platform === 'win32') {
    return 'ego lite is not installed or ego-browser is not on PATH. Load "references/install.md" and "references/install-windows.md" to install from https://lite.ego.app/ and finish onboarding.'
  }
  return 'ego-browser was not found on this machine. Check https://lite.ego.app/ or read "references/install.md" in the ego-browser skill.'
}

function killCliProcess(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // Process already exited.
      }
    }
  }, 1_500)
  timer.unref?.()
}

/**
 * Runs the `ego-browser` CLI directly (`shell: false`) without wrapping it in
 * a process-group/job-object sweeper: `ego-browser` may launch or talk to the
 * user's persistent `ego lite` browser application, which must remain alive
 * with the user's open tabs after the CLI invocation finishes.
 */
export async function runEgoBrowserCommand(
  request: EgoBrowserCommandRequest
): Promise<EgoBrowserCommandResult> {
  const startedAt = Date.now()
  if (request.signal?.aborted) {
    throw new Error('ego-browser command aborted before start')
  }
  const child = spawn(request.binaryPath, request.args, {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: shellSpawnEnv(process.env)
  })

  const stdoutChunks: Buffer[] = []
  const stderrChunks: Buffer[] = []
  let stdoutBytes = 0
  let stderrBytes = 0
  let captureTruncated = false

  const append = (chunks: Buffer[], currentBytes: number, chunk: Buffer): number => {
    if (currentBytes >= MAX_CAPTURE_BYTES) {
      captureTruncated = true
      return currentBytes
    }
    const remaining = MAX_CAPTURE_BYTES - currentBytes
    if (chunk.length > remaining) {
      chunks.push(chunk.subarray(0, remaining))
      captureTruncated = true
      return MAX_CAPTURE_BYTES
    }
    chunks.push(chunk)
    return currentBytes + chunk.length
  }

  child.stdout?.on('data', (chunk: Buffer | string) => {
    stdoutBytes = append(stdoutChunks, stdoutBytes, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderrBytes = append(stderrChunks, stderrBytes, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  })

  if (child.stdin) {
    child.stdin.on('error', () => undefined)
    if (request.stdin !== undefined) {
      child.stdin.end(request.stdin, 'utf8')
    } else {
      child.stdin.end()
    }
  }

  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    killCliProcess(child)
  }, request.timeoutMs)
  timeout.unref?.()

  const onAbort = (): void => {
    killCliProcess(child)
  }
  request.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const exitCode = await waitForSpawnExit(child, { flushAfterExitMs: 80 })
    const rawStdout = Buffer.concat(stdoutChunks).toString('utf8')
    const rawStderr = Buffer.concat(stderrChunks).toString('utf8')
    const out = truncateText(rawStdout, MAX_OUTPUT_CHARS)
    const err = truncateText(rawStderr, MAX_OUTPUT_CHARS)
    return {
      exitCode,
      stdout: out.text,
      stderr: err.text,
      truncated: captureTruncated || out.truncated || err.truncated,
      durationMs: Date.now() - startedAt,
      ...(timedOut ? { timedOut: true } : {})
    }
  } finally {
    clearTimeout(timeout)
    request.signal?.removeEventListener('abort', onAbort)
  }
}

function canAdvertiseEgoBrowser(
  context: ToolHostContext,
  options: EgoBrowserToolProviderOptions
): boolean {
  if (context.fastContext === true) return false
  if (
    context.agentSurface === 'design' ||
    context.guiDesignMode === true ||
    Boolean(context.guiDesignArtifact) ||
    context.designPreviewOnly === true
  ) {
    return false
  }
  if (options.alwaysAdvertise) return true
  if (context.activeSkillIds?.includes(EGO_BROWSER_SKILL_ID)) return true
  if (!options.skillRuntime) return false
  return options.skillRuntime.hasAvailableSkill(
    EGO_BROWSER_SKILL_ID,
    context.workspace,
    context.blockedSkillIds,
    context.allowedSkillIds
  )
}

function buildEgoApprovalAction(
  call: ToolCallLike,
  context: ToolHostContext
): ApprovalActionEnvelope {
  const action = typeof call.arguments.action === 'string' ? call.arguments.action : 'run'
  const script = typeof call.arguments.script === 'string' ? call.arguments.script : ''
  const serverName = typeof call.arguments.server_name === 'string' ? call.arguments.server_name.trim() : ''
  const targetValue = action === 'upgrade'
    ? 'ego-browser upgrade'
    : `ego-browser nodejs${serverName ? ` (--ego-server-name=${serverName})` : ''}: ${summarizeScript(script)}`
  return {
    version: 1,
    kind: 'external-effect',
    toolName: EGO_BROWSER_TOOL_NAME,
    providerId: 'ego-browser',
    providerKind: 'built-in',
    toolKind: 'tool_call',
    effects: {
      network: true,
      externalWrite: true,
      processExecution: true,
      guiAutomation: true
    },
    arguments: {
      action,
      ...(serverName ? { server_name: serverName } : {}),
      ...(script ? { script_preview: summarizeScript(script) } : {})
    },
    workspace: context.workspace || '.',
    targets: [{ kind: 'command', value: targetValue.slice(0, 2_048) }],
    reason: action === 'upgrade'
      ? 'Upgrade the local ego lite browser application.'
      : 'Run a browser automation script in the user\'s ego lite browser.'
  }
}

function buildEgoApprovalSummary(action: ApprovalActionEnvelope): string {
  const op = typeof action.arguments.action === 'string' ? action.arguments.action : 'run'
  if (op === 'upgrade') return 'Upgrade ego lite browser via ego-browser upgrade'
  const preview = typeof action.arguments.script_preview === 'string'
    ? action.arguments.script_preview
    : ''
  return preview
    ? `Control ego lite browser: ${preview}`
    : 'Control ego lite browser via ego-browser nodejs'
}

export function createEgoBrowserTool(
  options: EgoBrowserToolProviderOptions = {}
): LocalTool {
  const discover = options.discover ?? discoverEgoBrowser
  const runCommand = options.runCommand ?? runEgoBrowserCommand

  return LocalToolHost.defineTool({
    name: EGO_BROWSER_TOOL_NAME,
    description: TOOL_DESCRIPTION,
    inputSchema: INPUT_SCHEMA as unknown as Record<string, unknown>,
    toolKind: 'tool_call',
    sideEffect: 'unknown',
    effects: {
      network: true,
      externalWrite: true,
      processExecution: true,
      guiAutomation: true
    },
    policy: 'auto',
    classifyCall: (args) => {
      if (isReadOnlyAction(args.action)) {
        return {
          sideEffect: 'read-only',
          effects: {
            network: false,
            externalWrite: false,
            processExecution: true,
            guiAutomation: false
          }
        }
      }
      return {
        sideEffect: 'unknown',
        effects: {
          network: true,
          externalWrite: true,
          processExecution: true,
          guiAutomation: true
        }
      }
    },
    requiresExplicitApproval: (call) => !isReadOnlyAction(call.arguments.action),
    buildApprovalAction: buildEgoApprovalAction,
    buildApprovalSummary: buildEgoApprovalSummary,
    shouldAdvertise: (context) => canAdvertiseEgoBrowser(context, options),
    execute: async (args, context) => withToolBoundary(async () => {
      if (!isEgoBrowserAction(args.action)) {
        return {
          output: {
            error: `Unsupported action "${String(args.action ?? '')}". Expected one of: ${EGO_BROWSER_ACTIONS.join(', ')}.`
          },
          isError: true
        }
      }

      const action = args.action
      const discovery = discover()
      const rawServerName = typeof args.server_name === 'string' ? args.server_name.trim() : ''
      if (rawServerName && !SERVER_NAME_PATTERN.test(rawServerName)) {
        return {
          output: {
            action,
            error: 'server_name must be 1-64 ASCII letters, digits, ".", "_", or "-".'
          },
          isError: true
        }
      }
      const serverArgs = rawServerName ? [`--ego-server-name=${rawServerName}`] : []

      if (action === 'status') {
        if (!discovery.available || !discovery.binaryPath) {
          return {
            output: {
              action: 'status',
              available: false,
              platform: discovery.platform,
              ...(discovery.appPath ? { appPath: discovery.appPath } : {}),
              hint: missingInstallHint(discovery)
            }
          }
        }
        try {
          const versionResult = await runCommand({
            binaryPath: discovery.binaryPath,
            args: ['--version'],
            timeoutMs: UTILITY_TIMEOUT_MS,
            signal: context.abortSignal
          })
          const versionText = versionResult.stdout.trim() || versionResult.stderr.trim() || undefined
          return {
            output: {
              action: 'status',
              available: versionResult.exitCode === 0,
              binaryPath: discovery.binaryPath,
              source: discovery.source,
              platform: discovery.platform,
              ...(discovery.appPath ? { appPath: discovery.appPath } : {}),
              version: versionText,
              ...(versionResult.exitCode !== 0
                ? {
                    exitCode: versionResult.exitCode,
                    stderr: versionResult.stderr.trim() || undefined
                  }
                : {})
            }
          }
        } catch (error) {
          return {
            output: {
              action: 'status',
              available: false,
              binaryPath: discovery.binaryPath,
              source: discovery.source,
              platform: discovery.platform,
              ...(discovery.appPath ? { appPath: discovery.appPath } : {}),
              error: error instanceof Error ? error.message : String(error)
            },
            isError: true
          }
        }
      }

      if (!discovery.available || !discovery.binaryPath) {
        return {
          output: {
            action,
            code: 'ego_browser_not_found',
            error: 'ego-browser CLI was not found.',
            platform: discovery.platform,
            ...(discovery.appPath ? { appPath: discovery.appPath } : {}),
            hint: missingInstallHint(discovery)
          },
          isError: true
        }
      }

      if (action === 'skill') {
        const result = await runCommand({
          binaryPath: discovery.binaryPath,
          args: [...serverArgs, 'skill'],
          timeoutMs: UTILITY_TIMEOUT_MS,
          signal: context.abortSignal
        })
        const complete = result.stdout.includes(END_OF_GUIDE_MARKER)
        return {
          output: {
            action: 'skill',
            binaryPath: discovery.binaryPath,
            exitCode: result.exitCode,
            guide: result.stdout,
            ...(result.stderr.trim() ? { stderr: result.stderr } : {}),
            complete,
            truncated: result.truncated,
            durationMs: result.durationMs
          },
          ...(result.exitCode !== 0 ? { isError: true } : {})
        }
      }

      if (action === 'import_list') {
        const result = await runCommand({
          binaryPath: discovery.binaryPath,
          args: [...serverArgs, 'import', 'list'],
          timeoutMs: UTILITY_TIMEOUT_MS,
          signal: context.abortSignal
        })
        return {
          output: {
            action: 'import_list',
            binaryPath: discovery.binaryPath,
            exitCode: result.exitCode,
            stdout: result.stdout,
            ...(result.stderr.trim() ? { stderr: result.stderr } : {}),
            truncated: result.truncated,
            durationMs: result.durationMs
          },
          ...(result.exitCode !== 0 ? { isError: true } : {})
        }
      }

      if (action === 'upgrade') {
        if (args.confirm_upgrade !== true) {
          return {
            output: {
              action: 'upgrade',
              code: 'upgrade_confirmation_required',
              error: 'Upgrading ego lite requires explicit user approval first. Ask the user, then retry with confirm_upgrade=true.'
            },
            isError: true
          }
        }
        const result = await runCommand({
          binaryPath: discovery.binaryPath,
          args: [...serverArgs, 'upgrade'],
          timeoutMs: UPGRADE_TIMEOUT_MS,
          signal: context.abortSignal
        })
        return {
          output: {
            action: 'upgrade',
            binaryPath: discovery.binaryPath,
            exitCode: result.exitCode,
            stdout: result.stdout,
            ...(result.stderr.trim() ? { stderr: result.stderr } : {}),
            truncated: result.truncated,
            durationMs: result.durationMs,
            ...(result.timedOut ? { timedOut: true } : {})
          },
          ...(result.exitCode !== 0 || result.timedOut ? { isError: true } : {})
        }
      }

      const script = typeof args.script === 'string' ? args.script : ''
      if (!script.trim()) {
        return {
          output: {
            action: 'run',
            error: 'script is required when action="run".'
          },
          isError: true
        }
      }
      const timeoutMs = clampTimeout(args.timeout_ms, DEFAULT_RUN_TIMEOUT_MS)
      const result = await runCommand({
        binaryPath: discovery.binaryPath,
        args: [...serverArgs, 'nodejs'],
        stdin: script,
        timeoutMs,
        signal: context.abortSignal
      })
      const failed = result.timedOut === true || result.exitCode !== 0
      return {
        output: {
          action: 'run',
          binaryPath: discovery.binaryPath,
          ...(rawServerName ? { serverName: rawServerName } : {}),
          exitCode: result.exitCode,
          stdout: result.stdout,
          ...(result.stderr.trim() ? { stderr: result.stderr } : {}),
          truncated: result.truncated,
          durationMs: result.durationMs,
          ...(result.timedOut ? { timedOut: true, error: `ego-browser script timed out after ${timeoutMs}ms` } : {})
        },
        ...(failed ? { isError: true } : {})
      }
    })
  })
}

export function buildEgoBrowserToolProviders(
  options: EgoBrowserToolProviderOptions = {}
): CapabilityToolProvider[] {
  return [{
    id: 'ego-browser',
    kind: 'built-in',
    enabled: true,
    available: true,
    effects: {
      network: true,
      externalWrite: true,
      processExecution: true,
      guiAutomation: true
    },
    tools: [createEgoBrowserTool(options)]
  }]
}
