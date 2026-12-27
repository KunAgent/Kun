import { dispatchGuidanceForTools } from '../../ade/dispatch-guidance.js'
import { hasWorkbenchCapabilityConstraints } from '../../contracts/thread-workbench-origin.js'
import { retainFrozenHarnessAliases } from '../../harness/gateway-alias-binding.js'
import { observeHarnessAliasRoute } from '../../harness/gateway-alias-route-observer.js'
/**
 * Binds the decoupled {@link AgentSdkRuntime} to kun's real runtime services.
 * This is the only place that touches the SDK package and kun's concrete stores,
 * keeping the orchestration (and its tests) free of both.
 */
import { historyReferenceInstructions } from '../../prompt/history-reference-context.js'
import {
  AgentSdkCredentialUnavailableError,
  AgentSdkGatewayUnavailableError,
  agentSdkCapabilities,
  type SdkRuntimeDeps,
  type SdkTurnContext
} from './agent-sdk-runtime.js'
import { normalizeClaudeOAuthToken, resolveSdkModel, type SdkGatewayEnv } from './sdk-options-builder.js'
import { parseGatewayModelId } from '../../harness/gateway-model-id.js'
import { resolveAgentSdkGatewayEnv } from './agent-sdk-gateway.js'
import { subscriptionBillingKind } from '../../shared/subscription-billing.js'
import type { TurnService } from '../../services/turn-service.js'
import { DEFAULT_APPROVAL_REVIEWER } from '../../contracts/policy.js'
import { resolveMemoryTurnContext } from '../../memory/memory-turn-context.js'
import { memoryInjectionMetadata } from '../../loop/model-step-preparation-memory.js'
import { recordRetrieved } from '../../memory/memory-retrieval-feedback.js'
import {
  PLAN_MODE_INSTRUCTION,
  todoContinuationInstruction
} from '../../loop/agent-loop.js'
import {
  filterGoalContextsForGoalKey,
  goalContextKey
} from '../../loop/continuation-instructions.js'
import {
  blenderInstructions,
  DESIGN_MODE_INSTRUCTION,
  SVG_ARTIFACT_MODE_INSTRUCTION
} from '../../loop/design-mode.js'
import type { ActingTurnModelRoute } from '../../contracts/turns.js'
import { goalContextTexts } from '../../contracts/items.js'
import {
  buildHistoryTranscript,
  DEFAULT_SDK_HISTORY_TRANSCRIPT_MAX_BYTES
} from './sdk-context-assembler.js'
import { resolveTurnHandoff, type TurnHandoff } from '../../handoff/turn-handoff.js'
import { userMessageTextWithComposerContexts } from '../../domain/composer-context.js'
import { mkdir } from 'node:fs/promises'
import { FAST_CONTEXT_TOOL_NAME } from '../../adapters/tool/fast-context-tool-provider.js'
import {
  buildAdditionalWorkspacesInstruction,
  buildClientSurfaceInstruction,
  buildDelegatedFastContextInstruction
} from '../../prompt/kun-prompt-context.js'
import { projectTurnDynamicContext } from '../../prompt/turn-persona-context.js'
import {
  assertAdditionalRootsSupported,
  assertIsolatedWorkspaceRoots,
  resolveWorkspaceRoots
} from '../workspace-roots.js'
import {
  delegatedCapabilityFingerprint,
  delegatedCredentialIdentity,
  delegatedProviderStateKey,
  priorItemsForDelegatedTurn,
  type DelegatedSessionPreparation
} from '../delegated-session-binding.js'

const CLAUDE_KUN_TOOL_INSTRUCTION = [
  'Kun-managed capabilities are available through the mcp__kun__ tools.',
  'Use these tools for Kun capabilities such as the built-in editable Kun canvas (mcp__kun__mcp_kun_canvas_*), interactive widgets, MCP, extensions, skills, memory, media, GUI input, and delegation when advertised.',
  'Their execution remains governed by Kun ToolHost approval and sandbox policy.'
].join(' ')

import type { AgentSdkRuntimeFactoryDeps } from './agent-sdk-runtime-factory-contracts.js'
import type { AgentSdkFactoryContext } from './agent-sdk-runtime-factory-context.js'
import { claudeModelContextWindowFallback, shouldRebaseForShrinkingWindow } from '../shrinking-window-rebase.js'
import { isBareNativeSlashCommand, isPureCompactSlashCommand } from '../../session/native-slash-command.js'

export function createAgentSdkTurnRuntimeDeps(
  deps: AgentSdkRuntimeFactoryDeps,
  context: AgentSdkFactoryContext
): Pick<SdkRuntimeDeps, 'handlesProvider' | 'loadTurnContext'> {
  const { sessionIdsByTurn, sessionPreparationsByTurn, sessionGoalContextKeysByTurn, handoffBriefDigestsByTurn, observedModelWindows, availableCommandsByThread, skillTurnKey, nowIso, toolBridge, resolveImages } = context
  return {
    handlesProvider: (providerId) => {
      if (providerId && deps.agentSdkProviderIds.has(providerId)) return true
      if (!deps.defaultIsAgentSdk) return false
      // The runtime default is agent-sdk: claim turns that don't target a
      // specific HTTP provider (absent providerId, or one with no http config).
      return !providerId || !deps.providerConfigs[providerId]
    },

    async loadTurnContext(threadId, turnId, signal): Promise<SdkTurnContext | null> {
      if (signal?.aborted) return null
      const thread = await deps.threadStore.get(threadId)
      if (!thread) return null
      const turn = thread.turns.find((candidate) => candidate.id === turnId)
      if (!turn) return null
      let items = await deps.sessionStore.loadItems(threadId)
      const userItem = [...items]
        .reverse()
        .find((item) => item.turnId === turnId && item.kind === 'user_message')
      const userText =
        userItem && 'text' in userItem ? String((userItem as { text?: unknown }).text ?? '') : ''
      const modelUserText = userItem?.kind !== 'user_message'
        ? userText
        : userMessageTextWithComposerContexts(userItem)
      const attachmentIds =
        (userItem as { attachmentIds?: string[] } | undefined)?.attachmentIds ?? []
      const images = await resolveImages(threadId, thread.workspace, attachmentIds)
      if (!userText.trim() && images.length === 0) return null

      // Canonical roots are the one source for the SDK launch, the tool
      // sandbox and the delegated-session identity. A missing directory
      // fails closed instead of launching with a narrower scope.
      const workspaceRoots = await resolveWorkspaceRoots({
        workspace: thread.workspace,
        additionalWorkspaces: thread.additionalWorkspaces
      })
      assertAdditionalRootsSupported('agent-sdk', workspaceRoots.extras)
      assertIsolatedWorkspaceRoots(
        thread.executionUnit?.taskWorkspaceId ?? thread.taskWorkspaceId,
        workspaceRoots.extras,
        deps.taskWorkspaces
      )

      const requestedProviderId = turn?.providerId?.trim()
      const requestedRouteProviderId = (turn.credentialMode !== 'kun-gateway' && turn.actingModelRoute?.providerId?.trim()) ||
        requestedProviderId || thread.providerId?.trim()
      const explicitRouteProviderId =
        requestedRouteProviderId && requestedRouteProviderId !== 'default'
          ? requestedRouteProviderId
          : undefined
      const actingProviderId =
        explicitRouteProviderId || (deps.defaultIsAgentSdk ? 'default' : undefined)
      const requestedAccountId = turn.accountId?.trim() || (
        !requestedProviderId || requestedProviderId === thread.providerId?.trim()
          ? thread.accountId?.trim()
          : undefined
      )
      // `kun-gateway` turns address the routed provider through the loopback
      // gateway as `kun/<provider>/<model>`; the grant only authorizes those
      // routes. Provider credentials never enter the env.
      const gatewayMode = turn.credentialMode === 'kun-gateway'
      const rawModel = turn?.model || thread.model
      const gatewayAddress = gatewayMode && !turn.gatewayBinding ? parseGatewayModelId(rawModel) : null
      const admittedProviderId = turn.actingModelRoute?.providerId?.trim() || requestedRouteProviderId || 'default'
      if (gatewayAddress && gatewayAddress.providerId !== admittedProviderId) {
        throw new AgentSdkGatewayUnavailableError('the encoded model provider does not match the selected Agent profile')
      }
      const gatewayProviderId = gatewayMode && !turn.gatewayBinding
        ? gatewayAddress?.providerId ?? explicitRouteProviderId ??
          await deps.resolveDefaultProviderId?.().catch(() => undefined)
        : undefined
      const gatewayModelId = gatewayAddress?.model ?? rawModel
      const aliasActingRoute: ActingTurnModelRoute | undefined = turn.gatewayBinding ? turn.actingModelRoute ?? {
        model: rawModel, unresolvedGatewayAlias: true, requestedGatewayAlias: rawModel
      } : undefined
      let gatewayEnv: SdkGatewayEnv | undefined
      if (gatewayMode) {
        if ((!gatewayProviderId && !turn.gatewayBinding) || !gatewayModelId) {
          throw new AgentSdkGatewayUnavailableError(
            'the turn has no provider/model route to address through the gateway'
          )
        }
        // A bare model id only reaches the gateway when the resolved provider
        // actually offers it — otherwise a stale pick like `claude-sonnet-4-6`
        // would be addressed to DeepSeek and fail upstream as a 404.
        if (!gatewayAddress && !turn.gatewayBinding) {
          const offered = await deps.listProviderModels?.(gatewayProviderId!)
            .catch(() => undefined)
          if (offered && offered.length > 0 && !offered.includes(gatewayModelId)) {
            throw new AgentSdkGatewayUnavailableError(
              `model "${gatewayModelId}" is not offered by provider "${gatewayProviderId}" — ` +
                'pick a model from that provider’s gateway group or check provider settings'
            )
          }
        }
        const harnessId = turn.harnessId ?? 'claude-code'
        await deps.readiness?.validateTurn(threadId, turnId, signal ?? new AbortController().signal, {
          harnessId: 'claude-code', credentialMode: 'kun-gateway', providerId: gatewayProviderId, model: gatewayModelId,
          ...(turn.gatewayBinding ? { gatewayBinding: turn.gatewayBinding } : {})
        })
        if (turn.gatewayBinding && !deps.resolveGatewayAliases) throw new AgentSdkGatewayUnavailableError('alias resolution is unavailable')
        const aliases = turn.gatewayBinding ? retainFrozenHarnessAliases(await deps.resolveGatewayAliases!(turn.gatewayBinding), turn.gatewayAliasGrants) : undefined
        if (aliases) await deps.turns.updateTurnMetadata(threadId, turnId, { gatewayAliasGrants: aliases })
        gatewayEnv = resolveAgentSdkGatewayEnv({
          deps: {
            tokens: deps.harnessTokens,
            baseUrl: deps.harnessGatewayBaseUrl,
            roles: deps.roles,
            gateway: () => deps.harnessCatalog?.get(harnessId)?.gateway
          },
          threadId,
          harnessId,
          providerId: gatewayProviderId,
          model: gatewayModelId,
          ...(aliases ? { aliasRoutes: aliases, turnId, onResolvedRoute: observeHarnessAliasRoute(aliasActingRoute!, gatewayModelId, async (route) => {
            await deps.turns.updateTurnMetadata(threadId, turnId, { actingModelRoute: route })
          }) } : {})
        })
      }
      const selectedModel = gatewayMode
        ? gatewayModelId
        : rawModel === 'default' ? undefined : resolveSdkModel(rawModel, deps.defaultIsAgentSdk ? deps.defaultModel : undefined)
      const actingModelRoute: ActingTurnModelRoute = aliasActingRoute ?? turn.actingModelRoute ?? {
        model: selectedModel ?? 'default',
        ...(gatewayProviderId
          ? { providerId: gatewayProviderId }
          : actingProviderId
            ? { providerId: actingProviderId }
            : {}),
        ...(requestedAccountId ? { accountId: requestedAccountId } : {})
      }
      if (!turn.actingModelRoute && !turn.gatewayBinding) {
        await deps.turns.updateTurnMetadata(threadId, turnId, { actingModelRoute })
      }
      const providerId = actingModelRoute.providerId
      const accountId = actingModelRoute.accountId
      const providerCfg = explicitRouteProviderId
        ? deps.providerConfigs[explicitRouteProviderId]
        : undefined
      const billingKind = subscriptionBillingKind({
        authType: providerCfg?.authType,
        presetSource: providerCfg?.presetSource,
        providerId: actingProviderId,
        baseUrl: providerCfg?.baseUrl
      })
      const model = !gatewayMode && actingModelRoute.model === 'default' ? undefined : actingModelRoute.model
      const approvalPolicy =
        turn.approvalPolicy ?? thread.approvalPolicy ?? deps.defaultApprovalPolicy
      const sandboxMode =
        turn.sandboxMode ?? thread.sandboxMode ?? deps.defaultSandboxMode
      const approvalReviewer =
        turn.approvalReviewer ??
        thread.approvalReviewer ??
        deps.defaultApprovalReviewer ??
        DEFAULT_APPROVAL_REVIEWER
      // An explicit Claude provider owns its credential boundary. Empty means
      // ambient Claude Code login only when it has no managed credential
      // source. Managed sources are re-read for every turn so a fence written
      // by another Runtime fails closed before the SDK can use cached material.
      // Gateway turns skip this entirely — the gateway token is the credential.
      let token: string | undefined
      if (!gatewayEnv) {
        if (explicitRouteProviderId && (providerCfg?.kind !== 'agent-sdk' ||
          (accountId && providerCfg.accountId && accountId !== providerCfg.accountId))) throw new AgentSdkCredentialUnavailableError()
        // The apiKey/credentialSource fallback belongs to the single-engine
        // deployment where `default` IS the agent-sdk subscription route. On a
        // mixed runtime it holds an unrelated HTTP provider key — a harness-
        // pinned native-login turn must fall back to the CLI's ambient login
        // instead of being force-fed a token it cannot parse.
        const defaultIsSubscriptionRoute = !explicitRouteProviderId && deps.defaultIsAgentSdk
        const credentialSourceId = explicitRouteProviderId
          ? providerCfg?.credentialSourceId
          : defaultIsSubscriptionRoute
            ? deps.defaultCredentialSourceId
            : undefined
        let rawToken = explicitRouteProviderId
          ? providerCfg?.apiKey
          : defaultIsSubscriptionRoute
            ? deps.defaultToken
            : undefined
        if (credentialSourceId) {
          const accountId = providerCfg?.accountId
          const lookup = accountId === undefined
            ? deps.resolveCredentialSource?.(credentialSourceId)
            : deps.resolveCredentialSource?.(credentialSourceId, accountId)
          const resolved = await lookup?.catch(() => null)
          rawToken = resolved?.apiKey ?? ''
          if (!rawToken.trim()) throw new AgentSdkCredentialUnavailableError()
        }
        token = normalizeClaudeOAuthToken(rawToken)
      }
      // Resolve the shared turn scope (skills, plan, graph, surface) before
      // listing bridgeable tools so the SDK sees the same per-turn catalog as
      // the native Kun loop.
      const scope = await toolBridge.resolveTurnScope(threadId, turnId, {
        skillPrompt: userText,
        workspaceRoots,
        actingModelRoute
      })
      if (!scope) return null
      const { plan, graphPolicy, skillResolution, clientSurface, activeSkillIds } = scope
      if (!plan.planMode && thread.goal?.status === 'active') {
        await deps.turns.ensureGoalContext(threadId, turnId, signal)
        // Goal context is persisted by TurnService outside the public thread
        // projection. Reload canonical history before the SDK transcript and
        // delegated-session digest are assembled.
        items = await deps.sessionStore.loadItems(threadId)
      }
      if (signal?.aborted) return null
      const goalForHistory = plan.planMode
        ? undefined
        : (await deps.threadStore.get(threadId))?.goal
      const goalContextKeyForHistory = goalContextKey(goalForHistory)
      items = filterGoalContextsForGoalKey(items, goalContextKeyForHistory)
      const turnDynamicContext = projectTurnDynamicContext({
        turnId,
        persona: turn.persona,
        items
      })
      items = [...turnDynamicContext.historyItems]
      // The bridged catalog comes from the shared tool bridge host: same
      // capability snapshot, plan context, client surface, and overlap policy
      // as the native loop.
      const bridgedTools = await toolBridge.listTools(threadId, turnId, { scope })

      // A plan turn suppresses goal/todo continuation and injects the plan-mode
      // instruction telling the model to call create_plan (now advertised above).
      const planMode = plan.planMode

      const instructionResolution = deps.instructionRuntime
        ? await deps.instructionRuntime.resolveTurn({ workspace: workspaceRoots.primary })
        : undefined

      // Directives are injected on every turn — including empty-prompt
      // continuations — while reference memories stay relevance-gated. Rooms
      // keep the memory-free boundary.
      const memoryContext = await resolveMemoryTurnContext(
        thread.roomContext ? undefined : deps.memoryStore,
        { query: userText, workspace: workspaceRoots.primary }
      )
      const directiveBlocks = memoryContext.directiveBlocks
      const memoryBlocks = memoryContext.referenceBlocks
      const memoryIds = memoryContext.memories.map((memory) => memory.id)

      const todoInstruction = planMode ? null : todoContinuationInstruction(thread.todos, thread.executionTasks, bridgedTools)
      if (instructionResolution || memoryContext.memories.length > 0 || memoryContext.directives.length > 0) {
        await deps.turns.updateTurnMetadata(threadId, turnId, {
          ...memoryInjectionMetadata({
            memories: memoryContext.memories,
            directives: memoryContext.directives,
            relationContext: memoryContext.relationContext
          }),
          ...(instructionResolution ? {
            injectedInstructionSources: instructionResolution.sources,
            instructionInjectionBytes: instructionResolution.injectedBytes
          } : {})
        })
      }

      const additionalWorkspacesInstruction = buildAdditionalWorkspacesInstruction(workspaceRoots.extras)
      // planning-phase harness menu as dynamic context (not the
      // stable delegated-session prefix).
      const graphHarnessInstruction =
        graphPolicy?.phase === 'planning'
          ? await deps.graphHarnessSummary?.().catch(() => undefined)
          : undefined
      const hasFastContext = bridgedTools.some((tool) => tool.name === FAST_CONTEXT_TOOL_NAME)
      const contextInstructions = [
        ...historyReferenceInstructions(thread),
        ...dispatchGuidanceForTools(bridgedTools, thread.id),
        buildClientSurfaceInstruction(clientSurface),
        ...(additionalWorkspacesInstruction ? [additionalWorkspacesInstruction] : []),
        ...(graphPolicy ? [graphPolicy.instruction] : []),
        ...(graphHarnessInstruction ? [graphHarnessInstruction] : []),
        ...(planMode ? [PLAN_MODE_INSTRUCTION] : []),
        ...blenderInstructions(turn, planMode || !!thread.roomContext),
        ...(turn?.guiDesignArtifact?.kind === 'svg'
          ? [SVG_ARTIFACT_MODE_INSTRUCTION]
          : turn?.guiDesignMode
            ? [DESIGN_MODE_INSTRUCTION]
            : []),
        ...(instructionResolution?.instruction ? [instructionResolution.instruction] : []),
        ...(todoInstruction ? [todoInstruction] : []),
        ...directiveBlocks,
        ...memoryBlocks,
        ...turnDynamicContext.instructions,
        ...(skillResolution?.catalogInstruction ? [skillResolution.catalogInstruction] : []),
        ...(skillResolution?.instructions ?? []),
        ...(bridgedTools.length ? [CLAUDE_KUN_TOOL_INSTRUCTION] : []),
        ...(hasFastContext ? [buildDelegatedFastContextInstruction({ toolName: `mcp__kun__${FAST_CONTEXT_TOOL_NAME}` })] : [])
      ]

      let preparation: DelegatedSessionPreparation | undefined
      let claudeConfigDir: string | undefined
      if (deps.sessionCoordinator) {
        const targetWindow = observedModelWindows.get('claude-code', model) ??
          claudeModelContextWindowFallback(model) ??
          deps.contextProfile?.(model ?? 'claude-default', providerId || undefined)?.contextWindowTokens
        const rebaseForWindow = model
          ? await shouldRebaseForShrinkingWindow({
              threadId,
              providerKind: 'agent-sdk',
              providerId: providerId || 'default',
              requestedModel: model,
              targetWindow,
              store: deps.sessionCoordinator.store,
              loadLatestContextSnapshot: () =>
                deps.sessionStore.loadLatestContextSnapshot?.(threadId, Number.MAX_SAFE_INTEGER) ?? Promise.resolve(null)
            })
          : false
        preparation = await deps.sessionCoordinator.prepare({
          threadId,
          route: {
            providerKind: 'agent-sdk',
            providerId: providerId || 'default',
            credentialIdentity: gatewayEnv?.credentialIdentity ?? delegatedCredentialIdentity({
              providerId: providerId || 'default',
              accountId,
              // Gateway turns bind sessions to the route, not a provider
              // credential — the grant token never enters the identity.
              credentialSourceId: gatewayEnv ? 'kun-gateway' : providerCfg?.credentialSourceId,
              credentialSecret: token
            }),
            workspace: workspaceRoots.primary,
            // Root-set identity: adding, removing or re-pointing a directory
            // rebases the native session instead of resuming a stale grant.
            ...(workspaceRoots.extras.length
              ? { additionalWorkspaceRoots: workspaceRoots.extras }
              : {}),
            model: model ?? 'claude-default',
            // The SDK applies `model` (and per-turn `ANTHROPIC_AUTH_TOKEN`
            // gateway env) on every query, including a resumed one. Provider
            // changes still rebase via `route.providerId` and
            // `route.credentialIdentity`, while omitting `model` keeps the
            // CLI default in its own session.
            ...(model ? { modelScope: (rebaseForWindow ? 'pinned' : 'session') as 'pinned' | 'session' } : {}),
            capabilityFingerprint: delegatedCapabilityFingerprint({
              systemPrompt: deps.prefix.systemPrompt,
              threadPersona: thread.systemPrompt?.trim() || '',
              approvalPolicy,
              sandboxMode,
              approvalReviewer,
              planMode,
              allowSdkBuiltins:
                graphPolicy || thread.roomContext || hasWorkbenchCapabilityConstraints(thread.workbenchOrigin?.capabilityCeiling) || planMode || turn?.guiDesignArtifact?.kind === 'svg'
                  ? false
                  : deps.allowSdkBuiltins ?? true,
              capabilities: agentSdkCapabilities(typeof deps.turns.openDelegatedSteering === 'function'),
              tools: bridgedTools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                providerId: tool.providerId,
                providerKind: tool.providerKind
              }))
            }),
            continuationMode: 'native'
          },
          priorItems: priorItemsForDelegatedTurn(items, turnId)
        })
        if (token || gatewayEnv) {
          claudeConfigDir = deps.sessionCoordinator.store.providerStateDir(
            'agent-sdk',
            threadId,
            delegatedProviderStateKey(preparation.route)
          )
          await mkdir(claudeConfigDir, { recursive: true, mode: 0o700 })
        }
        sessionPreparationsByTurn.set(skillTurnKey(threadId, turnId), preparation)
        sessionGoalContextKeysByTurn.set(skillTurnKey(threadId, turnId), goalContextKeyForHistory)
      }

      // The deterministic handoff brief replaces the portable
      // transcript whenever the session is new/rebased or a parked session is
      // restored with a delta. Compatible native resumes send neither. The
      // closure is re-invoked after a rejected native resume to produce the
      // fresh-session full brief for the portable retry.
      const resolveHandoff = (
        prep: DelegatedSessionPreparation | undefined
      ): TurnHandoff | undefined => {
        const resolved = resolveTurnHandoff({
          enabled: Boolean(deps.sessionCoordinator) &&
            deps.deterministicHandoff !== false,
          preparation: prep,
          items,
          currentTurnId: turnId,
          ownerThreadId: threadId,
          workspacePath: thread.workspace,
          taskWorkspaces: deps.taskWorkspaces
        })
        if (resolved) {
          handoffBriefDigestsByTurn.set(
            skillTurnKey(threadId, turnId),
            resolved.brief.digest
          )
        }
        return resolved
      }
      const turnHandoff = resolveHandoff(preparation)

      // This is the portable rebase handoff. Compatible consecutive turns use
      // the official SDK resume id and do not send this transcript again.
      const historyTranscript =
        turnHandoff
          ? ''
          : buildHistoryTranscript(
              items,
              turnId,
              deps.historyTranscriptMaxBytes ?? DEFAULT_SDK_HISTORY_TRANSCRIPT_MAX_BYTES
            )

      void recordRetrieved({
        feedback: deps.memoryFeedback,
        selectedIds: memoryIds,
        threadId,
        turnId,
        occurredAt: turn.createdAt
      })
      const hasHandoffOrTranscript = Boolean(turnHandoff?.brief.text?.trim() || historyTranscript?.trim())
      let bareNativeCommand = false
      if (modelUserText.trim().startsWith('/') && !hasHandoffOrTranscript && images.length === 0) {
        let advertised = availableCommandsByThread.get(threadId)
        if (advertised === undefined && deps.sessionStore.loadLatestHarnessSessionState) {
          const persisted = await deps.sessionStore.loadLatestHarnessSessionState(threadId, Number.MAX_SAFE_INTEGER).catch(() => null)
          if (persisted?.harnessId === 'claude-code' && persisted.commands !== undefined) {
            advertised = persisted.commands
          }
        }
        const fileReferences = userItem?.kind === 'user_message' ? userItem.fileReferences : undefined
        bareNativeCommand = advertised !== undefined
          ? isBareNativeSlashCommand({
              userText: modelUserText,
              availableCommands: advertised,
              hasHandoffOrTranscript,
              images,
              fileReferences
            })
          : Boolean(preparation?.resumed) && isPureCompactSlashCommand({
              userText: modelUserText,
              images,
              fileReferences
            })
        if (bareNativeCommand && preparation) {
          preparation.instructionDigest = preparation.synchronizedInstructionDigest
        }
      }
      return {
        workspace: workspaceRoots.primary,
        additionalWorkspaces: workspaceRoots.extras,
        userText: bareNativeCommand ? modelUserText.trim() : modelUserText,
        ...(bareNativeCommand ? { preserveExactUserPrompt: true } : {}),
        threadPersona: thread.systemPrompt?.trim() || undefined,
        approvalPolicy,
        sandboxMode,
        approvalReviewer,
        actingModelRoute,
        harnessRoute: {
          harnessId: 'claude-code', credentialMode: gatewayEnv ? 'kun-gateway' : 'native-login',
          providerId: turn.gatewayBinding ? undefined : gatewayProviderId ?? actingProviderId, model: gatewayEnv?.model ?? model ?? 'default',
          ...(turn.gatewayBinding ? { gatewayBinding: turn.gatewayBinding } : {})
        },
        planMode,
        allowSdkBuiltins:
          graphPolicy || thread.roomContext || hasWorkbenchCapabilityConstraints(thread.workbenchOrigin?.capabilityCeiling) || planMode || turn?.guiDesignArtifact?.kind === 'svg'
            ? false
            : deps.allowSdkBuiltins ?? true,
        ...(graphPolicy || thread.roomContext || hasWorkbenchCapabilityConstraints(thread.workbenchOrigin?.capabilityCeiling) ? { bridgeKunBuiltinOverlaps: true } : {}),
        ...(graphPolicy ? { graphPhase: graphPolicy.phase } : {}),
        ...(turn?.guiDesignArtifact?.kind === 'svg' ? { requireSvgCompletion: true } : {}),
        // Claude Code only accepts Anthropic models; coerce a thread's non-Claude
        // model (e.g. an old deepseek thread now routed to the subscription) to
        // the runtime default so the turn doesn't fail "model may not exist".
        // Gateway turns send the `kun/<provider>/<model>` address instead.
        model: gatewayEnv?.model ?? model,
        ...(billingKind ? { billingKind } : {}),
        ...(turn?.reasoningEffort ? { reasoningEffort: turn.reasoningEffort } : {}),
        ...(preparation?.nativeSessionId
          ? { resumeSessionId: preparation.nativeSessionId }
          : {}),
        ...(claudeConfigDir ? { claudeConfigDir } : {}),
        ...(preparation ? { sessionPreparation: preparation } : {}),
        ...(deps.contextProfile
          ? { contextProfile: deps.contextProfile(model ?? 'claude-default', providerId) }
          : {}),
        oauthToken: token || undefined,
        ...(gatewayEnv ? { gateway: gatewayEnv } : {}),
        ...(images.length ? { images } : {}),
        bridgeableTools: bridgedTools,
        ...([...goalContextTexts(items), ...turnDynamicContext.privateValues, ...(gatewayEnv ? [gatewayEnv.token] : [])].length
          ? {
              redactedRequestValues: [
                ...goalContextTexts(items),
                ...turnDynamicContext.privateValues,
                ...(gatewayEnv ? [gatewayEnv.token] : [])
              ]
            }
          : {}),
        resolveHandoff,
        ...(turnHandoff
          ? { handoffBrief: turnHandoff.brief.text, handoffEvent: turnHandoff.event }
          : historyTranscript
            ? { historyTranscript }
            : {}),
        ...(contextInstructions.length ? { contextInstructions } : {}),
        turnLocalInstructions: turnDynamicContext.instructions,
        ...(activeSkillIds.length ? { activeSkillIds: [...activeSkillIds] } : {})
      }
    },
  }
}
