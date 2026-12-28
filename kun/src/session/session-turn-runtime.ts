import { harnessExecutableIdentity } from '../harness/harness-executable-identity.js'
import { normalizeTurnLimits } from '../loop/turn-limits.js'
import { SessionTurnDeadline } from './session-turn-deadline.js'
import { harnessTurnKunPermissionMode } from '../harness/harness-turn-permissions.js'
import { sessionInstructions } from './session-instructions.js'
import { isPureCompactSlashCommand } from './native-slash-command.js'
import { ObservedModelWindows, shouldRebaseForShrinkingWindow } from '../runtime/shrinking-window-rebase.js'
import { completeFreshAcpCompact } from '../runtime/acp/acp-runtime-lifecycle.js'
/**
 * `SessionTurnRuntime`: the shared
 * `DelegatedTurnRuntime` for session-protocol transports
 * (`codex-app-server`, `pi-rpc`). It owns the full Kun turn against a pooled
 * `HarnessAgent`: resolve the shared turn context, acquire the pooled agent
 * process, ensure/resume the native session through the session coordinator,
 * assemble the turn input (handoff brief or portable transcript), run the
 * turn through the adapter's `HarnessSession`, and commit the binding.
 *
 * ACP keeps its own proven `AcpRuntime`; this class is the common layer the
 * new native transports are built on (evaluates migrating ACP onto it).
 */
import { resolveCodexExecutable } from '../harness/codex-executable.js'
import { filterGoalContextsForGoalKey } from '../loop/continuation-instructions.js'
import type { HarnessTransport } from '../contracts/harness.js'
import type { ApprovalRequest } from '../domain/approval.js'
import { makeDelegatedAwaitApproval } from '../ade/delegated-approval.js'
import { resolveTurnClientSurface } from '../loop/turn-context-resolver.js'
import { resolveSessionGuidanceInput, resolveSessionUserInput, sessionUserItem, sessionUserTextWithDocuments } from './session-user-input.js'
import { buildClientSurfaceInstruction } from '../prompt/kun-prompt-context.js'
import type { ApprovalGate } from '../ports/approval-gate.js'
import type { ApprovalReviewPort } from '../ports/approval-review.js'
import type { AttachmentStore } from '../attachments/attachment-store.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type { UserInputGate } from '../ports/user-input-gate.js'
import type { LlmDebugSink } from '../services/llm-debug-recorder.js'
import type { TurnRunOutcome } from '../loop/turn-execution-types.js'
import {
  recordHandoffInjected,
  resolveTurnHandoff,
  type TaskWorkspaceLister
} from '../handoff/turn-handoff.js'
import {
  buildHistoryTranscript,
  DEFAULT_SDK_HISTORY_TRANSCRIPT_MAX_BYTES
} from '../runtime/agent-sdk/sdk-context-assembler.js'
import {
  delegatedCapabilityFingerprint,
  priorItemsForDelegatedTurn,
  type DelegatedProviderKind,
  type DelegatedSessionCoordinator
} from '../runtime/delegated-session-binding.js'
import type {
  DelegatedRuntimeCapabilities,
  DelegatedTurnRuntime
} from '../runtime/delegated-turn-runtime.js'
import type { HarnessCapabilities } from '../contracts/harness-capabilities.js'
import { AcpDraftEmitter } from '../runtime/acp/acp-turn-emitter.js'
import { acpDiagnosticText } from '../runtime/acp/acp-diagnostic-text.js'
import { maybeExternalSubagentRouting } from '../runtime/external-subagent-routing.js'

import { HarnessAgentPool } from './harness-pool.js'
import type { KunToolBridgeHost } from '../harness/kun-tool-bridge-host.js'
import type { KunToolsMcpProvider } from '../runtime/acp/kun-tools-mcp.js'
import { resolveSessionKunToolsInstruction, sessionEffectiveCapabilitiesV2, sessionEffectiveLegacyCapabilities } from './session-kun-tools.js'
import type { McpServer } from '../runtime/acp/acp-schema.js'
import {
  resolveDelegatedCredentialContext
} from './delegated-credentials.js'
import {
  resolveSessionTurnContext,
  type SessionTurnContext,
  type SessionTurnContextDeps
} from './session-turn-context.js'
import { mapHarnessFailure } from './harness-failure.js'
import { finishDelegatedTrace, startDelegatedTrace } from './delegated-trace.js'
import { KunTimelineTurnSink } from './turn-sink.js'
import { SessionLiveSteering } from './session-live-steering.js'
import { harnessTurnTiming } from '../runtime/harness-turn-timing.js'
import {
  HarnessTransportError,
  HarnessSessionUnavailableError,
  type HarnessAgent,
  type HarnessAgentFactory,
  type HarnessSession,
  type HarnessTurnInput
} from './harness-session.js'
import type { HarnessId, HarnessRoute } from '../contracts/harness.js'

export const SESSION_INTERRUPT_SETTLE_MS = 5_000

export type SessionTurnRuntimeDeps = SessionTurnContextDeps & {
  transport: HarnessTransport
  /** providerKind recorded on bindings + delegated_runtime events. */
  providerKind: DelegatedProviderKind
  /** Agent factory (spawn + handshake) per pooled connection. */
  agentFactory: HarnessAgentFactory
  /** Stable capability views this transport claims. */
  capabilities: DelegatedRuntimeCapabilities
  capabilitiesV2: HarnessCapabilities
  /** Optional; serve injects a shared pool. */
  pool?: HarnessAgentPool<HarnessAgent>
  sessionCoordinator?: DelegatedSessionCoordinator
  events: RuntimeEventRecorder
  ids: { next(prefix: string): string }
  approvalGate?: ApprovalGate
  approvalReview?: ApprovalReviewPort
  userInputGate?: UserInputGate
  attachmentStore?: AttachmentStore
  taskWorkspaces?: TaskWorkspaceLister
  deterministicHandoff?: boolean
  binaryPath?: (harnessId: HarnessId) => string | undefined
  stripEnv?: readonly string[]
  debugSink?: LlmDebugSink
  nowIso?: () => string
  debug?: (entry: { direction: 'in' | 'out' | 'note'; summary: string }) => void
  /** Settle window after interrupt before the pooled agent is recycled. */
  interruptSettleMs?: number
  onLaunchFailure?: (harnessId: HarnessId, detail: string) => void
  /** Assemble the transport's wire prompt from the shared turn input. */
  buildTurnInput?: (ctx: SessionTurnContext, session: HarnessSession) => HarnessTurnInput
  /** Images support declared by the transport (static for now). */
  imageCapable?: boolean
  /** Turn-scoped Kun Tools MCP grants (main runtime only; dispatched workers get none). */
  kunToolsMcp?: KunToolsMcpProvider
  /** Optional bridge read seam to gate prompt hints on actually advertised tools. */
  kunToolBridge?: Pick<KunToolBridgeHost, 'listTools' | 'releaseTurn'>
}

export class SessionTurnRuntime implements DelegatedTurnRuntime {
  private readonly pool: HarnessAgentPool<HarnessAgent>
  private readonly modelWindows = new ObservedModelWindows()

  constructor(private readonly deps: SessionTurnRuntimeDeps) {
    this.pool = deps.pool ?? new HarnessAgentPool()
  }

  /** Record the Agent-reported window size for `(harnessId, model)`. */
  observeModelWindow(harnessId: string, model: string | undefined, windowTokens: number): void {
    this.modelWindows.observe(harnessId, model, windowTokens)
  }

  handlesProvider(): boolean {
    return false
  }

  handlesRoute(route: HarnessRoute): boolean {
    return this.deps.catalog.get(route.harnessId)?.transport === this.deps.transport
  }

  capabilities(): DelegatedRuntimeCapabilities {
    return sessionEffectiveLegacyCapabilities(this.deps.capabilities, this.deps.kunToolsMcp?.canDeliver() === true)
  }

  capabilitiesV2(): HarnessCapabilities {
    return sessionEffectiveCapabilitiesV2(this.deps.capabilitiesV2, this.deps.kunToolsMcp?.canDeliver() === true)
  }

  async runTurn(
    threadId: string,
    turnId: string,
    signal: AbortSignal
  ): Promise<TurnRunOutcome> {
    const execute = () => this.runTurnOwned(threadId, turnId, signal)
    return this.deps.sessionCoordinator
      ? this.deps.sessionCoordinator.runExclusive(threadId, execute)
      : execute()
  }

  private async runTurnOwned(
    threadId: string,
    turnId: string,
    signal: AbortSignal
  ): Promise<TurnRunOutcome> {
    const started = Date.now()
    const resolved = await resolveSessionTurnContext(this.deps, {
      threadId,
      turnId,
      signal,
      transport: this.deps.transport,
      noInputMessage: `no input for ${this.deps.transport} delegated turn`,
      graphUnavailableMessage:
        `Graph mode is unavailable for ${this.deps.transport} harnesses because ` +
        'they cannot execute Kun structured Graph tools. Choose Kun or a ' +
        'tool-capable provider and continue the same planning draft.',
      resolveCredentialContext: resolveDelegatedCredentialContext
    })
    if (!resolved.ok) return resolved.outcome
    const ctx = resolved.ctx
    const limit = ctx.limits?.maxWallTimeMs ?? normalizeTurnLimits(this.deps.turnLimits).maxWallTimeMs
    const extension = ctx.thread.extensionBudget?.maxElapsedMs
    const maxMs = Math.min(limit, extension ?? limit)
    const deadline = new SessionTurnDeadline(signal, maxMs - (Date.now() - started),
      this.deps.interruptSettleMs ?? SESSION_INTERRUPT_SETTLE_MS)
    const timeout = () => this.fail(threadId, turnId, `turn exceeded ${maxMs}ms wall time`,
      extension !== undefined && extension <= limit ? 'extension_budget_exhausted' : 'turn_wall_time_limit')
    try {
      return await this.runSession(threadId, turnId, ctx, deadline, timeout)
    } finally {
      deadline.stop()
    }
  }

  private async runSession(
    threadId: string, turnId: string, ctx: SessionTurnContext,
    deadline: SessionTurnDeadline, timeout: () => Promise<'failed'>
  ): Promise<TurnRunOutcome> {
    const { definition } = ctx
    const { signal } = deadline
    const override = this.deps.binaryPath?.(definition.id)
    const requestedCommand = this.deps.readiness?.commandForTurn(threadId, turnId) ?? override ?? definition.launch?.command ?? ''
    const command = this.deps.transport === 'codex-app-server'
      ? await resolveCodexExecutable(requestedCommand, Boolean(override)) : requestedCommand
    const poolKey = `${ctx.poolKey}:executable:${harnessExecutableIdentity(command)}`
    await this.pool.retireIdlePrefix?.(`${ctx.poolKey}:executable:`, poolKey)

    const validateLaunch = async (): Promise<void> => {
      signal.throwIfAborted()
      await this.deps.readiness?.validateTurn(threadId, turnId, signal)
      signal.throwIfAborted()
    }
    const acquired = harnessTurnTiming(threadId, turnId).acquiring()
    const lease = await this.pool
      .acquire(poolKey, () =>
        this.deps.agentFactory.connect({
          definition,
          command,
          args: definition.launch?.args ?? [],
          env: definition.launch?.env ?? {},
          secretEnv: ctx.secretEnv,
          credentialEnv: ctx.credentialEnv,
          stripEnv: [
            ...(this.deps.stripEnv ?? []),
            // Gateway creds active → strip the keys the generated config
            // replaces (same rule as acpStripEnv): without this, e.g. a real
            // CODEX_HOME/OPENAI_API_KEY leaks in and silently bypasses the
            // kun-gateway route.
            ...(Object.keys(ctx.credentialEnv).length > 0
              ? (definition.gateway?.stripEnv ?? [])
              : [])
          ],
          cwd: ctx.workspace,
          signal,
          validateLaunch
        }),
        { signal, validate: validateLaunch }
      )
      .catch(async (error) => {
        if (
          !signal.aborted &&
          !(
            error instanceof HarnessTransportError &&
            error.code === 'request_aborted'
          )
        ) {
          this.deps.onLaunchFailure?.(
            definition.id,
            error instanceof Error ? error.message : String(error)
          )
        }
        deadline.stop()
        if (deadline.expired) await timeout()
        else if (signal.aborted) await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
        else await this.failFromError(threadId, turnId, error, true)
        return undefined
      })
    if (!lease) return signal.aborted && !deadline.expired ? 'aborted' : 'failed'
    acquired(lease.poolState)
    const agent = lease.agent

    if (agent.info.requiresAuthentication) {
      lease.release()
      return this.fail(
        threadId,
        turnId,
        `${definition.displayName} requires interactive login before Kun can delegate turns`,
        'harness_not_ready'
      )
    }

    let session: HarnessSession
    let kunToolsInstruction: string | undefined
    try {
      await deadline.wait(validateLaunch())
      const ensured = await deadline.wait(this.ensureSession(agent, ctx, signal), (late) => late.session.detach())
      session = ensured.session
      kunToolsInstruction = ensured.kunToolsInstruction
    } catch (error) {
      deadline.stop()
      if (deadline.forced) this.pool.markUnhealthy(poolKey, lease)
      try {
        this.deps.kunToolBridge?.releaseTurn(threadId, turnId)
        this.deps.kunToolsMcp?.revokeTurn(turnId)
      } finally { lease.release() }
      if (deadline.expired) return timeout()
      if (signal.aborted) {
        await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
        return 'aborted'
      }
      await this.failFromError(threadId, turnId, error, true)
      return 'failed'
    }

    let sink: KunTimelineTurnSink | undefined
    let trace: Awaited<ReturnType<typeof startDelegatedTrace>> | undefined
    let live: SessionLiveSteering | undefined
    let onAbort: (() => void) | undefined
    let turnDispatched = false
    try {
      const emitter = new AcpDraftEmitter(
        { turns: this.deps.turns, events: this.deps.events, subagents: maybeExternalSubagentRouting(this.deps) },
        threadId,
        turnId,
        // Only a kun-gateway route is metered by the loopback gateway; a native login
        // (which may carry its own API key in the environment) reports its own usage.
        {
          gatewayMetered: ctx.credentialMode === 'kun-gateway', coalesceDeltas: true,
          usageRoute: { providerId: ctx.actingModelRoute?.providerId, accountId: ctx.accountId }
        }
      )
      const approveCore = makeDelegatedAwaitApproval(
        {
          approvalGate: this.deps.approvalGate,
          approvalReview: this.deps.approvalReview,
          events: this.deps.events
        },
        {
          approvalPolicy: ctx.approvalPolicy ?? 'on-request',
          sandboxMode: ctx.sandboxMode,
          approvalReviewer: ctx.approvalReviewer,
          actingModelRoute: ctx.actingModelRoute,
          reviewSource: { harnessId: ctx.definition.id, credentialMode: ctx.credentialMode },
          intent: ctx.intent,
          signal
        }
      )
      const turnSink = new KunTimelineTurnSink({
        emitter,
        approve: async (approval: ApprovalRequest) => {
          const resolution = await approveCore(approval)
          if (resolution === 'allow' || resolution === 'deny') return resolution
          return resolution.decision === 'allow' ? 'allow' : 'deny'
        },
        userInputGate: this.deps.userInputGate,
        turns: this.deps.turns,
        events: this.deps.events,
        sessionStore: this.deps.sessionStore,
        signal,
        ...(this.deps.nowIso ? { nowIso: this.deps.nowIso } : {}),
        workspace: ctx.workspace,
        threadId,
        turnId,
        ids: this.deps.ids,
        ...(this.deps.debug
          ? { diagnostic: (s) => this.deps.debug?.({ direction: 'note', summary: s }) }
          : {})
      })
      sink = turnSink

      const rawEmit = turnSink.emit.bind(turnSink)
      turnSink.emit = (drafts) => {
        if (signal.aborted) return Promise.resolve()
        for (const draft of drafts) {
          if (draft.kind === 'context_snapshot' && !draft.child && draft.contextWindowTokens > 0) {
            this.modelWindows.observe(definition.id, ctx.model ?? draft.model, draft.contextWindowTokens)
          }
        }
        return rawEmit(drafts)
      }
      const turnHandoff = session.replayedHistory || session.preparation.parkedDelta
        ? resolveTurnHandoff({
            enabled: this.deps.deterministicHandoff !== false,
            preparation: session.preparation,
            context: {
              contextWindowTokens: this.modelWindows.get(definition.id, ctx.model) ?? this.modelWindows.get(definition.id, ctx.wireModel),
              instructionBlocks: [...ctx.instructionBlocks, kunToolsInstruction ?? '']
            },
            items: ctx.items,
            currentTurnId: turnId,
            ownerThreadId: threadId,
            workspacePath: ctx.workspace,
            taskWorkspaces: this.deps.taskWorkspaces,
            harnessName: definition.displayName
          })
        : undefined
      await recordHandoffInjected(
        (event) => this.deps.events.record(event),
        { threadId, turnId, harnessId: definition.id },
        turnHandoff
      )
      await this.recordDelegatedRuntime(ctx, session)

      const inputContext = { ...ctx, userItem: sessionUserItem(ctx.userItem, session.preparation.pendingUserMessages) }
      const input = this.deps.buildTurnInput
        ? this.deps.buildTurnInput(inputContext, session)
        : await this.defaultTurnInput(inputContext, session, turnHandoff?.brief.text, kunToolsInstruction)
      const skipFreshCompact = !this.deps.buildTurnInput && (definition.id === 'codex' || definition.id === 'pi') &&
        !session.preparation.resumed && Boolean(input.handoffBrief?.trim() || input.historyTranscript?.trim()) &&
        isPureCompactSlashCommand({ ...input, hasPendingUserMessages: Boolean(session.preparation.pendingUserMessages?.length) })

      trace = await startDelegatedTrace(this.deps.debugSink, {
        threadId,
        turnId,
        harnessId: definition.id,
        model: ctx.model ?? 'default',
        prompt: [input.userText],
        redactedRequestValues: ctx.redactedRequestValues,
        phase: this.delegatedPhase(session.preparation),
        preparationReason: session.preparation.rebaseReason,
        providerKind: this.deps.providerKind,
        endpointFormat: this.deps.transport,
        target: `${this.deps.transport}://${definition.id}/session`,
        capabilities: this.deps.capabilities
      })

      // An engine that takes input mid-run gets the composer's guidance; the
      // loop sealed steering before this turn was handed over.
      live = this.deps.capabilitiesV2.statuses?.sameTurnSteer?.supported === true &&
        typeof session.steer === 'function' && typeof this.deps.turns.openDelegatedSteering === 'function'
        ? new SessionLiveSteering({
            steering: this.deps.turns.openDelegatedSteering(threadId, turnId),
            steer: (text, images) => {
              signal.throwIfAborted()
              return session.steer!(text, images)
            },
            resolveEntries: (entries) => resolveSessionGuidanceInput({
              entries, attachmentStore: this.deps.attachmentStore, threadId, workspace: ctx.workspace, imageCapable: this.deps.imageCapable === true
            }),
            diagnostic: (summary) => this.debug(summary)
          })
        : undefined
      const abortHandler = (): void => {
        if (turnDispatched && !session.handlesAbortSignal) {
          try { void session.interrupt().catch(() => undefined) } catch { /* grace timer still applies */ }
        }
      }
      onAbort = abortHandler
      if (signal.aborted) abortHandler()
      else signal.addEventListener('abort', abortHandler, { once: true })

      await deadline.wait(validateLaunch())
      if (skipFreshCompact) {
        deadline.stop()
        await finishDelegatedTrace(trace, { kind: 'completed', text: '' })
        trace = undefined
        return await completeFreshAcpCompact({ threadId, turnId, itemId: this.deps.ids.next('item'), emitter, turns: this.deps.turns })
      }
      harnessTurnTiming(threadId, turnId).requestStarted()
      live?.begin()
      turnDispatched = true
      let result = await deadline.wait(session.runTurn(input, turnSink, signal))
      // Guidance the engine never received (the run ended first) is answered
      // by a follow-up run of the same turn; admission closes once drained.
      while (live && !signal.aborted) {
        const late = await deadline.wait(live.end())
        if (late.length && result.status === 'completed' && !signal.aborted) {
          harnessTurnTiming(threadId, turnId).requestStarted()
          live.begin()
          const followUp = await deadline.wait(live.followUpInput(input, late))
          signal.throwIfAborted()
          result = await deadline.wait(session.runTurn(followUp, turnSink, signal))
        } else if (live.sealIfEmpty()) break
      }
      deadline.stop()
      if (deadline.expired) signal.throwIfAborted()
      await turnSink.flush()
      await finishDelegatedTrace(
        trace,
        result.status === 'completed'
          ? { kind: 'completed', text: '' }
          : { kind: 'error', error: result.message ?? result.status }
      )
      trace = undefined
      if (result.status === 'cancelled' || signal.aborted) {
        await this.commitBinding(ctx, session)
        await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
        return 'aborted'
      }
      if (result.status === 'refused') {
        await this.commitBinding(ctx, session)
        return this.fail(threadId, turnId, result.message ?? 'The harness refused this turn', 'harness_refusal')
      }
      if (result.status === 'failed') {
        await this.commitBinding(ctx, session)
        return this.fail(threadId, turnId, result.message ?? 'delegated turn failed', result.code ?? 'agent_error')
      }
      await this.commitBinding(ctx, session)
      const suspension = await this.deps.turns.suspendGraphLeadTurn?.({ threadId, turnId })
      const outcome: TurnRunOutcome = suspension === 'suspended' || suspension === 'suspended_pending_supervision' ? suspension : 'completed'
      if (outcome === 'completed') {
        await this.deps.turns.finishTurn({ threadId, turnId, status: 'completed' })
      }
      return outcome
    } catch (error) {
      deadline.stop()
      if (deadline.forced) this.pool.markUnhealthy(poolKey, lease)
      await sink?.flush().catch(() => undefined)
      await finishDelegatedTrace(trace, { kind: 'error', error })
      trace = undefined
      if (deadline.expired) return timeout()
      if (
        signal.aborted ||
        (error instanceof HarnessTransportError &&
          error.code === 'request_aborted')
      ) {
        if (turnDispatched && !deadline.forced) {
          await this.commitBinding(ctx, session).catch(() => undefined)
        }
        await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
        return 'aborted'
      }
      if (turnDispatched) {
        await this.commitBinding(ctx, session).catch(() => undefined)
      }
      await this.failFromError(threadId, turnId, error, false)
      return 'failed'
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
      try {
        sink?.dispose()
        live?.dispose()
        session.detach()
      } finally {
        try {
          this.deps.kunToolBridge?.releaseTurn(threadId, turnId)
          this.deps.kunToolsMcp?.revokeTurn(turnId)
        } finally { lease.release() }
      }
    }
  }

  /** Coordinator.prepare -> resume or start; only confirmed loss permits rebase. */
  private async ensureSession(
    agent: HarnessAgent,
    ctx: SessionTurnContext,
    signal: AbortSignal
  ): Promise<{ session: HarnessSession; kunToolsInstruction?: string }> {
    const coordinator = this.deps.sessionCoordinator
    if (!coordinator) {
      throw new HarnessTransportError(
        'agent_error',
        `${this.deps.transport} runtime requires sessionCoordinator`
      )
    }
    const caps = agent.sessionCapabilities()
    const rebaseForWindow = await shouldRebaseForShrinkingWindow({
      threadId: ctx.thread.id,
      providerKind: this.deps.providerKind,
      providerId: ctx.definition.id,
      requestedModel: ctx.model,
      targetWindow: this.modelWindows.get(ctx.definition.id, ctx.model) ?? this.modelWindows.get(ctx.definition.id, ctx.wireModel),
      store: coordinator.store,
      loadLatestContextSnapshot: () =>
        this.deps.sessionStore.loadLatestContextSnapshot?.(ctx.thread.id, Number.MAX_SAFE_INTEGER) ?? Promise.resolve(null)
    })
    signal.throwIfAborted()
    const preparation = await coordinator.prepare({
      threadId: ctx.thread.id,
      route: {
        providerKind: this.deps.providerKind,
        providerId: ctx.definition.id,
        credentialIdentity: ctx.sessionCredentialIdentity ?? ctx.credentialIdentity,
        workspace: ctx.workspace,
        ...(ctx.workspaceRoots.extras.length
          ? { additionalWorkspaceRoots: ctx.workspaceRoots.extras }
          : {}),
        model: ctx.model ?? 'default',
        // Codex sends the model with every turn and Pi sets it per session,
        // unless occupancy would crowd or overflow a smaller target window.
        modelScope: rebaseForWindow ? 'pinned' : 'session',
        capabilityFingerprint: delegatedCapabilityFingerprint(
          caps.fingerprint ?? {}
        ),
        continuationMode: caps.continuation
      },
      replayPendingUserMessages: true,
      allowNativeCapabilityResume: this.deps.transport === 'codex-app-server',
      priorItems: priorItemsForDelegatedTurn(ctx.items, ctx.turn.id)
    })
    signal.throwIfAborted()
    const clientSurface = resolveTurnClientSurface(ctx.turn)
    const kunTools = this.kunToolServers(ctx)
    const kunToolsInstruction = await resolveSessionKunToolsInstruction({
      transport: this.deps.transport, harnessId: ctx.definition.id, threadId: ctx.thread.id,
      turnId: ctx.turn.id, clientSurface, actingModelRoute: ctx.actingModelRoute,
      kunToolServers: kunTools.kunToolServers, kunToolBridge: this.deps.kunToolBridge
    })
    const input = {
      threadId: ctx.thread.id,
      turnId: ctx.turn.id,
      workspacePath: ctx.workspace,
      // Codex derives writableRoots from the canonical set (never from a UI
      // string), so read-only turns still receive no write grant.
      workspaceRoots: ctx.workspaceRoots.roots,
      harnessId: ctx.definition.id,
      model: ctx.wireModel ?? ctx.model,
      permissionModeId: ctx.permissionModeId,
      reasoningEffort: ctx.turn.reasoningEffort,
      items: ctx.items,
      systemInstructions: [
        ...ctx.instructionBlocks.filter((block) => !ctx.turnDynamicContext?.instructions?.includes(block)),
        buildClientSurfaceInstruction(clientSurface),
        ...(kunToolsInstruction ? [kunToolsInstruction] : [])
      ],
      preparation,
      ...kunTools,
      signal
    }
    const validateSession = async (): Promise<void> => {
      signal.throwIfAborted()
      await this.deps.readiness?.validateTurn(ctx.thread.id, ctx.turn.id, signal)
      signal.throwIfAborted()
    }
    await validateSession()
    if (preparation.resumed && preparation.nativeSessionId && agent.resumeSession) {
      try {
        return { session: await agent.resumeSession(input), kunToolsInstruction }
      } catch (error) {
        signal.throwIfAborted()
        const cause = error instanceof HarnessSessionUnavailableError ? error.detail : error
        const detail = cause instanceof HarnessTransportError ? cause.detail : undefined
        console.warn('[harness-continuation]', JSON.stringify({
          threadId: ctx.thread.id, turnId: ctx.turn.id, harnessId: ctx.definition.id,
          stage: 'session/resume', rebase: error instanceof HarnessSessionUnavailableError,
          code: cause instanceof HarnessTransportError ? cause.code : 'unknown',
          rpcCode: typeof detail === 'object' && detail !== null && 'code' in detail && typeof detail.code === 'number'
            ? detail.code : undefined,
          message: acpDiagnosticText(cause instanceof Error ? cause.message : String(cause))
        }))
        if (!(error instanceof HarnessSessionUnavailableError)) throw error
        await validateSession()
        const rebased = await coordinator.rejectResume(preparation)
        await validateSession()
        return { session: await agent.startSession({ ...input, preparation: rebased }), kunToolsInstruction }
      }
    }
    return { session: await agent.startSession(input), kunToolsInstruction }
  }

  /**
   * Kun Tools for this turn: one descriptor per Kun thread (same bearer every
   * turn, so a native session keeps working after resume) whose grant is
   * re-pinned to the running turn and revoked when it ends.
   */
  private kunToolServers(ctx: SessionTurnContext): { kunToolServers?: McpServer[] } {
    const provider = this.deps.kunToolsMcp
    if (!provider?.canDeliver()) return {}
    const servers = provider.servers({
      workspaceRoots: ctx.workspaceRoots,
      threadId: ctx.thread.id,
      turnId: ctx.turn.id,
      harnessId: ctx.definition.id,
      credentialIdentity: `${this.deps.transport}:${ctx.definition.id}`,
      sessionKey: `session-turn:${ctx.thread.id}`,
      mcpCapabilities: { http: true }
    })
    return servers.length > 0 ? { kunToolServers: servers } : {}
  }

  private async commitBinding(
    ctx: SessionTurnContext,
    session: HarnessSession
  ): Promise<void> {
    try {
      await this.deps.sessionCoordinator?.commit({
        preparation: session.preparation,
        committedItems: filterGoalContextsForGoalKey(
          await this.deps.sessionStore.loadItems(ctx.thread.id),
          ctx.goalContextKeyForHistory
        ),
        lastCommittedTurnId: ctx.turn.id,
        nativeSessionId: session.providerSessionId
      })
    } catch (error) {
      // Portable history stays authoritative if the binding cannot be saved,
      // but the next turn will hand off instead of resuming; leave a trace.
      this.debug(`continuation binding not saved: ${String(error)}`)
    }
  }

  private async defaultTurnInput(
    ctx: SessionTurnContext,
    session: HarnessSession,
    handoffBrief: string | undefined,
    kunToolsInstruction?: string
  ): Promise<HarnessTurnInput> {
    const userInput = await resolveSessionUserInput({
      userItem: ctx.userItem,
      attachmentStore: this.deps.attachmentStore,
      threadId: ctx.thread.id,
      workspace: ctx.workspace,
      imageCapable: this.deps.imageCapable === true
    })
    const historyTranscript = session.replayedHistory && !handoffBrief
      ? buildHistoryTranscript(ctx.items, ctx.turn.id, DEFAULT_SDK_HISTORY_TRANSCRIPT_MAX_BYTES) : undefined
    const bareCompact = (ctx.definition.id === 'codex' || ctx.definition.id === 'pi') &&
      !handoffBrief?.trim() && !historyTranscript?.trim() &&
      isPureCompactSlashCommand({ ...userInput, hasPendingUserMessages: Boolean(session.preparation.pendingUserMessages?.length) })
    const instructionBlocks = bareCompact
      ? ((session.preparation.instructionDigest = session.preparation.synchronizedInstructionDigest), [])
      : sessionInstructions(session.preparation, ctx.definition.id === 'codex'
          ? ctx.turnDynamicContext?.instructions ?? []
          : [...ctx.instructionBlocks, buildClientSurfaceInstruction(resolveTurnClientSurface(ctx.turn)), ...(kunToolsInstruction ? [kunToolsInstruction] : [])],
        false, ctx.turnDynamicContext?.instructions ?? [])
    return {
      instructionBlocks,
      userText: bareCompact ? userInput.userText.trim() : sessionUserTextWithDocuments(userInput),
      images: userInput.images, attachmentPaths: userInput.attachmentPaths, fileReferences: userInput.fileReferences,
      workspacePath: ctx.workspace, workspaceRoots: ctx.workspaceRoots.roots,
      model: ctx.wireModel ?? ctx.model, reasoningEffort: ctx.turn.reasoningEffort,
      ...(ctx.definition.id === 'codex' ? {
        serviceTier: ctx.turn.serviceTier === 'priority' || ctx.turn.serviceTier === 'ultrafast'
          ? ctx.turn.serviceTier : 'default'
      } : {}),
      ...(handoffBrief ? { handoffBrief } : {}),
      historyTranscript,
      kunPermissionMode: harnessTurnKunPermissionMode(ctx.definition, {
        permissionModeId: ctx.permissionModeId,
        approvalPolicy: ctx.approvalPolicy,
        sandboxMode: ctx.sandboxMode,
        approvalReviewer: ctx.approvalReviewer
      }),
      approvalPolicy: ctx.approvalPolicy ?? 'on-request', sandboxMode: ctx.sandboxMode
    }
  }

  private delegatedPhase(preparation: {
    resumed: boolean
    rebaseReason?: string
  }): 'portable' | 'resumed' | 'rebased' {
    if (preparation.resumed) return 'resumed'
    return preparation.rebaseReason ? 'rebased' : 'portable'
  }

  private async recordDelegatedRuntime(
    ctx: SessionTurnContext,
    session: HarnessSession
  ): Promise<void> {
    await this.deps.events.record({
      kind: 'delegated_runtime',
      threadId: ctx.thread.id,
      turnId: ctx.turn.id,
      providerKind: this.deps.providerKind,
      providerId: ctx.definition.id,
      harnessId: ctx.definition.id,
      phase: this.delegatedPhase(session.preparation),
      ...(session.preparation.rebaseReason
        ? { reason: session.preparation.rebaseReason }
        : {}),
      capabilities: this.capabilities(),
      capabilitiesV2: this.capabilitiesV2()
    })
  }

  private debug(summary: string): void {
    this.deps.debug?.({ direction: 'note', summary })
  }

  private async fail(threadId: string, turnId: string, error: string, code?: string): Promise<'failed'> {
    await this.deps.turns.finishTurn({ threadId, turnId, status: 'failed', error, ...(code ? { code } : {}), severity: 'error' })
    return 'failed'
  }

  private async failFromError(threadId: string, turnId: string, error: unknown, startup: boolean): Promise<void> {
    const mapped = mapHarnessFailure(error, startup, this.deps.transport)
    await this.deps.turns.finishTurn({ threadId, turnId, status: 'failed', error: mapped.message, code: mapped.code, severity: 'error' })
  }
}
