/**
 * ACP `session/request_permission` handling.
 * The agent's tool call is translated into a Kun approval envelope and put
 * through the normal approval pipeline (policy → agent reviewer → user
 * gate). Unqualified approval authorizes one call only. Standing permission
 * options require the human to choose that exact option explicitly.
 */
import { createHash } from 'node:crypto'
import {
  createApprovalActionEnvelope,
  createApprovalRequest,
  safeApprovalActionSummary,
  type ApprovalRequest,
  type ApprovalResolution
} from '../../domain/approval.js'
import { approvalChoiceIsValid } from '../../contracts/approval-choice.js'
import { validAcpPermissionMenu } from './acp-permission-options.js'
import type { ApprovalActionEnvelope } from '../../contracts/approvals.js'
import { ACP_RPC_ERROR, AcpError, type AcpRequestPermissionParams } from './acp-schema.js'

export type AcpPermissionOption = {
  optionId: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
  name?: string | null
}

/** What the runtime injects: build + gate + decide, same as tool calls. */
export type AcpApproveFn = (
  approval: ApprovalRequest
) => Promise<'allow' | 'deny' | ApprovalResolution>

export function acpDecision(resolution: 'allow' | 'deny' | ApprovalResolution): 'allow' | 'deny' {
  return typeof resolution === 'string' ? resolution : resolution.decision
}

export type AcpMemoKind = 'file_write' | 'command'
export type AcpMemoScope = 'once' | 'always'
export type AcpEnvEntry = { name: string; value: string }

const ACP_FILE_WRITE_KINDS = new Set(['edit', 'delete', 'move'])

const DISALLOWED_TERMINAL_ENV_EXACT = new Set([
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'IFS',
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'NODE_PATH',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'SHELLOPTS',
  'BASHOPTS',
  'PS4',
  'ZDOTDIR',
  'FPATH',
  'CDPATH',
  'GLOBIGNORE',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PYTHONHOME',
  'PYTHONUSERBASE',
  'RUBYOPT',
  'RUBYLIB',
  'PERL5OPT',
  'PERL5LIB',
  'PERLLIB',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'JDK_JAVA_OPTIONS',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
  'GIT_TEMPLATE_DIR',
  'GIT_EXTERNAL_DIFF',
  'GIT_CONFIG',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_PROXY_COMMAND',
  'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR',
  'GIT_DIR',
  'GIT_PAGER',
  'PAGER',
  'EDITOR',
  'VISUAL',
  'HOME',
  'SHELL',
  'GCONV_PATH',
  'PYTHONBREAKPOINT',
  'DOTNET_STARTUP_HOOKS',
  'CORECLR_PROFILER',
  'RUSTC_WRAPPER',
  'ELECTRON_RUN_AS_NODE',
  'OPENSSL_CONF',
  'OPENSSL_ENGINES',
  'OPENSSL_MODULES',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'GLIBC_TUNABLES',
  '__PROTO__',
  'CONSTRUCTOR',
  'PROTOTYPE'
])

const DISALLOWED_TERMINAL_ENV_PREFIXES = ['LD_', 'DYLD_', 'BASH_FUNC_'] as const

/** Returns true for env names that can hijack loader, interpreter, shell, git, TLS, or proxy behavior. */
export function isDisallowedAcpTerminalEnvName(name: string): boolean {
  if (!name || name.trim() !== name || name.includes('=') || name.includes('\0')) {
    return true
  }
  const upper = name.toUpperCase()
  if (DISALLOWED_TERMINAL_ENV_EXACT.has(upper)) return true
  return DISALLOWED_TERMINAL_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
}

export function findDisallowedAcpTerminalEnvName(
  env: readonly AcpEnvEntry[]
): string | undefined {
  return env.find((entry) => isDisallowedAcpTerminalEnvName(entry.name))?.name
}

/** Deterministic SHA-256 digest over last-write-wins sorted env overrides (never stores raw values). */
export function acpEnvDigest(env: readonly AcpEnvEntry[]): string {
  if (env.length === 0) return 'none'
  const normalized = new Map<string, string>()
  for (const entry of env) {
    normalized.set(entry.name, entry.value)
  }
  const pairs = [...normalized.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex')
}

/** Canonical memo key binding exact argv, resolved cwd, and env override digest. */
export function acpCommandMemoKey(input: {
  argv: readonly string[]
  cwd?: string
  env?: readonly AcpEnvEntry[]
}): string {
  return JSON.stringify({
    argv: [...input.argv],
    cwd: input.cwd ?? '',
    env: acpEnvDigest(input.env ?? [])
  })
}

/**
 * Approved (kind, target) pairs for the current turn. When an agent gets
 * `request_permission` allowed and then issues the mediated write/exec call,
 * the file/terminal handler skips a second prompt for the exact same target.
 * `once` entries are consumed upon first use; `always` entries last the turn.
 */
export class AcpApprovalMemo {
  private readonly allowed = new Map<string, Map<string, 'always' | number>>()

  private bucket(turnId: string): Map<string, 'always' | number> {
    let map = this.allowed.get(turnId)
    if (!map) {
      map = new Map()
      this.allowed.set(turnId, map)
    }
    return map
  }

  mark(turnId: string, kind: AcpMemoKind, target: string, scope: AcpMemoScope = 'once'): void {
    const map = this.bucket(turnId)
    const entryKey = `${kind}:${target}`
    if (scope === 'always') {
      map.set(entryKey, 'always')
      return
    }
    const current = map.get(entryKey)
    if (current === 'always') return
    map.set(entryKey, (current ?? 0) + 1)
  }

  has(turnId: string, kind: AcpMemoKind, target: string): boolean {
    const current = this.allowed.get(turnId)?.get(`${kind}:${target}`)
    return current === 'always' || (typeof current === 'number' && current > 0)
  }

  consume(turnId: string, kind: AcpMemoKind, target: string): boolean {
    const map = this.allowed.get(turnId)
    if (!map) return false
    const entryKey = `${kind}:${target}`
    const current = map.get(entryKey)
    if (current === 'always') return true
    if (typeof current !== 'number' || current <= 0) return false
    if (current === 1) {
      map.delete(entryKey)
      if (map.size === 0) this.allowed.delete(turnId)
    } else {
      map.set(entryKey, current - 1)
    }
    return true
  }

  clear(turnId: string): void {
    this.allowed.delete(turnId)
  }
}

export type AcpPendingSlot = {
  /** Resolves when `cancelAll` fires — race this against the approval. */
  cancelled: Promise<void>
  /** Check again after awaits in case cancellation raced a resolved promise. */
  isCancelled: () => boolean
  /** Resolves the cancelled promise (used by cancelAll). */
  cancel: () => void
  /** Detach the slot once the handler answered — idempotent. */
  done: () => void
}

/**
 * In-flight `request_permission` calls keyed by sessionId. `cancelAll`
 * resolves every waiter so the handler can answer `outcome: 'cancelled'`
 * before the agent's `session/cancel` unwinds the turn.
 */
export class AcpPendingPermissions {
  private readonly slots = new Map<string, Set<AcpPendingSlot>>()

  track(sessionId: string): AcpPendingSlot {
    let cancel!: () => void
    let wasCancelled = false
    const cancelled = new Promise<void>((resolve) => {
      cancel = resolve
    })
    let set = this.slots.get(sessionId)
    if (!set) {
      set = new Set()
      this.slots.set(sessionId, set)
    }
    const slot: AcpPendingSlot = {
      cancelled,
      isCancelled: () => wasCancelled,
      cancel: () => {
        wasCancelled = true
        cancel()
      },
      done: () => {
        set.delete(slot)
        if (set.size === 0 && this.slots.get(sessionId) === set) {
          this.slots.delete(sessionId)
        }
      }
    }
    set.add(slot)
    return slot
  }

  /** Resolve every pending permission for the session as cancelled. */
  cancelAll(sessionId: string): void {
    const set = this.slots.get(sessionId)
    if (!set) return
    this.slots.delete(sessionId)
    for (const slot of set) slot.cancel()
  }
}

/** kind mapping for the approval envelope. */
export function acpPermissionActionKind(
  kind: string | null | undefined
): { actionKind: 'command' | 'file' | 'network' | 'external-effect' | 'unknown'
    toolKind: 'command_execution' | 'file_change' | 'tool_call' } {
  switch (kind) {
    case 'execute':
      return { actionKind: 'command', toolKind: 'command_execution' }
    case 'edit':
    case 'delete':
    case 'move':
    case 'read':
      return { actionKind: 'file', toolKind: 'file_change' }
    case 'fetch':
      return { actionKind: 'network', toolKind: 'tool_call' }
    default:
      return { actionKind: 'unknown', toolKind: 'tool_call' }
  }
}

/**
 * Execution detail the ACP agent actually declared for a tool call. The title
 * is presentation text and must never be treated as the authorized command.
 */
export function acpExecutionDetail(toolCall: {
  kind?: string | null
  rawInput?: unknown
}): { command?: string; cwd?: string } {
  const raw = toolCall.rawInput
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as { command?: unknown; args?: unknown; cwd?: unknown }
  const argv = typeof record.command === 'string'
    ? (record.command.length > 0 ? [record.command] : [])
    : Array.isArray(record.command)
      ? record.command.filter((part): part is string => typeof part === 'string')
      : []
  const args = Array.isArray(record.args)
    ? record.args.filter((part): part is string => typeof part === 'string')
    : []
  const command = argv.length ? [...argv, ...args].join(' ') : ''
  const cwd = typeof record.cwd === 'string' && record.cwd.trim() ? record.cwd.trim() : undefined
  return {
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {})
  }
}

/** Build the approval request (envelope + request shell) for a tool call. */
export function approvalRequestFromAcp(input: {
  params: AcpRequestPermissionParams
  threadId: string
  turnId: string
  workspace: string
  approvalId: string
}, toolNameOverride?: string): ApprovalRequest {
  const toolCall = input.params.toolCall
  const kind = toolCall.kind ?? 'other'
  const { actionKind, toolKind } = acpPermissionActionKind(kind)
  const toolName = toolNameOverride ?? `acp:${kind}`
  const locations = (toolCall.locations ?? []).filter(
    (location): location is { path: string; line?: number | null } =>
      typeof location?.path === 'string' && location.path.length > 0
  )
  const execution = acpExecutionDetail(toolCall)
  const envSummary = extractAcpEnvSummary(toolCall.rawInput)
  let action: ApprovalActionEnvelope
  try {
    action = createApprovalActionEnvelope({
      toolName,
      providerKind: 'delegation',
      toolKind,
      effects: {
        network: actionKind === 'network',
        externalWrite: actionKind === 'file' && kind !== 'read',
        processExecution: actionKind === 'command',
        guiAutomation: false
      },
      arguments: {
        ...(toolCall.title ? { title: toolCall.title } : {}),
        kind,
        ...(execution.command ? { command: execution.command } : {}),
        ...(execution.cwd ? { cwd: execution.cwd } : {}),
        ...(envSummary ? { envNames: envSummary.envNames, envDigest: envSummary.envDigest } : {}),
        ...(locations.length
          ? { locations: locations.map((l) => ({ path: l.path, ...(l.line ? { line: l.line } : {}) })) }
          : {}),
        ...(toolCall.rawInput !== undefined
          ? { rawInput: truncateForApproval(toolCall.rawInput, envSummary) }
          : {}),
        ...(toolCall.content?.some((item) => item.type === 'diff') ? {
          changes: toolCall.content.filter((item) => item.type === 'diff')
        } : {})
      },
      workspace: input.workspace,
      reason: toolCall.title ?? `ACP agent requested permission for ${toolName}`
    })
  } catch (error) {
    throw new AcpError(
      'policy_denied',
      error instanceof Error ? error.message : String(error),
      { rpcCode: ACP_RPC_ERROR.policyDenied, cause: error }
    )
  }
  if (input.params.options.length) {
    action = Object.freeze({ ...action, permissionOptions: input.params.options.map(({ optionId, kind, name }) => ({ optionId, kind, name })) })
  }
  return createApprovalRequest({
    id: input.approvalId,
    threadId: input.threadId,
    turnId: input.turnId,
    toolName,
    summary: safeApprovalActionSummary(action),
    action
  })
}

/**
 * Preserve an explicit human choice. Unqualified decisions never grant a
 * standing permission, even when the agent offers no once-only alternative.
 */
export function pickPermissionOutcome(
  options: readonly AcpPermissionOption[],
  resolution: 'allow' | 'deny' | 'cancelled' | ApprovalResolution
): { outcome: { outcome: 'selected'; optionId: string } } | { outcome: { outcome: 'cancelled' } } {
  // Validate the entire menu before every selection path, including automatic
  // once-only approval. An ID shared with an always/deny option is ambiguous.
  if (!validAcpPermissionMenu(options)) {
    return { outcome: { outcome: 'cancelled' } }
  }
  if (resolution === 'cancelled') return { outcome: { outcome: 'cancelled' } }
  const decision = acpDecision(resolution)
  const choice = typeof resolution === 'object' ? resolution.choice : undefined
  if (choice) {
    const valid = approvalChoiceIsValid(options.map((option) => ({ ...option, name: option.name ?? '' })), decision, choice)
    if (!valid || 'cancelled' in choice || typeof resolution !== 'object' || resolution.reviewer !== 'user') return { outcome: { outcome: 'cancelled' } }
    return { outcome: { outcome: 'selected', optionId: choice.optionId } }
  }
  const wanted =
    decision === 'allow'
      ? options.find((o) => o.kind === 'allow_once')
      : options.find((o) => o.kind === 'reject_once')
  return wanted
    ? { outcome: { outcome: 'selected', optionId: wanted.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

/**
 * Paths/commands the agent may reuse after an allow — memo keys for dedup.
 * File-write targets are recorded only for mutating file tool kinds (`edit`,
 * `delete`, `move`) and resolved through `resolvePath` (physical, inside the
 * write roots); non-write display `locations` are never promoted into write
 * approval. Command targets bind exact argv, resolved cwd, and env digest.
 */
export async function acpPermissionTargets(
  params: AcpRequestPermissionParams,
  resolvePath: (path: string) => Promise<string>,
  options: { defaultCwd?: string } = {}
): Promise<Array<{ kind: AcpMemoKind; target: string }>> {
  const toolCall = params.toolCall
  const kind = toolCall.kind ?? 'other'
  const targets: Array<{ kind: AcpMemoKind; target: string }> = []
  if (kind === 'execute') {
    const parsed = parseAcpExecutionInput(toolCall.rawInput)
    if (
      parsed.argv.length > 0
      && parsed.env !== null
      && !(parsed.env.length > 0 && isRawInputTruncated(toolCall.rawInput))
      && !findDisallowedAcpTerminalEnvName(parsed.env)
      && !parsed.env.some((entry) => entry.value.includes('\0'))
    ) {
      let resolvedCwd: string | undefined = options.defaultCwd
      let cwdOk = true
      if (parsed.cwd !== undefined) {
        try {
          resolvedCwd = await resolvePath(parsed.cwd)
        } catch {
          cwdOk = false
        }
      }
      if (cwdOk) {
        targets.push({
          kind: 'command',
          target: acpCommandMemoKey({
            argv: parsed.argv,
            cwd: resolvedCwd,
            env: parsed.env
          })
        })
      }
    }
  }
  if (ACP_FILE_WRITE_KINDS.has(kind)) {
    const seenWritePaths = new Set<string>()
    for (const location of toolCall.locations ?? []) {
      if (typeof location?.path === 'string' && location.path) {
        try {
          const resolved = await resolvePath(location.path)
          if (seenWritePaths.has(resolved)) continue
          seenWritePaths.add(resolved)
          targets.push({ kind: 'file_write', target: resolved })
        } catch {
          // unresolvable location — the mediated call will enforce the boundary
        }
      }
    }
  }
  return targets
}

function parseAcpExecutionInput(raw: unknown): {
  argv: string[]
  cwd?: string
  env: AcpEnvEntry[] | null
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { argv: [], env: [] }
  }
  const record = raw as { command?: unknown; args?: unknown; cwd?: unknown; env?: unknown }
  // A malformed cwd or a display-only env summary cannot authorize a
  // terminal with the default cwd and no overrides.
  if (
    (record.cwd != null && (typeof record.cwd !== 'string' || !record.cwd.trim())) ||
    (record.env == null && ('envNames' in raw || 'envDigest' in raw))
  ) {
    return { argv: [], env: [] }
  }
  const commandParts = typeof record.command === 'string'
    ? (record.command.length > 0 ? [record.command] : [])
    : Array.isArray(record.command) && record.command.every((part): part is string => typeof part === 'string')
      ? (record.command.length > 0 && record.command[0]!.length > 0 ? record.command : [])
      : []
  const argsValid = record.args == null
    || (Array.isArray(record.args) && record.args.every((part): part is string => typeof part === 'string'))
  const args = argsValid && Array.isArray(record.args) ? record.args : []
  const argv = commandParts.length && argsValid ? [...commandParts, ...args] : []
  const cwd = typeof record.cwd === 'string' && record.cwd.trim() ? record.cwd.trim() : undefined
  const env = parseAcpRawEnv(record.env)
  return { argv, ...(cwd ? { cwd } : {}), env }
}

function parseAcpRawEnv(rawEnv: unknown): AcpEnvEntry[] | null {
  if (rawEnv == null) return []
  if (Array.isArray(rawEnv)) {
    const entries: AcpEnvEntry[] = []
    for (const item of rawEnv) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const candidate = item as { name?: unknown; value?: unknown }
      if (typeof candidate.name !== 'string' || typeof candidate.value !== 'string') return null
      entries.push({ name: candidate.name, value: candidate.value })
    }
    return entries
  }
  if (typeof rawEnv === 'object') {
    const entries: AcpEnvEntry[] = []
    for (const [name, value] of Object.entries(rawEnv as Record<string, unknown>)) {
      if (typeof value !== 'string') return null
      entries.push({ name, value })
    }
    return entries
  }
  return null
}

const MAX_APPROVAL_RAW_INPUT_CHARS = 16 * 1024

function isRawInputTruncated(raw: unknown): boolean {
  if (raw === undefined) return false
  try {
    return JSON.stringify(raw).length > MAX_APPROVAL_RAW_INPUT_CHARS
  } catch {
    return true
  }
}

function extractAcpEnvSummary(raw: unknown): { envNames: string[]; envDigest: string } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as { env?: unknown; envNames?: unknown; envDigest?: unknown }
  if (record.env != null) {
    const parsed = parseAcpRawEnv(record.env)
    if (parsed && parsed.length > 0) {
      return {
        envNames: [...new Set(parsed.map((entry) => entry.name))].sort(),
        envDigest: acpEnvDigest(parsed)
      }
    }
    if (parsed === null) {
      const names = Array.isArray(record.env)
        ? record.env
            .filter((item): item is { name: string } =>
              Boolean(item) && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'
            )
            .map((item) => item.name)
        : typeof record.env === 'object'
          ? Object.keys(record.env as Record<string, unknown>)
          : []
      return {
        envNames: [...new Set(names)].sort(),
        envDigest: 'invalid'
      }
    }
    return undefined
  }
  if (
    Array.isArray(record.envNames) &&
    record.envNames.length > 0 &&
    record.envNames.every((name): name is string => typeof name === 'string') &&
    typeof record.envDigest === 'string' &&
    record.envDigest.length > 0
  ) {
    return {
      envNames: [...new Set(record.envNames)].sort(),
      envDigest: record.envDigest
    }
  }
  return undefined
}

function truncateForApproval(
  raw: unknown,
  envSummary?: { envNames: string[]; envDigest: string }
): unknown {
  try {
    // Strip values before producing either the full display copy or a JSON
    // preview. The original input is still needed for the exact memo key.
    if (raw && typeof raw === 'object' && 'env' in raw) {
      const { env: _env, ...rest } = raw
      raw = { ...rest, ...envSummary }
    }
    const serialized = JSON.stringify(raw)
    if (serialized.length <= MAX_APPROVAL_RAW_INPUT_CHARS) return raw
    return {
      _truncated: true,
      bytes: serialized.length,
      ...(envSummary ? { envNames: envSummary.envNames, envDigest: envSummary.envDigest } : {}),
      preview: serialized.slice(0, MAX_APPROVAL_RAW_INPUT_CHARS)
    }
  } catch {
    return '[unserializable]'
  }
}
