import type { DelegatedTerminalPresentation } from '../../contracts/delegated-tool-presentation.js'
/**
 * Agent → client method host. Registers the fs/*,
 * terminal/*, and session/request_permission handlers on a connection's
 * JSON-RPC peer. Every handler resolves its session through
 * `contextFor(sessionId)` — a context the runtime registers while a turn is
 * live — and unknown/finished sessions get a JSON-RPC error rather than a
 * guessed owner.
 */
import type { TurnItem } from '../../contracts/items.js'
import { bindTurnMutationContext } from '../../manager/turn-mutation-context.js'
import {
  makeToolCallItem,
  makeToolResultItem
} from '../../domain/item.js'
import type { AcpConnection } from './acp-connection.js'
import type { AcpDebugLog } from './acp-jsonrpc.js'
import { readIfExists, readTextFile, resolveInside, writeTextFile } from './acp-fs.js'
import {
  ACP_CLIENT_METHODS,
  ACP_RPC_ERROR,
  AcpError,
  AcpCreateElicitationParamsSchema,
  AcpReadTextFileParamsSchema,
  AcpRequestPermissionParamsSchema,
  AcpTerminalCreateParamsSchema,
  AcpTerminalIdParamsSchema,
  AcpWriteTextFileParamsSchema,
  parseAcpParams,
  type CreateElicitationResponse
} from './acp-schema.js'
import type { AcpElicitFn } from './acp-elicitation.js'
import {
  AcpApprovalMemo,
  AcpPendingPermissions,
  acpCommandMemoKey,
  acpEnvDigest,
  acpPermissionTargets,
  approvalRequestFromAcp,
  findDisallowedAcpTerminalEnvName,
  pickPermissionOutcome,
  acpDecision,
  type AcpApproveFn
} from './acp-permission.js'
import {
  AcpTerminalRegistry,
  type AcpTerminalSpawn,
  type AcpTerminalStop
} from './acp-terminal-registry.js'

/**
 * Per-turn mediation surface the runtime registers for a live ACP session.
 * Roots are physical (realpath'd): readRoots = workspace + additional
 * workspaces + mounted read-only roots; writeRoots = the task workspace.
 */
export type AcpClientContext = {
  sessionId: string
  threadId: string
  turnId: string
  /** Lexical workspace path for approval envelopes. */
  workspace: string
  readRoots: readonly string[]
  writeRoots: readonly string[]
  /** The turn's approval pipeline (policy → reviewer → user gate). */
  approve: AcpApproveFn
  /** Ensures the turn's workspace checkpoint before mutations. */
  ensureCheckpoint?: () => Promise<void>
  /** Records an item (the Changes-panel file_change pair) on the timeline. */
  onReadFile?: (path: string, content: string) => void
  onTerminalUpdate?: (snapshot: DelegatedTerminalPresentation) => void
  recordChange?: (item: TurnItem) => void | Promise<void>
  /** Scoped env for agent terminals — the same stripped env the agent got. */
  terminalEnv?: NodeJS.ProcessEnv
  /**
   * Form elicitation handler: user_input gate on interactive turns,
   * ask_manager on worker turns; absent when the turn disables user input.
   */
  elicit?: AcpElicitFn
  signal?: AbortSignal
  nextId?: (prefix: string) => string
}

export type AcpClientHostDeps = {
  debug?: AcpDebugLog
  /** Test hooks: replace the owned-process spawn/stop for terminals. */
  spawnTerminal?: AcpTerminalSpawn
  stopTerminal?: AcpTerminalStop
}

// The same ACP session ID may exist in several processes (even two
// generations of one pool entry). Never fall back to a session-only lookup.
const connectionHosts = new WeakMap<AcpConnection, AcpConnectionHost>()

export class AcpClientHost {
  constructor(private readonly deps: AcpClientHostDeps = {}) {}

  attach(conn: AcpConnection): void {
    if (connectionHosts.has(conn)) return
    connectionHosts.set(conn, new AcpConnectionHost(conn, this.deps))
  }

  forConnection(conn: AcpConnection): AcpConnectionHost {
    const host = connectionHosts.get(conn)
    if (!host) throw new AcpError('harness_protocol_error', 'ACP client handlers not attached')
    return host
  }

  registerContext(ctx: AcpClientContext, conn: AcpConnection): void {
    this.forConnection(conn).registerContext(ctx)
  }
}

/** Approvals, memoized decisions, terminal IDs and roots share the RPC peer's lifetime. */
class AcpConnectionHost {
  private readonly contexts = new Map<string, AcpClientContext>()
  private readonly memo = new AcpApprovalMemo()
  private readonly pending = new AcpPendingPermissions()
  readonly terminals: AcpTerminalRegistry
  private counter = 0

  constructor(conn: AcpConnection, deps: AcpClientHostDeps) {
    this.terminals = new AcpTerminalRegistry({
      spawn: deps.spawnTerminal,
      stop: deps.stopTerminal
    })
    const rpc = conn.rpc
    rpc.onRequest(ACP_CLIENT_METHODS.fsReadTextFile, (params) =>
      this.handleReadFile(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.fsWriteTextFile, (params) =>
      this.handleWriteFile(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.requestPermission, (params) =>
      this.handleRequestPermission(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.terminalCreate, (params) =>
      this.handleTerminalCreate(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.terminalOutput, (params) =>
      this.handleTerminalOutput(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.terminalWaitForExit, (params) =>
      this.handleTerminalWait(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.terminalKill, (params) =>
      this.handleTerminalKill(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.terminalRelease, (params) =>
      this.handleTerminalRelease(params)
    )
    rpc.onRequest(ACP_CLIENT_METHODS.elicitationCreate, (params) =>
      this.handleElicitation(params)
    )
  }

  registerContext(ctx: AcpClientContext): void {
    if (this.contexts.has(ctx.sessionId)) {
      throw new AcpError('harness_protocol_error', 'ACP session already has a live owner')
    }
    this.contexts.set(ctx.sessionId, { ...ctx,
      approve: bindTurnMutationContext(ctx.approve),
      ...(ctx.ensureCheckpoint ? { ensureCheckpoint: bindTurnMutationContext(ctx.ensureCheckpoint) } : {}),
      ...(ctx.onReadFile ? { onReadFile: bindTurnMutationContext(ctx.onReadFile) } : {}),
      ...(ctx.onTerminalUpdate ? { onTerminalUpdate: bindTurnMutationContext(ctx.onTerminalUpdate) } : {}),
      ...(ctx.recordChange ? { recordChange: bindTurnMutationContext(ctx.recordChange) } : {}),
      ...(ctx.elicit ? { elicit: bindTurnMutationContext(ctx.elicit) } : {}) })
  }

  unregisterContext(sessionId: string): void {
    this.contexts.delete(sessionId)
    this.pending.cancelAll(sessionId)
  }

  /** Turn finished or cancelled: reclaim terminals and forget memo state. */
  async turnEnded(turnId: string): Promise<void> {
    await this.terminals.releaseForTurn(turnId)
    this.memo.clear(turnId)
  }

  /** Before session/cancel: every pending permission answers 'cancelled'. */
  cancelPendingPermissions(sessionId: string): void {
    this.pending.cancelAll(sessionId)
  }

  /** Session torn down while permissions/terminals may still be open. */
  async sessionEnded(sessionId: string): Promise<void> {
    this.unregisterContext(sessionId)
    await this.terminals.releaseForSession(sessionId)
  }

  private contextFor(sessionId: string): AcpClientContext {
    const ctx = this.contexts.get(sessionId)
    if (!ctx) {
      throw new AcpError(
        'policy_denied',
        'session has no live turn context',
        { rpcCode: ACP_RPC_ERROR.sessionUnavailable }
      )
    }
    return ctx
  }

  // ---- fs -----------------------------------------------------------------

  private async handleReadFile(params: unknown): Promise<{ content: string }> {
    const parsed = parseAcpParams(AcpReadTextFileParamsSchema, params, ACP_CLIENT_METHODS.fsReadTextFile)
    const ctx = this.contextFor(parsed.sessionId)
    const abs = await resolveInside(ctx.readRoots, parsed.path)
    const result = await readTextFile(abs, { line: parsed.line, limit: parsed.limit })
    ctx.onReadFile?.(abs, result.content)
    return result
  }

  private async handleWriteFile(params: unknown): Promise<Record<string, never>> {
    const parsed = parseAcpParams(AcpWriteTextFileParamsSchema, params, ACP_CLIENT_METHODS.fsWriteTextFile)
    const ctx = this.contextFor(parsed.sessionId)
    const abs = await resolveInside(ctx.writeRoots, parsed.path)
    if (!this.memo.consume(ctx.turnId, 'file_write', abs)) {
      const approval = approvalRequestFromAcp(
        {
          params: {
            sessionId: parsed.sessionId,
            toolCall: {
              toolCallId: `acp_fs_${++this.counter}`,
              kind: 'edit',
              title: `Write ${parsed.path.slice(0, 256)}`,
              locations: [{ path: abs }],
              rawInput: { path: abs }
            },
            options: []
          },
          threadId: ctx.threadId,
          turnId: ctx.turnId,
          workspace: ctx.workspace,
          approvalId: ctx.nextId?.('appr') ?? `appr_acp_${++this.counter}`
        },
        'acp:fs.write'
      )
      const decision = await ctx.approve(approval)
      if (acpDecision(decision) !== 'allow') {
        throw new AcpError('policy_denied', 'write rejected by Kun policy', {
          rpcCode: ACP_RPC_ERROR.policyDenied
        })
      }
    }
    await ctx.ensureCheckpoint?.()
    const before = await readIfExists(abs)
    await writeTextFile(abs, parsed.content)
    if (ctx.recordChange) {
      const callId = `acp_fs_write_${++this.counter}`
      const toolName = 'acp:fs.write'
      await ctx.recordChange(makeToolCallItem({
        id: ctx.nextId?.('item_acp_call') ?? `item_acp_call_${this.counter}`,
        turnId: ctx.turnId,
        threadId: ctx.threadId,
        callId,
        toolName,
        toolKind: 'file_change',
        arguments: { path: abs },
        status: 'completed'
      }))
      const diffBytes = Buffer.byteLength(abs, 'utf8') +
        (before ? Buffer.byteLength(before, 'utf8') : 0) +
        Buffer.byteLength(parsed.content, 'utf8')
      const output = diffBytes <= 256 * 1024
        ? { diffs: [{ path: abs, oldText: before, newText: parsed.content }] }
        : { path: abs, _truncated: true, bytes: diffBytes }
      await ctx.recordChange(makeToolResultItem({
        id: ctx.nextId?.('item_acp_result') ?? `item_acp_result_${this.counter}`,
        turnId: ctx.turnId,
        threadId: ctx.threadId,
        callId,
        toolName,
        toolKind: 'file_change',
        output,
        status: 'completed'
      }))
    }
    return {}
  }

  // ---- permission -----------------------------------------------------------

  private async handleRequestPermission(params: unknown): Promise<{
    outcome:
      | { outcome: 'selected'; optionId: string }
      | { outcome: 'cancelled' }
  }> {
    const parsed = parseAcpParams(AcpRequestPermissionParamsSchema, params, ACP_CLIENT_METHODS.requestPermission)
    const ctx = this.contextFor(parsed.sessionId)
    const slot = this.pending.track(parsed.sessionId)
    try {
      const approval = approvalRequestFromAcp(
        {
          params: parsed,
          threadId: ctx.threadId,
          turnId: ctx.turnId,
          workspace: ctx.workspace,
          approvalId: ctx.nextId?.('appr') ?? `appr_acp_${++this.counter}`
        }
      )
      const resolveTargets = () => acpPermissionTargets(
        parsed,
        (path) => resolveInside(ctx.writeRoots, path),
        { defaultCwd: ctx.writeRoots[0] }
      )
      // Pin a command's physical cwd before prompting. A symlink can be
      // retargeted while the reviewer is deciding.
      const cancelled = slot.cancelled.then(() => 'cancelled' as const)
      const commandTargets = parsed.toolCall.kind === 'execute'
        ? await Promise.race([resolveTargets(), cancelled])
        : undefined
      if (commandTargets === 'cancelled' || slot.isCancelled()) {
        return { outcome: { outcome: 'cancelled' } }
      }
      const decision = await Promise.race([ctx.approve(approval), cancelled])
      if (slot.isCancelled()) return { outcome: { outcome: 'cancelled' } }
      const outcome = pickPermissionOutcome(parsed.options, decision)
      if (decision !== 'cancelled' && acpDecision(decision) === 'allow' && outcome.outcome.outcome === 'selected') {
        const selectedOptionId = outcome.outcome.optionId
        const selectedOption = parsed.options.find(
          (option) => option.optionId === selectedOptionId
        )
        if (selectedOption?.kind === 'allow_once' || selectedOption?.kind === 'allow_always') {
          const scope = selectedOption.kind === 'allow_always' ? 'always' : 'once'
          // Later mediated calls against these exact targets skip a second prompt.
          const targets = commandTargets ?? await resolveTargets()
          for (const target of targets) {
            this.memo.mark(ctx.turnId, target.kind, target.target, scope)
          }
        }
      }
      return outcome
    } finally {
      slot.done()
    }
  }

  // ---- terminal ---------------------------------------------------------------

  private async handleTerminalCreate(params: unknown): Promise<{ terminalId: string }> {
    const parsed = parseAcpParams(AcpTerminalCreateParamsSchema, params, ACP_CLIENT_METHODS.terminalCreate)
    const ctx = this.contextFor(parsed.sessionId)
    const cwd = parsed.cwd
      ? await resolveInside(ctx.writeRoots, parsed.cwd)
      : ctx.writeRoots[0]
    if (!cwd) {
      throw new AcpError('policy_denied', 'no writable workspace for terminals', {
        rpcCode: ACP_RPC_ERROR.policyDenied
      })
    }
    const envEntries = parsed.env ?? []
    const disallowedEnv = findDisallowedAcpTerminalEnvName(envEntries)
    if (disallowedEnv !== undefined) {
      throw new AcpError(
        'policy_denied',
        `terminal environment variable is not allowed: ${disallowedEnv}`,
        { rpcCode: ACP_RPC_ERROR.policyDenied }
      )
    }
    const nulValueEntry = envEntries.find((entry) => entry.value.includes('\0'))
    if (nulValueEntry) {
      throw new AcpError(
        'policy_denied',
        `terminal environment variable contains NUL byte: ${nulValueEntry.name}`,
        { rpcCode: ACP_RPC_ERROR.policyDenied }
      )
    }
    const args = parsed.args ?? []
    const argv = [parsed.command, ...args]
    const commandLine = argv.join(' ')
    const envNames = [...new Set(envEntries.map((entry) => entry.name))].sort()
    const envDigest = acpEnvDigest(envEntries)
    const commandMemoKey = acpCommandMemoKey({ argv, cwd, env: envEntries })
    if (!this.memo.consume(ctx.turnId, 'command', commandMemoKey)) {
      const approval = approvalRequestFromAcp(
        {
          params: {
            sessionId: parsed.sessionId,
            toolCall: {
              toolCallId: `acp_term_${++this.counter}`,
              kind: 'execute',
              title: commandLine.slice(0, 256),
              rawInput: {
                command: parsed.command,
                args,
                cwd,
                ...(envNames.length > 0 ? { envNames, envDigest } : {})
              }
            },
            options: []
          },
          threadId: ctx.threadId,
          turnId: ctx.turnId,
          workspace: ctx.workspace,
          approvalId: ctx.nextId?.('appr') ?? `appr_acp_${++this.counter}`
        }
      )
      const decision = await ctx.approve(approval)
      if (acpDecision(decision) !== 'allow') {
        throw new AcpError('policy_denied', 'command rejected by Kun policy', {
          rpcCode: ACP_RPC_ERROR.policyDenied
        })
      }
    }
    await ctx.ensureCheckpoint?.()
    const env = { ...ctx.terminalEnv } as NodeJS.ProcessEnv
    for (const entry of envEntries) {
      env[entry.name] = entry.value
    }
    return this.terminals.create({
      sessionId: parsed.sessionId,
      turnId: ctx.turnId,
      signal: ctx.signal,
      command: parsed.command,
      args,
      env,
      cwd,
      outputByteLimit: parsed.outputByteLimit,
      onUpdate: ctx.onTerminalUpdate
    })
  }

  private handleTerminalOutput(params: unknown): {
    output: string
    truncated: boolean
    exitStatus?: { exitCode: number | null; signal: string | null }
  } {
    const parsed = parseAcpParams(AcpTerminalIdParamsSchema, params, ACP_CLIENT_METHODS.terminalOutput)
    this.contextFor(parsed.sessionId)
    return this.terminals.output(parsed.terminalId, parsed.sessionId)
  }

  private async handleTerminalWait(params: unknown): Promise<{
    exitCode: number | null
    signal: string | null
  }> {
    const parsed = parseAcpParams(AcpTerminalIdParamsSchema, params, ACP_CLIENT_METHODS.terminalWaitForExit)
    const ctx = this.contextFor(parsed.sessionId)
    return this.terminals.waitForExit(parsed.terminalId, parsed.sessionId, ctx.signal)
  }

  private async handleTerminalKill(params: unknown): Promise<Record<string, never>> {
    const parsed = parseAcpParams(AcpTerminalIdParamsSchema, params, ACP_CLIENT_METHODS.terminalKill)
    this.contextFor(parsed.sessionId)
    return this.terminals.kill(parsed.terminalId, parsed.sessionId)
  }

  private async handleTerminalRelease(params: unknown): Promise<Record<string, never>> {
    const parsed = parseAcpParams(AcpTerminalIdParamsSchema, params, ACP_CLIENT_METHODS.terminalRelease)
    this.contextFor(parsed.sessionId)
    return this.terminals.release(parsed.terminalId, parsed.sessionId)
  }

  // ---- elicitation -----------------------------------------------------------

  /**
   * `elicitation/create`: only the form mode is advertised, so url
   * and custom modes decline politely; request-scoped elicitations carry no
   * sessionId and cancel since no turn context can own them.
   */
  private async handleElicitation(
    params: unknown
  ): Promise<CreateElicitationResponse> {
    const parsed = parseAcpParams(AcpCreateElicitationParamsSchema, params, ACP_CLIENT_METHODS.elicitationCreate)
    if (parsed.mode !== 'form' || parsed.requestedSchema === undefined) {
      return { action: 'decline' }
    }
    if (!parsed.sessionId) return { action: 'cancel' }
    const ctx = this.contextFor(parsed.sessionId)
    if (!ctx.elicit) return { action: 'decline' }
    return ctx.elicit({
      message: parsed.message,
      requestedSchema: parsed.requestedSchema
    })
  }
}
