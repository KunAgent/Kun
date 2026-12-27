import { acpLaunchIdentity, acpPermissionSelection } from '../../harness/acp-launch-args.js'
import { providerModuleFor } from '../../harness/providers/registry.js'
import { acpDesignDelivery } from './acp-design-delivery.js'
import { createAcpPromptExchange } from './acp-prompt-exchange.js'
import { sessionInstructions } from '../../session/session-instructions.js'
/**
 * ACP delegated runtime. `runTurn` owns a full Kun turn
 * against an external ACP agent: pool-acquire a connection by
 * (harnessId, credentialIdentity), ensure/resume the ACP session, forward the
 * prompt (deterministic handoff brief first on fresh sessions), mediate the
 * agent's fs/terminal/permission client methods through the client host, and
 * map the session/update stream onto the Kun timeline. Completion is decided
 * by the `session/prompt` result — worker self-reports never end a turn.
 */
import type { HarnessRoute } from '../../contracts/harness.js'
import { resolveSessionUserInput } from '../../session/session-user-input.js'
import { makeDelegatedAwaitApproval } from '../../ade/delegated-approval.js'
import { resolveTurnClientSurface } from '../../loop/turn-context-resolver.js'
import type { TurnRunOutcome } from '../../loop/turn-execution-types.js'
import { buildClientSurfaceInstruction } from '../../prompt/kun-prompt-context.js'
import { resolveTurnHandoff } from '../../handoff/turn-handoff.js'
import { recordAcpHandoff } from './acp-continuation.js'
import type { DelegatedRuntimeCapabilities, DelegatedTurnRuntime } from '../delegated-turn-runtime.js'
import { resolveSessionTurnContext, type SessionTurnContext } from '../../session/session-turn-context.js'
import { buildHistoryTranscript, DEFAULT_SDK_HISTORY_TRANSCRIPT_MAX_BYTES } from '../agent-sdk/sdk-context-assembler.js'
import { AcpConnectionPool, type AcpConnectionLease } from './acp-connection-pool.js'
import { AcpClientHost, type AcpClientContext } from './acp-client-host.js'
import { acpElicitForTurn } from './acp-elicitation.js'
import {
  AcpSessionManager,
  type AcpSessionHandle
} from './acp-session-manager.js'
import { AcpEventMapper } from './acp-event-mapper.js'
import { AcpDraftEmitter } from './acp-turn-emitter.js'
import { maybeExternalSubagentRouting } from '../external-subagent-routing.js'
import { acpSubagentSource } from './acp-subagent-source.js'
import { openCodeDatabasePath, startOpenCodeChildSessions } from './opencode-child-sessions.js'
import { readOpenCodeSilentError, snapshotOpenCodeMessageBaseline } from './opencode-session-error.js'
import { devinSessionDatabasePath } from './devin-session-usage.js'
import { buildAcpPromptBlocks, hasAcpNativeCommand, isBareAcpNativeSlashCommand, isPureCompactSlashCommand } from './acp-prompt.js'
import { resolveAcpDocuments } from './acp-attachment-documents.js'
import {
  acpLegacyCapabilities,
  acpStaticCapabilities,
  finishAcpTrace,
  kunToolsDescriptorOf,
  failAcpTurn,
  failAcpTurnFromError,
  missingAcpCoordinator,
  resolveAcpCredentialContext,
  startAcpTrace,
  type AcpCredentialEnvInput,
  type AcpTrace
} from './acp-runtime-support.js'
import {
  acpCheckpointGate, acpChildEnv, acquireAcpConnection, commitAcpSession, completeFreshAcpCompact, delegatedPhase,
  initialAcpSessionStateDraft, observeAcpUsageWindow, recordAcpDelegatedRuntime,
  resolveAcpImages, resolveAcpRoots
} from './acp-runtime-lifecycle.js'
import {
  ACP_AGENT_METHODS,
  AcpError,
  type SessionUpdate
} from './acp-schema.js'
import { buildKunToolsMcpInstruction, isFastContextAdvertisedForTurn, type AcpMcpCapabilities } from './kun-tools-mcp.js'

/** How long the runtime waits for prompt settlement after session/cancel. */
export const ACP_CANCEL_SETTLE_MS = 5_000

export type { AcpCredentialEnvInput }

export type { AcpRuntimeDeps } from './acp-runtime-deps.js'
import type { AcpRuntimeDeps } from './acp-runtime-deps.js'
import { emitTolerantSessionState } from './acp-session-state-bounds.js'
import { harnessTurnTiming } from '../harness-turn-timing.js'
import { beginAcpSessionUsage, collectAcpSessionUsage } from './acp-session-usage.js'
import { acpLiveSteeringEnabled, openAcpGuidance, startAcpTurnCompanions, type AcpTurnCompanions } from './acp-turn-companions.js'
import type { AcpLiveSteering } from './acp-live-steering.js'

export class AcpRuntime implements DelegatedTurnRuntime {
  private readonly pool: AcpConnectionPool
  private readonly host: AcpClientHost
  private readonly sessions: AcpSessionManager

  constructor(private readonly deps: AcpRuntimeDeps) {
    this.pool = deps.connectionPool ?? new AcpConnectionPool()
    this.host = deps.clientHost ?? new AcpClientHost({ debug: deps.debug })
    this.sessions =
      deps.sessionManager ??
      new AcpSessionManager({
        coordinator: deps.sessionCoordinator ?? missingAcpCoordinator(),
        debug: deps.debug
      })
  }

  /** ACP is route-driven; legacy provider dispatch never resolves to it. */
  handlesProvider(): boolean {
    return false
  }

  handlesRoute(route: HarnessRoute): boolean {
    return this.deps.catalog.get(route.harnessId)?.transport === 'acp'
  }

  capabilities(): DelegatedRuntimeCapabilities | undefined {
    return acpLegacyCapabilities()
  }

  capabilitiesV2() {
    // kunTools is honest: only claim it when this runtime can hand
    // the agent an MCP descriptor — i.e. it is serve-hosted.
    return acpStaticCapabilities(this.deps.kunToolsMcp?.canDeliver() === true)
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
    // the protocol-agnostic front half (thread/turn/items, goal
    // context, history, model route, credentials, permission mode) is shared
    // with the native session transports via kun/src/session/.
    const resolved = await resolveSessionTurnContext(this.deps, {
      threadId,
      turnId,
      signal,
      transport: 'acp',
      negotiateAcpRoots: !this.deps.allowedReadPaths && !this.deps.allowedWritePaths,
      noInputMessage: 'no input for ACP delegated turn',
      graphUnavailableMessage:
        'Graph mode is unavailable for ACP harnesses because they cannot execute Kun structured Graph tools. Choose Kun or a tool-capable provider and continue the same planning draft.',
      resolveCredentialContext: resolveAcpCredentialContext
    })
    if (!resolved.ok) return resolved.outcome
    // The loop sealed steering before handing the turn over. Reopen it now so
    // guidance sent while the Agent starts up waits for the run.
    const guidance = openAcpGuidance(this.deps.turns, {
      harnessId: resolved.ctx.definition.id, threadId, turnId,
      debug: (summary) => this.deps.debug?.({ direction: 'note', summary })
    })
    try {
      return await this.runResolvedTurn(threadId, turnId, signal, resolved.ctx, guidance)
    } finally {
      await guidance?.finish({ followUp: false }).catch(() => undefined)
    }
  }

  private async runResolvedTurn(
    threadId: string,
    turnId: string,
    signal: AbortSignal,
    ctx: SessionTurnContext,
    guidance: AcpLiveSteering | undefined
  ): Promise<TurnRunOutcome> {
    const { definition, workspace, permissionModeId, credentialIdentity, credentialEnv, poolKey: basePoolKey } = ctx
    const command = this.deps.readiness?.commandForTurn(threadId, turnId) ?? this.deps.binaryPath?.(definition.id) ?? definition.launch?.command
    // Single-session ACP servers can continue one thread, but must never host
    // another thread's active session on the same connection.
    const threadSuffix = `:thread:${JSON.stringify([threadId, workspace])}`
    const scopedPoolKey = definition.poolScope === 'thread' && !basePoolKey.endsWith(threadSuffix)
      ? `${basePoolKey}${threadSuffix}` : basePoolKey
    const rootScope = ctx.workspaceRoots.extras.length ? `:roots:${ctx.workspaceRoots.identity}` : ''
    const poolKey = `${scopedPoolKey}:executable:${acpLaunchIdentity(command, definition, permissionModeId)}${rootScope}`
    await this.pool.retireIdlePrefix?.(`${scopedPoolKey}:executable:`, poolKey)
    const acquired = harnessTurnTiming(threadId, turnId).acquiring()
    const lease = await acquireAcpConnection(this.deps, this.pool, this.host, this.sessions, {
      poolKey,
      permissionModeId,
      definition,
      command: this.deps.readiness?.commandForTurn(threadId, turnId),
      validateLaunch: () => this.deps.readiness?.validateTurn(threadId, turnId, signal) ?? Promise.resolve(),
      credentialEnv,
      identity: ctx.sessionCredentialIdentity ?? credentialIdentity,
      workspace,
      signal
    }).catch(async (error) => {
      // A user abort is not a harness defect; everything else observed at
      // launch outweighs any earlier probe verdict.
      if (!signal.aborted && !(error instanceof AcpError && error.code === 'request_aborted')) {
        this.deps.onLaunchFailure?.(
          definition.id,
          error instanceof Error ? error.message : String(error)
        )
      }
      if (signal.aborted) await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
      else await failAcpTurnFromError(this.deps.turns, threadId, turnId, error, true, definition.id)
      return undefined
    })
    if (!lease) return signal.aborted ? 'aborted' : 'failed'
    // Own the lease from acquisition, including all fallible preflight work.
    // Register each disposer as soon as the corresponding resource exists.
    const cleanup: Array<() => void | Promise<void>> = []
    try {
      acquired(lease.poolState)
      return await this.runLeasedTurn(threadId, turnId, signal, ctx, guidance, lease, fn => cleanup.push(fn))
    } finally {
      try {
        for (const dispose of cleanup.reverse()) {
          try { await dispose() } catch {
            this.deps.debug?.({ direction: 'note', summary: 'ACP turn resource cleanup failed' })
          }
        }
      } finally { lease.release() }
    }
  }

  private async runLeasedTurn(
    threadId: string, turnId: string, signal: AbortSignal, ctx: SessionTurnContext,
    guidance: AcpLiveSteering | undefined, lease: AcpConnectionLease,
    defer: (cleanup: () => void | Promise<void>) => void
  ): Promise<TurnRunOutcome> {
    const {
      thread,
      turn,
      userItem,
      definition,
      workspace,
      instructionBlocks,
      turnDynamicContext,
      goalContextKeyForHistory,
      model,
      actingModelRoute,
      permissionModeId,
      approvalPolicy,
      sandboxMode,
      approvalReviewer,
      credentialIdentity,
      credentialMode,
      secretEnv,
      limits,
      intent,
      redactedRequestValues
    } = ctx
    const { items } = ctx
    const conn = lease.connection
    const host = this.host.forConnection(conn)
    defer(() => this.deps.kunToolsMcp?.revokeTurn(turnId))
    const subagentSource = acpSubagentSource(definition.id)
    const openCodeDbPath = (): string | undefined =>
      openCodeDatabasePath(definition.id, { ...process.env, ...definition.launch?.env })
    const childSessionDb = openCodeDbPath()
    const devinSessionDb = devinSessionDatabasePath(definition.id, { ...process.env, ...definition.launch?.env })
    const subagents = maybeExternalSubagentRouting(this.deps)
    const mapper = new AcpEventMapper({
      ...(subagentSource ? { subagents: { source: subagentSource, mirrorSteps: Boolean(childSessionDb),
        projectedSteps: subagentSource === 'opencode2' && Boolean(subagents) } } : {}),
      threadId,
      turnId,
      harnessId: definition.id,
      ...(definition.acpPermission?.configOptionId ? { permissionOptionId: definition.acpPermission.configOptionId } : {}),
      model: ctx.wireModel ?? model ?? 'default',
      nextId: (prefix) => this.deps.ids.next(prefix),
      nowIso: this.deps.nowIso,
      debug: this.deps.debug
    })
    const emitter = new AcpDraftEmitter(
      { turns: this.deps.turns, events: this.deps.events, subagents },
      threadId,
      turnId,
      // Only a kun-gateway route is metered call by call by the loopback gateway; a
      // native login (which may carry its own API key in the environment) reports its own usage.
      { gatewayMetered: credentialMode === 'kun-gateway', coalesceDeltas: true }
    )
    const timing = harnessTurnTiming(threadId, turnId)
    let emitQueue: Promise<void> = Promise.resolve()
    let acceptEvidence = true
    defer(() => { acceptEvidence = false; emitter.dispose() })
    let streamError: AcpError | undefined
    let rejectStream!: (error: AcpError) => void
    const streamFailure = new Promise<never>((_resolve, reject) => { rejectStream = reject })
    // Setup may emit notifications before the prompt wait is attached.
    void streamFailure.catch(() => undefined)
    const failStream = (error: unknown): void => {
      if (streamError) return
      streamError = error instanceof AcpError ? error : new AcpError('harness_protocol_error', String(error))
      rejectStream(streamError)
    }
    let activeSession: AcpSessionHandle | undefined
    const sink = (update: SessionUpdate | { sessionUpdate: string }): void => {
      if (streamError) return
      // Record target model window only after ensureSession/applyConfigOptions confirms the model switch.
      if (activeSession) observeAcpUsageWindow(this.sessions, definition.id, ctx.wireModel ?? model, update as { sessionUpdate: string; size?: number }, activeSession)
      let drafts
      try {
        drafts = mapper.apply(update)
      } catch (error) {
        failStream(error)
        return
      }
      timing.observe(drafts)
      // A mirror of Agent controls or plan never fails the turn; everything else does.
      emitQueue = emitQueue.then(() => emitTolerantSessionState(drafts, (draft) => emitter.emit(draft), (error, kind) =>
        this.deps.debug?.({ direction: 'note', summary: `${kind} dropped: ${String(error).slice(0, 300)}` }))).catch(failStream)
    }

    let kunToolsServers: import('./acp-schema.js').McpServer[] = []
    const sessionMcpServers = (sessionKey: string) => {
      kunToolsServers = this.deps.kunToolsMcp?.servers({
        workspaceRoots: ctx.workspaceRoots,
        sessionKey,
        threadId,
        turnId,
        harnessId: definition.id,
        credentialIdentity,
        mcpCapabilities: conn.initResult?.agentCapabilities?.mcpCapabilities as
          | AcpMcpCapabilities
          | undefined
      }) ?? []
      return kunToolsServers
    }
    let promptPhase = false
    try {
      await this.deps.readiness?.validateTurn(threadId, turnId, signal)
      signal.throwIfAborted()
      const session = await this.sessions.ensureSession(
        {
          threadId,
          turnId,
          workspacePath: workspace,
          additionalDirectories: ctx.workspaceRoots.extras,
          harnessId: definition.id,
          credentialMode,
          model: ctx.wireModel ?? model,
          ...acpPermissionSelection(definition, permissionModeId, this.deps.harnessDefaults?.(definition.id)?.permissionMode),
          ...(ctx.nativeAgentId ? { nativeAgentId: ctx.nativeAgentId } : {}),
          acpPermission: definition.acpPermission,
          reasoningEffort: turn.reasoningEffort,
          ...(turn.harnessSettings ? { harnessSettings: turn.harnessSettings } : {}),
          sessionMcpServers,
          recordContinuationEvent: (event) => this.deps.events.record(event),
          items,
          loadLatestContextSnapshot: () =>
            this.deps.sessionStore.loadLatestContextSnapshot?.(threadId, Number.MAX_SAFE_INTEGER) ?? Promise.resolve(null),
          validateLaunch: async () => {
            await this.deps.readiness?.validateTurn(threadId, turnId, signal)
            signal.throwIfAborted()
          }
        },
        conn,
        sink
      )
      defer(() => session.detach())
      activeSession = session
      if (definition.id === 'antigravity' || definition.id === 'devin') {
        emitter.outputLocator = { harnessId: definition.id, sessionId: session.sessionId }
      }
      // V1 and CodeMaker do not project child-session updates onto ACP.
      const childSessions = childSessionDb && mapper.subagents ? startOpenCodeChildSessions({
        dbPath: childSessionDb, acpSessionId: session.sessionId, tracker: mapper.subagents,
        emit: (drafts) => { emitQueue = emitQueue.then(() => emitter.emitAll(drafts)).catch(failStream) },
        debug: (summary) => this.deps.debug?.({ direction: 'note', summary })
      }) : undefined
      if (childSessions) defer(() => childSessions.stop())
      // Protocol errors on this session's traffic fail the turn.
      const unsubscribeSessionErrors = conn.subscribeSession(session.sessionId, {
        onUpdate: () => undefined,
        onError: failStream
      })

      defer(unsubscribeSessionErrors)
      const preparation = session.preparation
      const turnHandoff = session.replayedHistory || session.preparation.parkedDelta
        ? resolveTurnHandoff({
            enabled: this.deps.deterministicHandoff !== false,
            preparation,
            items,
            currentTurnId: turnId,
            ownerThreadId: threadId,
            workspacePath: workspace,
            taskWorkspaces: this.deps.taskWorkspaces,
            harnessName: definition.displayName
          })
        : undefined
      await recordAcpHandoff(
        this.deps.events,
        { threadId, turnId, harnessId: definition.id },
        turnHandoff,
        session
      )
      await recordAcpDelegatedRuntime(this.deps.events, {
        threadId,
        turnId,
        harnessId: definition.id,
        preparation,
        initResult: conn.initResult,
        declaredCapabilities: definition.capabilities,
        liveSteering: acpLiveSteeringEnabled(definition.id),
        session: {
          configOptions: session.configOptions,
          modes: session.modes,
          sawAvailableCommands: session.sawAvailableCommands,
          sawUsageTelemetry: session.sawUsageTelemetry,
          hasNativeCompact: hasAcpNativeCommand(session.availableCommands, 'compact'),
          kunToolsDescriptor: kunToolsDescriptorOf(kunToolsServers)
        },
        sandbox: definition.capabilities.facts?.sandbox ?? 'native'
      })
      // Workspace-local Agents, commands, and settings only appear in a real
      // session; refresh the composer controls and native model catalog.
      const nativeDefaultCatalog = credentialMode === 'native-login' && (!actingModelRoute.providerId || actingModelRoute.providerId === 'default')
      if (nativeDefaultCatalog) {
        try { this.deps.onNativeSession?.(definition, session) } catch { /* The catalog is advisory. */ }
      }
      const initialSessionState = initialAcpSessionStateDraft({ threadId, turnId, definition, session, nativeDefaultCatalog })
      if (initialSessionState) await emitter.emitAll([initialSessionState]).catch(() => undefined)

      const imageCapable =
        conn.initResult?.agentCapabilities?.promptCapabilities?.image === true
      const userInput = await resolveSessionUserInput({
        userItem, pending: preparation.pendingUserMessages,
        attachmentStore: this.deps.attachmentStore, threadId, workspace, imageCapable
      })
      const approveCore = makeDelegatedAwaitApproval(
        {
          approvalGate: this.deps.approvalGate,
          approvalReview: this.deps.approvalReview,
          events: this.deps.events
        },
        {
          approvalPolicy: approvalPolicy ?? 'on-request',
          sandboxMode,
          approvalReviewer,
          actingModelRoute,
          reviewSource: { harnessId: definition.id, credentialMode },
          intent,
          signal
        }
      )
      const elicit = acpElicitForTurn(this.deps, thread, turn, signal, definition.id)
      // RPC requests are dispatched independently of session/update. Drain the
      // explanation first, without holding up the stream for the user's decision.
      const beforeInteraction = async (): Promise<boolean> => {
        await emitQueue
        await emitter.flush().catch(failStream)
        return acceptEvidence && !signal.aborted && !streamError
      }
      const context: AcpClientContext = {
        sessionId: session.sessionId,
        threadId,
        turnId,
        workspace,
        readRoots: this.deps.allowedReadPaths ? await resolveAcpRoots([workspace], this.deps.allowedReadPaths) : ctx.workspaceRoots.roots,
        writeRoots: this.deps.enforceReadOnly || sandboxMode === 'read-only' ? []
          : this.deps.allowedWritePaths ? await resolveAcpRoots([workspace], this.deps.allowedWritePaths) : ctx.workspaceRoots.roots,
        approve: async approval => await beforeInteraction() ? approveCore(approval) : 'deny',
        ensureCheckpoint: acpCheckpointGate(
          this.deps,
          threadId,
          turnId,
          turn,
          signal
        ),
        recordChange: (item) => this.deps.turns.applyItem(threadId, item),
        onReadFile: (path, content) => {
          if (!acceptEvidence || signal.aborted || streamError) return
          const drafts = mapper.recordFileRead(path, content)
          emitQueue = emitQueue.then(() => emitter.emitAll(drafts)).catch(failStream)
        },
        onTerminalUpdate: (snapshot) => {
          if (!acceptEvidence || signal.aborted || streamError) return
          const drafts = mapper.recordTerminal(snapshot)
          emitQueue = emitQueue.then(() => emitter.emitAll(drafts)).catch(failStream)
        },
        elicit: elicit ? async input => await beforeInteraction() ? elicit(input) : { action: 'decline' } : undefined,
        terminalEnv: acpChildEnv(this.deps, definition, ctx.credentialEnv, secretEnv),
        signal,
        nextId: (prefix) => this.deps.ids.next(prefix)
      }
      this.host.registerContext(context, conn)
      defer(() => host.turnEnded(turnId))
      defer(() => host.unregisterContext(session.sessionId))

      let delivery: ReturnType<typeof acpDesignDelivery>
      const designBridge = this.deps.designDelivery?.bridge
      const toolBridge = this.deps.kunToolBridge ?? designBridge
      let trace: AcpTrace | undefined
      const promptController = new AbortController()
      let promptSettled = false
      let companions: AcpTurnCompanions | undefined
      let cancelTimer: ReturnType<typeof setTimeout> | undefined
      const onAbort = (): void => {
        host.cancelPendingPermissions(session.sessionId)
        conn.rpc.notify(ACP_AGENT_METHODS.sessionCancel, {
          sessionId: session.sessionId
        })
        cancelTimer = setTimeout(() => {
          // A shared process cannot close until its other sessions finish.
          // Settle this turn independently instead of waiting for that close.
          if (!promptSettled) failStream(new AcpError('request_aborted', 'ACP agent did not acknowledge cancellation'))
        }, this.deps.cancelSettleMs ?? ACP_CANCEL_SETTLE_MS)
        cancelTimer.unref?.()
      }
      defer(() => { if (!delivery || toolBridge !== designBridge) toolBridge?.releaseTurn(threadId, turnId) })
      defer(() => delivery?.close())
      defer(() => companions?.stop())
      defer(() => {
        acceptEvidence = false
        if (cancelTimer) clearTimeout(cancelTimer)
        signal.removeEventListener('abort', onAbort)
      })
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })

      promptPhase = true
      try {
        const historyTranscript = session.replayedHistory && !turnHandoff
          ? buildHistoryTranscript(items, turnId, DEFAULT_SDK_HISTORY_TRANSCRIPT_MAX_BYTES)
          : undefined
        const hasHandoffOrTranscript = Boolean(turnHandoff?.brief.text?.trim() || historyTranscript?.trim())
        if (!preparation.resumed && hasHandoffOrTranscript && hasAcpNativeCommand(session.availableCommands, 'compact') &&
          isPureCompactSlashCommand({ ...userInput, hasPendingUserMessages: Boolean(preparation.pendingUserMessages?.length) })) {
          promptSettled = true
          return await completeFreshAcpCompact({ threadId, turnId, itemId: this.deps.ids.next('item'), createdAt: this.deps.nowIso?.(), emitter, turns: this.deps.turns })
        }
        const bareNativeCommand = isBareAcpNativeSlashCommand({
          ...userInput, availableCommands: session.availableCommands, hasHandoffOrTranscript,
          hasPendingUserMessages: Boolean(preparation.pendingUserMessages?.length)
        })
        delivery = bareNativeCommand ? undefined : acpDesignDelivery(this.deps.designDelivery, thread, turn, kunToolsServers.length > 0, items, definition.id)
        // Preserve the synchronized digest on bare slash commands so pending Kun instruction updates still land on the next ordinary turn.
        const prompt = bareNativeCommand
          ? ((preparation.instructionDigest = preparation.synchronizedInstructionDigest), [{ type: 'text', text: userInput.userText.trim() }])
          : await (async () => {
              const designInstruction = await delivery?.instructions(userItem.text)
              const clientSurface = resolveTurnClientSurface(turn)
              const kunToolsInstruction = kunToolsServers.length > 0
                ? buildKunToolsMcpInstruction(kunToolsServers[0]!.name, clientSurface, {
                    fastContext: await isFastContextAdvertisedForTurn(toolBridge, { threadId, turnId, harnessId: definition.id, actingModelRoute })
                  })
                : undefined
              return buildAcpPromptBlocks({
                handoffBrief: turnHandoff?.brief.text, historyTranscript,
                instructionBlocks: sessionInstructions(preparation, [
                  ...instructionBlocks, buildClientSurfaceInstruction(clientSurface),
                  ...(kunToolsInstruction ? [kunToolsInstruction] : []),
                  ...providerModuleFor(definition)?.acp?.turnInstructions ?? []
                ], false, designInstruction ? [...turnDynamicContext.instructions, designInstruction] : turnDynamicContext.instructions),
                ...userInput, imageCapable, workspacePath: workspace
              })
            })()
        trace = await startAcpTrace(this.deps.debugSink, {
          threadId,
          turnId,
          harnessId: definition.id,
          model: model ?? 'default',
          prompt,
          redactedRequestValues,
          phase: delegatedPhase(preparation),
          preparationReason: preparation.rebaseReason
        })
        await this.deps.readiness?.validateTurn(threadId, turnId, signal)
        signal.throwIfAborted()
        if (streamError) throw streamError
        const sessionUsage = await beginAcpSessionUsage(definition.id, {
          sessionId: session.sessionId, workspace, env: { ...process.env, ...definition.launch?.env }
        })
        const promptDeadline = Date.now() + limits.maxWallTimeMs
        const continuePendingTools = providerModuleFor(definition)?.acp?.continuePendingTools === true
        const beforeFollowUp = (): Promise<void> => {
          // The previous prompt settled; its answer gets its own item.
          const drafts = mapper.closeSegment()
          timing.requestStarted()
          emitQueue = emitQueue.then(() => emitter.emitAll(drafts)).catch(failStream)
          return emitQueue
        }
        const exchange = createAcpPromptExchange({
          sessionId: session.sessionId, harnessId: definition.id, prompt, deadlineMs: promptDeadline,
          signal, requestSignal: promptController.signal, streamFailure, continuePendingTools, rpc: conn.rpc, mapper, emitter, timing,
          queued: () => emitQueue.then(() => emitter.flush()), assertLive: () => { if (streamError) throw streamError },
          onIncomplete: failStream, beforeCorrection: beforeFollowUp,
          settle: async (main) => {
            await emitQueue
            await emitter.flush()
            return companions?.afterPrompt({
              followUp: !signal.aborted && main.stopReason !== 'cancelled' && main.stopReason !== 'refusal'
            })
          },
          onPromptUsage: (usage) => companions?.rememberPromptUsage(usage),
          correction: (stopReason, timeLeft) => delivery?.correction(stopReason, timeLeft)
        })
        const openCodeDb = childSessionDb ?? openCodeDbPath()
        const openCodeErrorBaseline = snapshotOpenCodeMessageBaseline(openCodeDb, session.sessionId)
        companions = startAcpTurnCompanions({
          harnessId: definition.id, threadId, turnId, model: model ?? 'default', acpSessionId: session.sessionId,
          ...(openCodeDb ? { sessionDbPath: openCodeDb } : {}),
          ...(devinSessionDb ? { devinSessionDbPath: devinSessionDb } : {}),
          gatewayMetered: credentialMode === 'kun-gateway', ...(guidance ? { guidance } : {}),
          emitLive: (drafts) => {
            mapper.observedFacts.sawUsageTokens = true
            timing.observe(drafts)
            emitQueue = emitQueue.then(() => emitter.emitAll(drafts)).catch(failStream)
          },
          applyPromptResult: usage => mapper.applyPromptResult(usage),
          sendGuidance: async (entries) => {
            const guidanceDocuments = await resolveAcpDocuments(
              this.deps.attachmentStore, threadId, workspace,
              entries.flatMap((entry) => entry.attachmentIds ?? []),
              { imageCapable }
            )
            // An admitted change of deliverable takes precedence over the initial request.
            const guidanceText = entries.map((entry) => entry.text).join('\n\n')
            const designGuidance = await delivery?.instructions(guidanceText)
            return exchange.send(buildAcpPromptBlocks({
              instructionBlocks: designGuidance ? [designGuidance] : [], userText: guidanceText,
              images: await resolveAcpImages(this.deps.attachmentStore, threadId, workspace,
                entries.flatMap((entry) => entry.attachmentIds ?? []), imageCapable),
              attachmentPaths: [], imageCapable, fileReferences: [], workspacePath: workspace,
              documents: guidanceDocuments.documents, unreadableDocuments: guidanceDocuments.unreadable
            }))
          },
          beforeFollowUp,
          canFollowUp: () => !signal.aborted && !streamError,
          debug: (summary) => this.deps.debug?.({ direction: 'note', summary })
        })
        timing.requestStarted()
        // Native pending tools and admitted steering settle inside this run;
        // only then may the design gate send its single correction.
        const promptResult = await Promise.race([exchange.run(), streamFailure])
        promptSettled = true
        host.terminals.flushForTurn(turnId)
        acceptEvidence = false
        await childSessions?.stop()
        await emitQueue
        const resultDrafts = companions.settleUsage()
        timing.observe(resultDrafts)
        await emitter.emitAll(resultDrafts)
        await emitter.emitAll(await collectAcpSessionUsage(sessionUsage, mapper.observedFacts, { threadId, turnId, harnessId: definition.id, ...(model ? { model } : {}) }))
        await emitter.emitAll(mapper.flush())
        await emitter.flush()
        if (streamError) throw streamError
        if (!signal.aborted && promptResult.stopReason !== 'cancelled' && promptResult.stopReason !== 'refusal') {
          // OpenCode-family ACP servers (including DevEco Code) swallow in-loop
          // assistant errors into SQLite and still return `stopReason: "end_turn"`.
          // Surface the error and evict the pooled process so stale in-memory
          // state (e.g. cached agreement review status) cannot wedge later turns.
          const silentError = readOpenCodeSilentError(openCodeDb ?? openCodeDbPath(), session.sessionId, openCodeErrorBaseline)
          if (silentError) {
            lease.markUnhealthy()
            throw new AcpError('agent_error', silentError.message, {
              data: { source: 'opencode_session_error', name: silentError.name, messageId: silentError.messageId }
            })
          }
          delivery?.assertPublished()
        }
        await commitAcpSession(
          this.sessions,
          this.deps.sessionStore,
          session,
          goalContextKeyForHistory,
          threadId,
          turnId,
          turnHandoff
        )
        if (promptResult.stopReason === 'cancelled' || signal.aborted) {
          await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
          return 'aborted'
        }
        if (promptResult.stopReason === 'refusal') {
          return failAcpTurn(
            this.deps.turns,
            threadId,
            turnId,
            'The harness refused this turn',
            'harness_refusal'
          )
        }
        await finishAcpTrace(trace, { kind: 'completed', text: '' })
        trace = undefined
        const suspension = await this.deps.turns.suspendGraphLeadTurn?.({
          threadId,
          turnId
        })
        const outcome: TurnRunOutcome =
          suspension === 'suspended' || suspension === 'suspended_pending_supervision'
            ? suspension
            : 'completed'
        if (outcome === 'completed') {
          await this.deps.turns.finishTurn({ threadId, turnId, status: 'completed' })
        }
        return outcome
      } catch (error) {
        promptSettled = true
        host.terminals.flushForTurn(turnId)
        acceptEvidence = false
        // Drop all pending prompt waits for this turn, not the sibling RPCs.
        promptController.abort()
        if (streamError || (error instanceof AcpError && error.code === 'request_timeout')) {
          if (!signal.aborted) conn.rpc.notify(ACP_AGENT_METHODS.sessionCancel, { sessionId: session.sessionId })
          lease.markUnhealthy()
        }
        await childSessions?.stop().catch(() => undefined)
        await emitQueue.catch(() => undefined)
        if (companions) await emitter.emitAll(await companions.abandon()).catch(() => undefined)
        await emitter.emitAll(mapper.flush()).catch(() => undefined)
        await emitter.flush().catch(() => undefined)
        await finishAcpTrace(trace, { kind: 'error', error })
        trace = undefined
        if (
          signal.aborted ||
          (error instanceof AcpError && error.code === 'request_aborted')
        ) {
          await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
          return 'aborted'
        }
        await commitAcpSession(
          this.sessions,
          this.deps.sessionStore,
          session,
          goalContextKeyForHistory,
          threadId,
          turnId,
          turnHandoff
        )
        await failAcpTurnFromError(this.deps.turns, threadId, turnId, error, false, definition.id)
        return 'failed'
      }
    } catch (error) {
      // Prompt errors already have a terminal-state/commit path. Never
      // convert a failed terminal write into a second finish attempt.
      if (promptPhase) throw error
      if (signal.aborted) {
        await this.deps.turns.finishTurn({ threadId, turnId, status: 'aborted' })
        return 'aborted'
      }
      await failAcpTurnFromError(this.deps.turns, threadId, turnId, error, true, definition.id)
      return 'failed'
    }
  }

}
