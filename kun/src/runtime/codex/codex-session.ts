/**
 * CodexSession: one Codex app-server thread bound to a Kun turn flow.
 * Owns the per-turn notification subscription, approval/user-input routing
 * through `HarnessTurnSink`, and turn completion via `turn/completed` —
 * worker self-reports never end a turn.
 */
import type {
  HarnessSession,
  HarnessSessionStartInput,
  HarnessTurnImage,
  HarnessTurnInput,
  HarnessTurnResult,
  HarnessTurnSink
} from '../../session/harness-session.js'
import { HarnessTransportError } from '../../session/harness-session.js'
import { isPureCompactSlashCommand } from '../../session/native-slash-command.js'
import type { CodexClient } from './codex-client.js'
import { CodexEventMapper } from './codex-event-mapper.js'
import { isKunToolsElicitation } from './codex-kun-tools.js'
import {
  CODEX_NOTIFICATIONS,
  CODEX_SERVER_REQUESTS,
  CodexCommandExecutionApprovalParamsSchema,
  CodexFileChangeApprovalParamsSchema,
  CodexPermissionsApprovalParamsSchema,
  CodexToolRequestUserInputParamsSchema,
  type CodexSandboxPolicy,
  type CodexToolRequestUserInputResponse,
  type CodexTurn,
  type CodexUserInput
} from './codex-protocol.js'

/** Inbound server request routed by `${codexThreadId}:${codexTurnId}`. */
export type CodexTurnRequestHandler = (
  method: string,
  params: unknown
) => Promise<unknown> | unknown

/** Agent-side request bus shared by all sessions on one process. */
export type CodexRequestRouter = {
  register(key: string, handler: CodexTurnRequestHandler): () => void
}

export class CodexSession implements HarnessSession {
  readonly handlesAbortSignal = true
  readonly providerSessionId: string
  readonly preparation: HarnessSessionStartInput['preparation']
  readonly replayedHistory: boolean

  private readonly client: CodexClient
  private readonly input: HarnessSessionStartInput
  private readonly router: CodexRequestRouter
  private readonly disposers: (() => void)[] = []
  private activeCodexTurnId: string | undefined
  /** Settles when the run in flight has a Codex turn id, or fails to start. */
  private turnStarted: Promise<string> | undefined
  private runs = 0
  private detached = false

  constructor(
    client: CodexClient,
    codexThreadId: string,
    input: HarnessSessionStartInput,
    router: CodexRequestRouter
  ) {
    this.client = client
    this.providerSessionId = codexThreadId
    this.input = input
    this.preparation = input.preparation
    this.replayedHistory = !input.preparation.resumed
    this.router = router
  }

  async runTurn(
    input: HarnessTurnInput,
    sink: HarnessTurnSink,
    signal: AbortSignal
  ): Promise<HarnessTurnResult> {
    if (signal.aborted) return { status: 'cancelled' }
    if (!this.replayedHistory && isPureCompactSlashCommand(input)) {
      return this.runNativeCompact(sink, signal)
    }
    const mapper = new CodexEventMapper({
      threadId: this.input.threadId,
      turnId: this.input.turnId,
      codexThreadId: this.providerSessionId,
      model: input.model
    })

    // A follow-up run inside one Kun turn must not match the previous run's id.
    this.activeCodexTurnId = undefined
    let started!: { resolve(id: string): void; reject(error: unknown): void }
    this.turnStarted = new Promise<string>((resolve, reject) => { started = { resolve, reject } })
    this.turnStarted.catch(() => undefined)
    // Notifications are filtered by codex threadId inside the mapper.
    const unsubscribe = this.subscribeNotifications(mapper, sink)
    const turnDone = this.waitForTurnCompletion(sink, signal)
    this.disposers.push(unsubscribe, turnDone.dispose)

    const wireInput = toCodexUserInput(input)
    let turn: CodexTurn
    const run = ++this.runs
    try {
      turn = await this.client.turnStart({
        threadId: this.providerSessionId,
        input: wireInput,
        ...(input.model ? { model: input.model } : {}),
        ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
        ...(codexEffort(input.reasoningEffort) ? { effort: codexEffort(input.reasoningEffort) } : {}),
        cwd: input.workspacePath,
        approvalPolicy: 'untrusted', // every request reaches Kun's gate
        sandboxPolicy: toCodexSandboxPolicy(
          input.sandboxMode,
          input.workspaceRoots ?? [input.workspacePath]
        ),
        clientUserMessageId: run === 1 ? this.input.turnId : `${this.input.turnId}:${run}`
      })
    } catch (error) {
      this.disposeRun()
      started.reject(error)
      this.turnStarted = undefined
      if (signal.aborted) return { status: 'cancelled' }
      throw error
    }
    this.activeCodexTurnId = turn.id
    started.resolve(turn.id)

    const onAbort = (): void => {
      void this.interrupt().catch((error) =>
        sink.diagnostic(
          `turn/interrupt failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      )
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })

    try {
      if (turn.status !== 'inProgress') return turnStatusToResult(turn)
      return await turnDone.promise
    } finally {
      signal.removeEventListener('abort', onAbort)
      // A guidance sent from here on must fail, not target a finished turn.
      this.activeCodexTurnId = undefined
      this.turnStarted = undefined
      // A follow-up run of this turn must not feed this run's mapper too.
      this.disposeRun()
    }
  }

  /** Run Codex native `thread/compact/start` for a standalone `/compact` turn. */
  private async runNativeCompact(
    sink: HarnessTurnSink,
    signal: AbortSignal
  ): Promise<HarnessTurnResult> {
    if (signal.aborted) return { status: 'cancelled' }
    await sink.emit([{
      kind: 'compaction_started',
      threadId: this.input.threadId,
      turnId: this.input.turnId,
      auto: false,
      summary: 'Compacting Codex context'
    }])
    let settled = false
    let resolveDone!: (result: HarnessTurnResult) => void
    const done = new Promise<HarnessTurnResult>((resolve) => { resolveDone = resolve })
    const unsubs: (() => void)[] = []
    const finish = (result: HarnessTurnResult): void => {
      if (settled) return
      settled = true
      for (const u of unsubs) u()
      resolveDone(result)
    }
    const matchesThread = (params: unknown): boolean => {
      const p = params as { threadId?: unknown } | undefined
      return typeof p?.threadId !== 'string' || p.threadId === this.providerSessionId
    }
    const onAbort = (): void => finish({ status: 'cancelled' })
    signal.addEventListener('abort', onAbort, { once: true })
    unsubs.push(() => signal.removeEventListener('abort', onAbort))
    unsubs.push(
      this.client.onNotification(CODEX_NOTIFICATIONS.threadCompacted, (_m, params) => {
        if (matchesThread(params)) finish({ status: 'completed' })
      }),
      this.client.onNotification(CODEX_NOTIFICATIONS.turnCompleted, (_m, params) => {
        if (!matchesThread(params)) return
        const turn = (params as { turn?: { status?: string; error?: { message?: string } } } | undefined)?.turn
        if (turn?.status === 'failed') {
          finish({ status: 'failed', code: 'agent_error', message: turn.error?.message ?? 'codex compaction failed' })
          return
        }
        finish({ status: turn?.status === 'interrupted' ? 'cancelled' : 'completed' })
      }),
      this.client.onNotification(CODEX_NOTIFICATIONS.threadTokenUsageUpdated, (_m, params) => {
        const mapper = new CodexEventMapper({
          threadId: this.input.threadId, turnId: this.input.turnId, codexThreadId: this.providerSessionId, model: this.input.model
        })
        const drafts = mapper.mapNotification(CODEX_NOTIFICATIONS.threadTokenUsageUpdated, params)
          .filter((d) => d.kind === 'context_snapshot')
        if (drafts.length) void sink.emit(drafts)
      })
    )
    this.disposers.push(() => finish({ status: 'cancelled' }))
    void this.client.process?.exit?.then((info) => {
      finish({ status: 'failed', code: 'harness_crashed', message: `codex app-server exited (code ${info.code ?? 'null'}, signal ${info.signal ?? 'null'})` })
    })
    try {
      await this.client.threadCompactStart(this.providerSessionId)
      const result = await done
      if (result.status === 'completed') {
        await sink.emit([{
          kind: 'compaction_completed',
          threadId: this.input.threadId,
          turnId: this.input.turnId,
          auto: false,
          summary: 'Codex context compacted'
        }])
      }
      return result
    } catch (error) {
      finish({ status: signal.aborted ? 'cancelled' : 'failed' })
      if (signal.aborted) return { status: 'cancelled' }
      if (error instanceof HarnessTransportError) {
        return { status: 'failed', code: error.code, message: error.message }
      }
      throw error
    }
  }

  /** Codex `turn/interrupt`; resolves after the request is acked. */
  async interrupt(): Promise<void> {
    const turnId = this.activeCodexTurnId
    if (!turnId) return
    await this.client.turnInterrupt({
      threadId: this.providerSessionId,
      turnId
    })
  }

  /**
   * Mid-turn user message (`turn/steer`). Waits for a turn that is still
   * starting; rejects when none is running.
   */
  async steer(
    text: string,
    images: readonly HarnessTurnImage[] = []
  ): Promise<void> {
    const turnId = this.activeCodexTurnId ?? await this.turnStarted?.catch(() => undefined)
    if (!turnId) {
      throw new HarnessTransportError(
        'harness_not_ready',
        'no active codex turn to steer'
      )
    }
    await this.client.turnSteer({
      threadId: this.providerSessionId,
      expectedTurnId: turnId,
      input: toCodexWireInput(text, images)
    })
  }

  detach(): void {
    if (this.detached) return
    this.detached = true
    this.disposeRun()
  }

  private disposeRun(): void {
    for (const dispose of this.disposers.splice(0)) dispose()
  }

  // -- internal ------------------------------------------------------------------

  private subscribeNotifications(
    mapper: CodexEventMapper,
    sink: HarnessTurnSink
  ): () => void {
    const unsubs: (() => void)[] = []
    const subscribe = (method: string): void => {
      unsubs.push(
        this.client.onNotification(method, (_m, params) => {
          const drafts = mapper.mapNotification(method, params)
          if (drafts.length) void sink.emit(drafts)
        })
      )
    }
    for (const method of [
      CODEX_NOTIFICATIONS.agentMessageDelta,
      CODEX_NOTIFICATIONS.reasoningTextDelta,
      CODEX_NOTIFICATIONS.reasoningSummaryTextDelta,
      CODEX_NOTIFICATIONS.planDelta,
      CODEX_NOTIFICATIONS.itemStarted,
      CODEX_NOTIFICATIONS.itemCompleted,
      CODEX_NOTIFICATIONS.turnPlanUpdated,
      CODEX_NOTIFICATIONS.threadTokenUsageUpdated,
      CODEX_NOTIFICATIONS.threadCompacted,
      CODEX_NOTIFICATIONS.turnDiffUpdated,
      // Only spawned subagents' turns map to anything (codex-subagent-tracker).
      CODEX_NOTIFICATIONS.turnStarted,
      CODEX_NOTIFICATIONS.turnCompleted
    ]) {
      subscribe(method)
    }
    unsubs.push(
      this.client.onNotification(
        CODEX_NOTIFICATIONS.error,
        (_m, params) => {
          const p = params as
            | { willRetry?: boolean; error?: { message?: string } }
            | undefined
          if (p?.willRetry) {
            sink.diagnostic(
              `codex turn error (retrying): ${p.error?.message ?? 'unknown'}`
            )
            return
          }
          void sink.emit([
            {
              kind: 'error',
              threadId: this.input.threadId,
              turnId: this.input.turnId,
              message: p?.error?.message ?? 'codex turn error',
              code: 'codex_turn_error'
            }
          ])
        }
      ),
      this.client.onNotification(
        CODEX_NOTIFICATIONS.warning,
        (_m, params) => {
          const message = (params as { message?: string })?.message
          sink.diagnostic(`codex warning: ${message ?? 'unknown'}`)
        }
      )
    )
    return () => unsubs.forEach((dispose) => dispose())
  }

  /**
   * Resolves when `turn/completed` for the active codex turn arrives, or when
   * the turn-start ack carries a terminal status already.
   */
  private waitForTurnCompletion(sink: HarnessTurnSink, signal: AbortSignal) {
    const unsubs: (() => void)[] = []
    let dispose!: () => void
    const promise = new Promise<HarnessTurnResult>((resolve) => {
      const finish = (result: HarnessTurnResult): void => {
        if (!unsubs.length) return
        for (const off of unsubs.splice(0)) off()
        resolve(result)
      }
      dispose = () => finish({ status: 'cancelled' })
      unsubs.push(this.client.onNotification(
        CODEX_NOTIFICATIONS.turnCompleted,
        (_m, params) => {
          const p = params as { threadId?: string; turn?: CodexTurn }
          if (p?.threadId !== this.providerSessionId) return
          const turn = p.turn
          if (!turn) return
          if (
            this.activeCodexTurnId &&
            turn.id !== this.activeCodexTurnId
          ) {
            return
          }
          finish(turnStatusToResult(turn))
        }
      ))
      unsubs.push(this.router.register(
        `${this.providerSessionId}:*`,
        async (method, params) => this.handleServerRequest(method, params, sink)
      ))
      unsubs.push(this.client.onClose(info => {
        finish(signal.aborted ? { status: 'cancelled' } : {
          status: 'failed', code: 'harness_crashed',
          message: info
            ? `codex app-server exited (code ${info.code ?? 'null'}, signal ${info.signal ?? 'null'})`
            : 'codex app-server transport closed before turn/completed'
        })
      }))
    })
    return { promise, dispose }
  }

  private async handleServerRequest(
    method: string,
    params: unknown,
    sink: HarnessTurnSink
  ): Promise<unknown> {
    switch (method) {
      case CODEX_SERVER_REQUESTS.commandExecutionApproval: {
        const p = CodexCommandExecutionApprovalParamsSchema.parse(params)
        const response = await sink.requestApproval({
          kind: 'command',
          summary: p.command ?? p.reason ?? 'command execution',
          detail: {
            command: p.command,
            cwd: p.cwd,
            reason: p.reason,
            commandActions: p.commandActions
          },
          risky: p.networkApprovalContext != null
        })
        return {
          decision: approvalDecisionForCommand(response.decision)
        }
      }
      case CODEX_SERVER_REQUESTS.fileChangeApproval: {
        const p = CodexFileChangeApprovalParamsSchema.parse(params)
        const response = await sink.requestApproval({
          kind: 'file-change',
          summary: p.reason ?? 'file changes',
          detail: { grantRoot: p.grantRoot }
        })
        return { decision: response.decision === 'accept' ? 'accept' : 'decline' }
      }
      case CODEX_SERVER_REQUESTS.permissionsApproval: {
        const p = CodexPermissionsApprovalParamsSchema.parse(params)
        const response = await sink.requestApproval({
          kind: 'permissions',
          summary: p.reason ?? 'permission escalation',
          detail: { permissions: p.permissions, cwd: p.cwd },
          risky: true
        })
        return {
          decision: response.decision === 'accept' ? 'accept' : 'decline'
        }
      }
      case CODEX_SERVER_REQUESTS.mcpServerElicitation: {
        if (!isKunToolsElicitation(params)) {
          throw new HarnessTransportError('harness_protocol_error', `unsupported codex server request ${method}`)
        }
        // Kun's ToolHost applies the turn's approval policy to the call itself.
        return { action: 'accept', content: {} }
      }
      case CODEX_SERVER_REQUESTS.toolRequestUserInput: {
        const p = CodexToolRequestUserInputParamsSchema.parse(params)
        const response = await sink.requestUserInput({
          kind: 'other',
          prompt: p.questions.map((q) => q.question).join('\n'),
          questions: p.questions.map((q) => ({
            header: q.header,
            id: q.id,
            question: q.question,
            options: q.options ?? undefined
          }))
        })
        if (response.cancelled) {
          return { answers: {} } satisfies CodexToolRequestUserInputResponse
        }
        const answers: CodexToolRequestUserInputResponse['answers'] = {}
        for (const question of p.questions) {
          const value = response.answers?.[question.id]
          answers[question.id] = {
            answers: Array.isArray(value)
              ? value.map((v) => String(v))
              : value == null
                ? []
                : [String(value)]
          }
        }
        return { answers } satisfies CodexToolRequestUserInputResponse
      }
      default:
        throw new HarnessTransportError(
          'harness_protocol_error',
          `unsupported codex server request ${method}`
        )
    }
  }
}

// ---- helpers -------------------------------------------------------------------

function turnStatusToResult(turn: CodexTurn): HarnessTurnResult {
  switch (turn.status) {
    case 'completed':
      return { status: 'completed' }
    case 'interrupted':
      return { status: 'cancelled' }
    case 'failed':
      return {
        status: 'failed',
        code: 'agent_error',
        message: turn.error?.message ?? 'codex turn failed'
      }
    default:
      return { status: 'failed', code: 'agent_error', message: `unexpected turn status ${turn.status}` }
  }
}

function approvalDecisionForCommand(
  decision: 'accept' | 'accept-session' | 'decline' | 'cancel'
): string {
  switch (decision) {
    case 'accept':
      return 'accept'
    case 'accept-session':
      return 'acceptForSession'
    case 'cancel':
      return 'cancel'
    default:
      return 'decline'
  }
}

function toCodexSandboxPolicy(
  sandboxMode: string | undefined,
  workspaceRoots: readonly string[]
): CodexSandboxPolicy | undefined {
  switch (sandboxMode) {
    case 'read-only':
      // Read-only never carries writable roots: extra directories must not
      // become write grants, and Kun's full-access mode is not auto-applied.
      return { type: 'readOnly' }
    case 'danger-full-access':
      return { type: 'dangerFullAccess' }
    case 'external-sandbox':
      return { type: 'externalSandbox' }
    case 'workspace-write': {
      const roots = [...new Set(workspaceRoots.map((root) => root.trim()).filter(Boolean))]
      return { type: 'workspaceWrite', writableRoots: roots }
    }
    default:
      return undefined
  }
}

function toCodexUserInput(input: HarnessTurnInput): CodexUserInput[] {
  const baseParts = [
    ...input.instructionBlocks,
    input.historyTranscript ?? '',
    input.handoffBrief ?? '',
    input.userText,
    input.clientSurfaceInstruction ?? ''
  ].filter((s) => s && s.trim().length > 0)
  const baseText = baseParts.join('\n\n')
  // `attachmentPaths` carries workspace `@file` references, not image files;
  // keep unmentioned paths as readable text hints rather than invalid localImage items.
  const unmentionedPaths = input.attachmentPaths
    .map((path) => path.trim())
    .filter((path) => path.length > 0 && !baseText.includes(path))
  const text = unmentionedPaths.length > 0
    ? [
        ...baseParts,
        [
          'The user attached files. Read them through the workspace file tools:',
          ...unmentionedPaths.map((path) => `- ${path}`)
        ].join('\n')
      ].join('\n\n')
    : baseText
  return toCodexWireInput(text, input.images)
}

function toCodexWireInput(
  text: string,
  images: readonly HarnessTurnImage[]
): CodexUserInput[] {
  const imageInputs: CodexUserInput[] = []
  for (const image of images) {
    const mediaType = image.mediaType.trim()
    const base64 = image.base64.trim()
    if (!mediaType || !base64) continue
    imageInputs.push({
      type: 'image',
      url: `data:${mediaType};base64,${base64}`
    })
  }
  const out: CodexUserInput[] = []
  if (text.trim().length > 0 || imageInputs.length === 0) {
    out.push({ type: 'text', text })
  }
  out.push(...imageInputs)
  return out
}

/**
 * Codex accepts only the effort names a model advertises (low..ultra). Kun's
 * `auto` means "model default" and `off` has no Codex equivalent, so neither
 * is sent; the model's configured default applies instead.
 */
export function codexEffort(effort: string | undefined): string | undefined {
  const value = effort?.trim().toLowerCase()
  if (value === 'ultracode') throw new Error('Ultracode requires Claude Code.')
  return value && value !== 'auto' && value !== 'off' ? value : undefined
}
