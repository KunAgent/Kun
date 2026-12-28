/**
 * Transport-independent host for Kun tools bridged into delegated harnesses.
 * The Agent SDK MCP adapter, the Cursor SDK custom-tools
 * adapter, and the Kun Tools MCP server all describe the same turn-scoped
 * catalog and run calls through the same boundary; only their request/result
 * wire formats differ. This module owns the shared semantics so each adapter
 * keeps only format conversion:
 *
 * - `resolveTurnScope` snapshots the turn's policy/plan/graph/surface/skill
 *   state once so prompt assembly and the tool listing stay consistent.
 * - `listTools` reproduces the native listing pipeline: plan/guiPlan context,
 *   SVG-artifact scoping, delegated-graph phase gating, room policy, client
 *   surface filtering, skill-gated advertisement, and overlap exclusion.
 * - `execute` runs every call through the real ToolHost — never a capability-
 *   registry bypass — under the scope's captured policy/route snapshot, while
 *   liveness, graph phase, plan context, skills, and canvas receipts re-resolve
 *   from the latest thread record.
 *
 * Overlap exclusion defaults to `DEFAULT_OVERLAP_TOOL_NAMES` and is suppressed
 * (empty set) for graph, room, plan, and harness-builtin-disabled scopes where
 * Kun tools are the only sanctioned path. A caller may pin a different overlap
 * set via `opts.overlap` (Cursor keeps its native read/write/bash priority).
 */
import type {
  CapabilityRegistry,
  CapabilityToolSpec
} from '../adapters/tool/capability-registry.js'
import type { SessionStore } from '../ports/session-store.js'
import { callAllowed, policyTools, turnExecutionPolicy } from '../loop/turn-execution-policy.js'
import { usesDelegationGuard } from '../shared/ultra-routing.js'
import type { ThreadStore } from '../ports/thread-store.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { TurnService } from '../services/turn-service.js'
import type { RuntimeEventRecorder } from '../services/runtime-event-recorder.js'
import type {
  GuiPlanContext,
  ToolHost,
  ToolHostContext
} from '../ports/tool-host.js'
import { resolveWorkspaceRoots, type WorkspaceRootSet } from '../runtime/workspace-roots.js'
import { createBridgedFastContextTracker } from './kun-tool-bridge-fast-context.js'
import type { UserInputGate } from '../ports/user-input-gate.js'
import type { ApprovalGate } from '../ports/approval-gate.js'
import type { ApprovalReviewPort } from '../ports/approval-review.js'
import type { SkillRuntime, SkillTurnResolution } from '../skills/skill-runtime.js'
import type { ActingTurnModelRoute, TurnClientSurface } from '../contracts/turns.js'
import {
  DEFAULT_APPROVAL_REVIEWER,
  DEFAULT_SANDBOX_MODE,
  type ApprovalPolicy,
  type ApprovalReviewer,
  type SandboxMode
} from '../contracts/policy.js'
import type { CanvasReceiptRegistry } from '../services/canvas-receipt-registry.js'
import { isPendingReceiptOutput } from '../services/canvas-receipt-registry.js'
import { stashSdkToolResultMeta } from '../runtime/agent-sdk/sdk-tool-result-meta.js'
import { isStalePlanContext } from '../loop/agent-loop.js'
import { SVG_ARTIFACT_ALLOWED_TOOL_NAMES } from '../loop/design-mode.js'
import { applyRoomToolPolicy, mergeRoomDeniedIds } from '../loop/room-turn-policy.js'
import { hasWorkbenchCapabilityConstraints } from '../contracts/thread-workbench-origin.js'
import { resolveTurnClientSurface } from '../loop/turn-context-resolver.js'
import { needsExecutionTaskTools } from '../loop/execution-task-policy.js'
import {
  delegatedGraphAllowedToolNames,
  delegatedGraphTurnPolicy,
  intersectDelegatedToolNames,
  type DelegatedGraphTurnPolicy
} from '../runtime/delegated-graph-turn-policy.js'
import { makeDelegatedAwaitApproval } from '../ade/delegated-approval.js'
import { makeKunAwaitUserInput } from './kun-tool-user-input.js'
import {
  selectBridgeableTools,
  type BridgeableTool,
  type KunToolResult
} from '../runtime/agent-sdk/sdk-tool-bridge.js'

export type { BridgeableTool, KunToolResult }
export { waitForGate } from './kun-tool-user-input.js'

/**
 * A catalog spec coming out of the capability registry — carries the required
 * provider identity the Cursor adapter forwards back to ToolHost.execute.
 */
export type BridgedCatalogTool = Pick<
  CapabilityToolSpec,
  'name' | 'description' | 'inputSchema' | 'toolKind' | 'providerId' | 'providerKind'
>

/**
 * Resolve the plan-tool context for a turn. A non-stale GUI plan (the SDD
 * plan-mode flow) must stay visible so `create_plan` is both advertised and
 * executable; the dedicated SVG-artifact turn suppresses plan mode upstream.
 */
export function resolveTurnPlanContext(
  thread: ThreadRecord,
  turnId: string
): { planMode: boolean; guiPlan?: GuiPlanContext } {
  const turn = thread.turns.find((entry) => entry.id === turnId)
  const candidate = turn?.guiPlan ? ({ ...turn.guiPlan, turnId } as GuiPlanContext) : undefined
  const guiPlan = candidate && !isStalePlanContext(candidate, thread.workspace) ? candidate : undefined
  const planMode = (turn?.mode ?? thread.mode) === 'plan' || Boolean(guiPlan)
  return { planMode, ...(guiPlan ? { guiPlan } : {}) }
}

/** Static capability envelope applied to every context the host builds. */
export type KunToolContextBoundary = Pick<
  ToolHostContext,
  | 'allowedModelProviderIds'
  | 'allowedModelIds'
  | 'allowedProviderIds'
  | 'allowedToolNames'
  | 'allowedSkillIds'
  | 'allowedReadPaths'
  | 'allowHostReads'
  | 'allowedWritePaths'
  | 'allowedArtifactIds'
  | 'blockedProviderIds'
  | 'blockedToolNames'
  | 'blockedSkillIds'
>

export type KunToolBridgeHostDeps = {
  workspaceRootsForTurn?: (threadId: string, turnId: string) => WorkspaceRootSet | undefined
  threadStore: ThreadStore
  sessionStore: SessionStore
  registry: CapabilityRegistry
  toolHost?: ToolHost
  turns: Pick<TurnService, 'applyItem' | 'updateItem'>
  events: RuntimeEventRecorder
  ids: { next(prefix: string): string }
  receipts?: CanvasReceiptRegistry
  userInputGate?: UserInputGate
  approvalGate?: ApprovalGate
  approvalReview?: ApprovalReviewPort
  skillRuntime?: SkillRuntime
  toolContextBoundary?: KunToolContextBoundary
  defaultApprovalPolicy: ApprovalPolicy
  defaultSandboxMode?: SandboxMode
  defaultApprovalReviewer?: ApprovalReviewer
  /**
   * When false, the harness's own native tools are disabled for this scope
   * (delegated children / managed workflows).
   */
  allowHarnessBuiltins?: boolean
  /** Read-only delegated scopes clamp policy/sandbox regardless of turn state. */
  enforceReadOnly?: boolean
  /** Fallback call-id prefix when the transport did not supply one. */
  callIdPrefix?: string
  /**
   * Tools whose Kun result item is applied to the turn as well. A transport
   * whose harness transcript cannot carry Kun's result (the Kun Tools MCP
   * server: ACP agents and Codex report their own lossy MCP call items) lists
   * the tools the GUI renders from that item, such as design_open's card.
   */
  recordResultItemTools?: ReadonlySet<string>
  /**
   * Also record successful tool results carrying `meta.mcpApp` or `meta.genUi`
   * sidebands (e.g. `kun_canvas` or `render_widget`) so MCP App / Gen UI cards
   * and right-hand App panels still open on ACP and Codex turns.
   */
  recordAppSurfaceResultItems?: boolean
  nowIso?: () => string
}

const MAX_RECORDED_MCP_APP_ARGUMENT_BYTES = 16 * 1024

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function hasAppSurfaceResultMeta(meta: unknown): boolean {
  if (!isPlainRecord(meta)) return false
  return isPlainRecord(meta.mcpApp) || isPlainRecord(meta.genUi)
}

function boundedMcpAppArguments(
  toolName: string,
  args: Record<string, unknown>
): Record<string, unknown> | undefined {
  const candidate =
    toolName === 'mcp_call' || toolName === 'mcp_read_only_call'
      ? (isPlainRecord(args.arguments) ? args.arguments : undefined)
      : args
  if (!candidate) return undefined
  try {
    return Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= MAX_RECORDED_MCP_APP_ARGUMENT_BYTES
      ? candidate
      : undefined
  } catch {
    return undefined
  }
}

/** One consistent snapshot of the turn state listing and prompts share. */
export type KunToolBridgeTurnScope = {
  workspaceRoots: WorkspaceRootSet
  thread: ThreadRecord
  turn: ThreadRecord['turns'][number]
  plan: { planMode: boolean; guiPlan?: GuiPlanContext }
  graphPolicy: DelegatedGraphTurnPolicy | null
  /** SVG-artifact turn whose tool catalog narrows to the SVG-allowed set. */
  dedicatedSvgTurn: boolean
  clientSurface: TurnClientSurface
  approvalPolicy: ApprovalPolicy
  sandboxMode: SandboxMode
  approvalReviewer: ApprovalReviewer
  actingModelRoute: ActingTurnModelRoute | undefined
  skillResolution: SkillTurnResolution | undefined
  /** Resolved-for-execution skill ids (the listing-time resolution). */
  activeSkillIds: readonly string[]
  /** Active ∪ workspace-visible ids used for catalog advertisement. */
  listingSkillIds: readonly string[]
}

export interface KunToolBridgeHost {
  resolveTurnScope(
    threadId: string,
    turnId: string,
    opts?: {
      /** Canonical root set shared with the native launch. */
      workspaceRoots?: WorkspaceRootSet
      /** Raw user text used for skill resolution; defaults to `turn.prompt`. */
      skillPrompt?: string
      /** Caller-resolved route (listing may precede turn metadata persistence). */
      actingModelRoute?: ActingTurnModelRoute
    }
  ): Promise<KunToolBridgeTurnScope | null>

  listTools(
    threadId: string,
    turnId: string,
    opts?: {
      overlap?: ReadonlySet<string>
      /** Reuse a previously resolved scope instead of re-resolving. */
      scope?: KunToolBridgeTurnScope
      skillPrompt?: string
      actingModelRoute?: ActingTurnModelRoute
    }
  ): Promise<BridgedCatalogTool[]>

  execute(
    threadId: string,
    turnId: string,
    call: {
      toolName: string
      args: Record<string, unknown>
      callId?: string
      /** Kun catalog identity forwarded to ToolHost.execute (Cursor passes it). */
      providerId?: string
      toolKind?: 'tool_call' | 'command_execution' | 'file_change'
      signal: AbortSignal
    }
  ): Promise<KunToolResult>

  /** Drop the turn's cached skill resolution when the turn finishes. */
  releaseTurn(threadId: string, turnId: string): void
}

export function createKunToolBridgeHost(deps: KunToolBridgeHostDeps): KunToolBridgeHost {
  // Skill activation is turn-scoped. Keep the exact listing-time result so
  // bridged execution sees the same skill-gated tools after a structured-input
  // pause/resume.
  const activeSkillIdsByTurn = new Map<string, readonly string[]>()
  const skillPromptByTurn = new Map<string, string>()
  // The turn's resolved policy/model-route snapshot is captured once at scope
  // resolution: a settings or thread edit mid-turn must not re-target an
  // in-flight bridged call. Listing can also run before the lifecycle persists
  // actingModelRoute onto the turn record, so execute prefers this cache.
  const scopeByTurn = new Map<string, KunToolBridgeTurnScope>()
  const skillTurnKey = (threadId: string, turnId: string): string =>
    `${threadId} ${turnId}`
  const nowIso = (): string => (deps.nowIso ? deps.nowIso() : new Date().toISOString())
  const callIdPrefix = deps.callIdPrefix ?? 'call'

  const resolveActiveSkillIds = async (
    thread: ThreadRecord,
    turn: ThreadRecord['turns'][number]
  ): Promise<readonly string[]> => {
    const key = skillTurnKey(thread.id, turn.id)
    if (!deps.skillRuntime || thread.roomContext?.skillsEnabled === false || thread.workbenchOrigin?.capabilityCeiling?.skillsEnabled === false) {
      return activeSkillIdsByTurn.get(key) ?? []
    }
    const blockedSkillIds = mergeRoomDeniedIds(
      deps.toolContextBoundary?.blockedSkillIds,
      thread.roomContext?.blockedSkillIds,
      thread.workbenchOrigin?.capabilityCeiling?.blockedSkillIds
    )
    const allowedSkillIds = intersectDelegatedToolNames(deps.toolContextBoundary?.allowedSkillIds,
      thread.workbenchOrigin?.capabilityCeiling?.allowedSkillIds)
    const resolution = await deps.skillRuntime.resolveTurn({
      prompt: skillPromptByTurn.get(key) ?? turn.prompt ?? '',
      workspace: thread.workspace,
      threadId: thread.id,
      turnId: turn.id,
      ...(allowedSkillIds ? { allowedSkillIds } : {}),
      ...(blockedSkillIds.length ? { blockedSkillIds } : {})
    })
    activeSkillIdsByTurn.set(key, resolution.activeSkillIds)
    return resolution.activeSkillIds
  }

  const makeAwaitUserInput = (
    threadId: string,
    turnId: string,
    signal: AbortSignal
  ): ToolHostContext['awaitUserInput'] =>
    makeKunAwaitUserInput({ ...deps, nowIso }, threadId, turnId, signal)

  const makeAwaitApproval = (
    scope: Pick<
      KunToolBridgeTurnScope,
      'approvalPolicy' | 'sandboxMode' | 'approvalReviewer' | 'actingModelRoute' | 'turn' | 'thread'
    >,
    signal: AbortSignal
  ): ToolHostContext['awaitApproval'] =>
    makeDelegatedAwaitApproval(
      {
        approvalGate: deps.approvalGate,
        approvalReview: deps.approvalReview,
        events: deps.events
      },
      {
        approvalPolicy: scope.approvalPolicy,
        sandboxMode: scope.sandboxMode,
        approvalReviewer: scope.approvalReviewer,
        actingModelRoute: scope.actingModelRoute!,
        reviewSource: { harnessId: scope.turn.harnessId ?? scope.thread.harnessId ?? 'unknown' },
        intent: scope.turn.prompt,
        signal
      }
    )

  /**
   * Assemble the ToolHostContext a listing or execution crosses. Listing
   * contexts stay deny-closed: no tool may execute through them, but the
   * `user_input` capability presence advertises the structured input surface.
   */
  const buildToolContext = (
    scope: KunToolBridgeTurnScope,
    opts: {
      signal: AbortSignal
      listing?: boolean
      activeSkillIds: readonly string[]
      allowedToolNames?: readonly string[]
    }
  ): ToolHostContext => {
    const { thread, turn } = scope
    const allowedToolNames = intersectDelegatedToolNames(
      deps.toolContextBoundary?.allowedToolNames,
      intersectDelegatedToolNames(
        scope.dedicatedSvgTurn ? SVG_ARTIFACT_ALLOWED_TOOL_NAMES : undefined,
        opts.allowedToolNames
      )
    )
    const context: ToolHostContext = {
      threadId: thread.id,
      turnId: turn.id,
      workspace: scope.workspaceRoots.primary,
      ...(scope.workspaceRoots.extras.length
        ? { additionalWorkspaces: scope.workspaceRoots.extras }
        : {}),
      approvalPolicy: scope.approvalPolicy,
      approvalReviewer: scope.approvalReviewer,
      sandboxMode: scope.sandboxMode,
      ...(scope.actingModelRoute ? { actingModelRoute: scope.actingModelRoute } : {}),
      clientSurface: scope.clientSurface,
      approvalIntent: turn.prompt,
      abortSignal: opts.signal,
      ...deps.toolContextBoundary,
      ...(turn.orchestration ? { orchestration: turn.orchestration } : {}),
      ...((turn.harnessId ?? thread.harnessId) ? { harnessId: turn.harnessId ?? thread.harnessId } : {}),
      managerToolBridgeAvailable: Boolean(deps.toolHost),
      agentSurface: turn.agentSurface ?? thread.agentSurface ?? 'code',
      collaborationEnabled: turn.collaborationEnabled ?? thread.collaboration?.enabled ?? thread.workspaceMode === 'ade',
      collaborationEverEnabled: thread.collaboration?.everEnabled,
      executionTaskToolsRequested: needsExecutionTaskTools(thread, turn),
      ...(turn.imContext ? { imContext: true } : {}),
      ...(thread.workspaceMode ? { workspaceMode: thread.workspaceMode } : {}),
      ...(thread.executionUnit?.kind
        ? { executionUnitKind: thread.executionUnit.kind }
        : {}),
      ...(scope.plan.planMode ? { threadMode: 'plan' as const } : {}),
      ...(scope.plan.guiPlan ? { guiPlan: scope.plan.guiPlan } : {}),
      ...(turn.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
      ...(turn.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
      ...(turn.guiDesignMode ? { guiDesignMode: true } : {}),
      ...(turn.guiDesignArtifact ? { guiDesignArtifact: turn.guiDesignArtifact } : {}),
      ...(thread.toolCatalogEpoch
        ? { extensionToolCatalogEpoch: thread.toolCatalogEpoch }
        : {}),
      activeSkillIds: opts.activeSkillIds,
      ...(allowedToolNames ? { allowedToolNames } : {}),
      ...(turn.disableUserInput !== true
        ? {
            awaitUserInput: makeAwaitUserInput(
              thread.id,
              turn.id,
              opts.listing ? new AbortController().signal : opts.signal
            )
          }
        : {}),
      awaitApproval: opts.listing
        ? async () => 'deny'
        : makeAwaitApproval(scope, opts.signal)
    }
    return applyRoomToolPolicy(context, thread)
  }

  const resolvePolicy = (
    thread: ThreadRecord,
    turn: ThreadRecord['turns'][number]
  ): Pick<
    KunToolBridgeTurnScope,
    'approvalPolicy' | 'sandboxMode' | 'approvalReviewer'
  > => ({
    approvalPolicy:
      deps.enforceReadOnly === true
        ? 'never'
        : turn.approvalPolicy ?? thread.approvalPolicy ?? deps.defaultApprovalPolicy,
    sandboxMode:
      deps.enforceReadOnly === true
        ? 'read-only'
        : turn.sandboxMode ??
          thread.sandboxMode ??
          deps.defaultSandboxMode ??
          DEFAULT_SANDBOX_MODE,
    approvalReviewer:
      turn.approvalReviewer ??
      thread.approvalReviewer ??
      deps.defaultApprovalReviewer ??
      DEFAULT_APPROVAL_REVIEWER
  })

  const resolveTurnScope: KunToolBridgeHost['resolveTurnScope'] = async (
    threadId,
    turnId,
    opts
  ) => {
    const thread = await deps.threadStore.get(threadId)
    const turn = thread?.turns.find((candidate) => candidate.id === turnId)
    if (!thread || !turn) return null
    const workspaceRoots = opts?.workspaceRoots
      ?? scopeByTurn.get(skillTurnKey(threadId, turnId))?.workspaceRoots
      ?? deps.workspaceRootsForTurn?.(threadId, turnId)
      ?? await resolveWorkspaceRoots(thread)
    const graphPolicy = delegatedGraphTurnPolicy(turn)
    const dedicatedSvgTurn = turn.guiDesignArtifact?.kind === 'svg' && !graphPolicy
    // A dedicated SVG-artifact turn is design work, not plan work — suppress
    // plan mode so create_plan stays out of the catalog.
    const plan = turn.guiDesignArtifact?.kind === 'svg'
      ? { planMode: false as const }
      : resolveTurnPlanContext(thread, turnId)
    const clientSurface = resolveTurnClientSurface(turn)
    const roomSkillsDisabled = thread.roomContext?.skillsEnabled === false || thread.workbenchOrigin?.capabilityCeiling?.skillsEnabled === false
    const blockedSkillIds = mergeRoomDeniedIds(
      deps.toolContextBoundary?.blockedSkillIds,
      thread.roomContext?.blockedSkillIds,
      thread.workbenchOrigin?.capabilityCeiling?.blockedSkillIds
    )
    const allowedSkillIds = roomSkillsDisabled
      ? []
      : intersectDelegatedToolNames(deps.toolContextBoundary?.allowedSkillIds, thread.workbenchOrigin?.capabilityCeiling?.allowedSkillIds)
    const prompt = opts?.skillPrompt ?? turn.prompt ?? ''
    skillPromptByTurn.set(skillTurnKey(threadId, turnId), prompt)
    const skillResolution = !roomSkillsDisabled && deps.skillRuntime
      ? await deps.skillRuntime.resolveTurn({
          prompt,
          workspace: workspaceRoots.primary,
          threadId,
          turnId,
          ...(allowedSkillIds ? { allowedSkillIds } : {}),
          ...(blockedSkillIds.length ? { blockedSkillIds } : {})
        })
      : undefined
    const activeSkillIds = skillResolution?.activeSkillIds ?? []
    activeSkillIdsByTurn.set(skillTurnKey(threadId, turnId), activeSkillIds)
    // Pre-bridge schemas gated by skills visible in this workspace; execute
    // re-resolves the real active ids for every call, so schema visibility is
    // not execution authority.
    const availableSkillIds =
      !roomSkillsDisabled &&
      typeof deps.skillRuntime?.availableSkillIdsForWorkspace === 'function'
        ? await deps.skillRuntime.availableSkillIdsForWorkspace(
            workspaceRoots.primary,
            blockedSkillIds,
            allowedSkillIds
          )
        : activeSkillIds
    const scope: KunToolBridgeTurnScope = {
      thread,
      turn,
      workspaceRoots,
      plan,
      graphPolicy,
      dedicatedSvgTurn,
      clientSurface,
      ...resolvePolicy(thread, turn),
      actingModelRoute: opts?.actingModelRoute ?? turn.actingModelRoute,
      skillResolution,
      activeSkillIds,
      listingSkillIds: [...new Set([...activeSkillIds, ...availableSkillIds])]
    }
    scopeByTurn.set(skillTurnKey(threadId, turnId), scope)
    return scope
  }

  const listTools: KunToolBridgeHost['listTools'] = async (threadId, turnId, opts) => {
    const scope = opts?.scope ?? (await resolveTurnScope(threadId, turnId, opts))
    if (!scope) return []
    const listingSignal = new AbortController().signal
    const discoveryContext = buildToolContext(scope, {
      signal: listingSignal,
      listing: true,
      activeSkillIds: scope.listingSkillIds
    })
    if (deps.toolHost) {
      // Activate turn-scoped extension contributions before taking the
      // canonical registry snapshot the bridge advertises.
      await deps.toolHost.listTools(discoveryContext)
    }
    const graphAllowedToolNames = scope.graphPolicy
      ? delegatedGraphAllowedToolNames(
          deps.registry.listTools(discoveryContext),
          scope.graphPolicy.phase
        )
      : undefined
    const listingContext = buildToolContext(scope, {
      signal: listingSignal,
      listing: true,
      activeSkillIds: scope.listingSkillIds,
      ...(graphAllowedToolNames ? { allowedToolNames: graphAllowedToolNames } : {})
    })
    const catalog: BridgedCatalogTool[] = deps.registry
      .listTools(listingContext)
      .map((spec) => ({
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        providerId: spec.providerId,
        providerKind: spec.providerKind,
        toolKind: spec.toolKind
      }))
    const suppressOverlap =
      Boolean(scope.graphPolicy) ||
      Boolean(scope.thread.roomContext) ||
      hasWorkbenchCapabilityConstraints(scope.thread.workbenchOrigin?.capabilityCeiling) ||
      scope.plan.planMode
    const policy = usesDelegationGuard(scope.turn)
      ? turnExecutionPolicy(scope.turn, await deps.sessionStore.loadItems(threadId)) : undefined
    return selectBridgeableTools(policyTools(catalog, policy), {
      overlap: opts?.overlap ?? (suppressOverlap ? new Set() : undefined)
    })
  }

  const execute: KunToolBridgeHost['execute'] = async (threadId, turnId, call) => {
    const thread = await deps.threadStore.get(threadId)
    const turn = thread?.turns.find((candidate) => candidate.id === turnId)
    if (!thread || !turn) {
      return { output: 'turn is no longer active; tool execution was cancelled', isError: true }
    }
    if (!deps.toolHost) {
      return { output: 'Kun tool host is unavailable; tool execution was denied', isError: true }
    }
    if (usesDelegationGuard(turn)) {
      const policy = turnExecutionPolicy(turn, await deps.sessionStore.loadItems(threadId))
      if (policy && !callAllowed(policy, { name: call.toolName, toolKind: call.toolKind }, call.args)) {
        return { output: 'The user restricted this action. Do not retry it.', isError: true }
      }
    }
    const graphPolicy = delegatedGraphTurnPolicy(turn)
    const dedicatedSvgTurn = turn.guiDesignArtifact?.kind === 'svg' && !graphPolicy
    // Re-resolve plan context so create_plan can write to its reserved path.
    const plan = turn.guiDesignArtifact?.kind === 'svg'
      ? { planMode: false as const }
      : resolveTurnPlanContext(thread, turnId)
    // The scope resolved at listing time carries the captured policy and
    // acting route; a later thread mutation must not re-target this turn's
    // in-flight calls. Turns that never listed (e.g. Kun Tools MCP direct
    // calls) fall back to live policy resolution.
    const captured = scopeByTurn.get(skillTurnKey(threadId, turnId))
    let workspaceRoots: WorkspaceRootSet
    try {
      workspaceRoots = captured?.workspaceRoots
        ?? deps.workspaceRootsForTurn?.(threadId, turnId)
        ?? await resolveWorkspaceRoots(thread)
    } catch (error) {
      return { output: error instanceof Error ? error.message : 'Workspace roots are unavailable', isError: true }
    }
    const actingModelRoute = captured?.actingModelRoute ?? turn.actingModelRoute
    if (!actingModelRoute) {
      return { output: 'Acting model route is unavailable; tool execution was denied', isError: true }
    }
    const scope: KunToolBridgeTurnScope = {
      thread,
      turn,
      workspaceRoots,
      plan,
      graphPolicy,
      dedicatedSvgTurn,
      clientSurface: resolveTurnClientSurface(turn),
      ...(captured
        ? {
            approvalPolicy: captured.approvalPolicy,
            sandboxMode: captured.sandboxMode,
            approvalReviewer: captured.approvalReviewer
          }
        : resolvePolicy(thread, turn)),
      actingModelRoute,
      skillResolution: undefined,
      activeSkillIds: await resolveActiveSkillIds({ ...thread, workspace: workspaceRoots.primary }, turn),
      listingSkillIds: []
    }
    // MCP callers can execute before listing; the first call still pins scope.
    if (!captured) scopeByTurn.set(skillTurnKey(threadId, turnId), scope)
    const discoveryContext = buildToolContext(scope, {
      signal: call.signal,
      activeSkillIds: scope.activeSkillIds
    })
    const graphAllowedToolNames = graphPolicy
      ? delegatedGraphAllowedToolNames(
          deps.registry.listTools(discoveryContext),
          graphPolicy.phase
        )
      : undefined
    const ctx = buildToolContext(scope, {
      signal: call.signal,
      activeSkillIds: scope.activeSkillIds,
      ...(graphAllowedToolNames ? { allowedToolNames: graphAllowedToolNames } : {})
    })
    const callId = call.callId?.trim() || deps.ids.next(callIdPrefix)
    const tracker = createBridgedFastContextTracker({
      toolName: call.toolName, recordResultItemTools: deps.recordResultItemTools, threadId, turnId, callId,
      harnessId: scope.turn.harnessId ?? scope.thread.harnessId, turns: deps.turns, nextId: () => deps.ids.next('kun'), nowIso
    })
    try {
      // Bridged calls cross the same ToolHost boundary as native turns so policy, sandbox, approval, and hooks match.
      const toolCall = {
        callId,
        toolName: call.toolName,
        ...(call.providerId ? { providerId: call.providerId } : {}),
        ...(call.toolKind ? { toolKind: call.toolKind } : {}),
        arguments: call.args
      }
      const result = await deps.toolHost.execute(toolCall, ctx, tracker.onUpdate)
      if (result.item.kind !== 'tool_result') {
        return {
          output: `Kun tool ${call.toolName} returned an invalid result item`,
          isError: true
        }
      }
      if (isPendingReceiptOutput(result.item.output)) {
        if (!deps.receipts || !call.callId) {
          return {
            output:
              'Canvas receipt service or call identity is unavailable; application was not verified.',
            isError: true
          }
        }
        const item = { ...result.item, id: `item_toolresult_${turnId}_${call.callId}` }
        let finalized: KunToolResult | undefined
        deps.receipts.register({
          receiptKey: result.item.output.receiptKey,
          threadId,
          turnId,
          call: toolCall,
          itemId: item.id,
          acceptedOutput: result.item.output,
          onFinalized: (settled) => {
            finalized = { output: settled.output, isError: settled.isError }
          }
        })
        await deps.turns.applyItem(threadId, item)
        await deps.receipts.awaitReceipt(result.item.output.receiptKey, 30_000)
        if (finalized) return finalized
        return { output: 'Renderer receipt timed out; the canvas was not verified.', isError: true }
      }
      const appSurfaceMeta =
        !result.item.isError && isPlainRecord(result.item.meta) && isPlainRecord(result.item.meta.mcpApp)
          ? (() => {
              const mcpAppArguments = boundedMcpAppArguments(call.toolName, call.args)
              return mcpAppArguments ? { ...result.item.meta, mcpAppArguments } : result.item.meta
            })()
          : result.item.meta
      const recordAppSurface =
        deps.recordAppSurfaceResultItems === true && hasAppSurfaceResultMeta(result.item.meta)
      if (!(await tracker.finalize(result.item)) && !result.item.isError && (deps.recordResultItemTools?.has(call.toolName) || recordAppSurface)) {
        await deps.turns.applyItem(threadId, {
          ...result.item,
          ...(appSurfaceMeta ? { meta: appSurfaceMeta } : {}),
          id: `item_toolresult_${turnId}_${toolCall.callId}_${deps.ids.next('kun')}`
        })
      }
      // The SDK stream later synthesizes the tool_result item; park the
      // client sideband so the event mapper can attach it.
      stashSdkToolResultMeta(threadId, call.callId, appSurfaceMeta)
      return { output: result.item.output, isError: result.item.isError }
    } catch (err) {
      await tracker.failThrown(ctx.abortSignal.aborted, err)
      return { output: err instanceof Error ? err.message : String(err), isError: true }
    }
  }

  const releaseTurn: KunToolBridgeHost['releaseTurn'] = (threadId, turnId) => {
    const key = skillTurnKey(threadId, turnId)
    activeSkillIdsByTurn.delete(key)
    skillPromptByTurn.delete(key)
    scopeByTurn.delete(key)
  }

  return { resolveTurnScope, listTools, execute, releaseTurn }
}
