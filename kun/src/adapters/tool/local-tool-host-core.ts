import { runCodeMode, type Method } from '../../codemode/runtime.js'
import { CodeModeFiles, inputs } from './code-mode-file-access.js'
import { hookMatchesTool } from '../../hooks/hook-engine.js'
import { registerHostActionApprovalGrant } from './action-approval-grants.js'
import { isGmailRestrictedToolContext } from '../../gmail/tool-policy.js'
import { GmailToolContextPolicy } from '../../gmail/tool-context-policy.js'
import { randomUUID } from 'node:crypto'
import type { ToolHost, ToolHostContext, ToolHostResult, ToolCallLike, ToolProviderPolicy } from '../../ports/tool-host.js'
import type { ApprovalRequest } from '../../domain/approval.js'
import { createApprovalActionEnvelope, createApprovalRequest, safeApprovalActionSummary } from '../../domain/approval.js'
import type { TurnItem } from '../../contracts/items.js'
import { makeToolResultItem } from '../../domain/item.js'
import { CapabilityRegistry } from './capability-registry.js'
import { runPostToolUseHooks, runPreToolUseHooks, type PostToolUseOutcome, type PreToolUseOutcome } from '../../hooks/hook-engine.js'
import type { ResolvedHook } from '../../hooks/hook-engine.js'
import { isStructuredChildToolOutput, normalizeRateLimitedToolOutput } from './tool-rate-limit.js'
import { normalizeReadTrackerOptions, ReadTracker } from './read-tracker.js'
import { effectiveSandboxMode, externalWriteTargetsForApproval, isUnattendedRoomRead, isWorkspaceApprovalCommandTool, sandboxBlockForTool, type SandboxBlock } from './sandbox-policy.js'
import { createToolOperationIdentity, ToolOperationJournal } from '../../reliability/operation-journal.js'
import { planModeToolBlock } from './plan-mode-tool-policy.js'
import { normalizeRawToolArgumentsEnvelope } from '../../domain/tool-argument-envelope.js'
import { hookContext, hookErrorMessage, isUnknownOutcomeError, offloadLargeToolOutput } from './local-tool-host-runtime.js'
import {
  awaitLeaseAuthorityForSideEffectingTool,
  type ToolDispatchLeaseAuthority
} from './lease-grace-gate.js'
import type { LocalTool, LocalToolHostOptions } from './local-tool-host-types.js'

const KUN_ACTION_APPROVAL_GRANT_TTL_MS = 2 * 60 * 1_000

export class LocalToolHost implements ToolHost {
  readonly id = 'local'
  private codeModeEpoch = new AbortController()
  private registry: CapabilityRegistry
  private readonly allowList: Set<string>
  private hooks: readonly ResolvedHook[]
  private readonly readTracker: ReadTracker
  private readonly operationJournal: ToolOperationJournal
  private prepare?: (context?: ToolHostContext) => Promise<void> | void
  private readonly leaseAuthority?: ToolDispatchLeaseAuthority
  private readonly gmailToolContexts: GmailToolContextPolicy
  private generation = 0
  private readonly turnComponents = new Map<string, {
    registry: CapabilityRegistry
    hooks: readonly ResolvedHook[]
    prepare?: (context?: ToolHostContext) => Promise<void> | void
    generation: number
    preparations: Map<string, Promise<void>>
    touchedAt: number
  }>()

  constructor(options: LocalToolHostOptions) {
    this.registry = options.registry ?? CapabilityRegistry.fromLocalTools(options.tools ?? [])
    this.allowList = new Set(options.allowList ?? [])
    this.hooks = options.hooks ?? []
    this.readTracker = new ReadTracker(normalizeReadTrackerOptions(options.readTracker))
    this.operationJournal = options.operationJournal ?? new ToolOperationJournal()
    this.prepare = options.prepare
    this.leaseAuthority = options.leaseAuthority
    this.gmailToolContexts = new GmailToolContextPolicy(options.threadStore)
  }

  replaceRuntimeComponents(input: {
    registry?: CapabilityRegistry
    hooks?: readonly ResolvedHook[]
    prepare?: (context?: ToolHostContext) => Promise<void> | void
  }): void {
    if (input.registry) this.registry = input.registry
    if (input.hooks) this.hooks = input.hooks
    if (input.prepare) this.prepare = input.prepare
    this.codeModeEpoch.abort()
    this.codeModeEpoch = new AbortController()
    this.generation += 1
    this.pruneTurnComponents()
  }

  async listTools(context?: ToolHostContext) {
    if (this.gmailToolContexts.requiresCanonicalLookup) context = await this.gmailToolContexts.apply(context)
    const components = this.componentsFor(context)
    return this.prepareCatalog(components, context).then(() => components.registry.listTools(context))
  }

  diagnostics() {
    return this.registry.diagnostics()
  }

  async execute(
    call: ToolCallLike,
    context: ToolHostContext,
    onUpdate?: (item: TurnItem) => Promise<void> | void
  ): Promise<ToolHostResult> {
    return this.executeInternal(call, context, onUpdate)
  }

  private async executeInternal(call: ToolCallLike, context: ToolHostContext,
    onUpdate?: (item: TurnItem) => Promise<void> | void, files?: CodeModeFiles): Promise<ToolHostResult> {
    context = (await this.gmailToolContexts.apply(context))!
    const components = this.componentsFor(context)
    await this.prepareCatalog(components, context)
    if (context.abortSignal.aborted) {
      throw new Error('tool call aborted before start')
    }
    const resolved = components.registry.resolveTool(
      call.toolName,
      context,
      call.providerId
    )
    let tool = resolved.tool
    const provider = resolved.provider
    const toolHooks = isGmailRestrictedToolContext(context) || (provider.id === 'gmail' && provider.kind === 'built-in')
      ? [] : components.hooks
    const parent = provider.id === 'code-mode' && tool.name === 'code_mode'
    const grant = context.codeModeGrant
    const epoch = this.codeModeEpoch.signal
    if (parent || files) {
      const effects = tool.effects ?? provider.effects
      if (components.generation !== this.generation || provider.kind !== 'built-in' || !effects ||
        Object.values(effects).some(Boolean) || tool.sideEffect !== 'read-only' || tool.policy !== 'auto' ||
        (tool.toolKind ?? 'tool_call') !== 'tool_call' || tool.classifyCall || tool.normalizeArguments ||
        (parent ? !grant || grant.remaining <= 0 : provider.id !== 'builtin') ||
        toolHooks.some(h => (h.phase === 'PreToolUse' || h.phase === 'PostToolUse') && hookMatchesTool(h, call.toolName))) {
        return { item: this.errorToolResult(context, call, tool, 'Code Mode unavailable', 'NOT_ALLOWED'), approved: false }
      }
    }
    if (tool.policy === 'never') {
      throw new Error(`tool ${call.toolName} is disabled by policy`)
    }
    if (!tool.classifyCall) await this.awaitToolLease(tool, context)
    const sandboxBlock = sandboxBlockForTool(tool, context, provider)
    if (sandboxBlock) {
      return {
        item: this.errorToolResult(context, call, tool, sandboxBlock.message, sandboxBlock.code),
        approved: false
      }
    }
    let preHooks: PreToolUseOutcome
    try {
      preHooks = await runPreToolUseHooks(toolHooks, {
        call,
        context: hookContext(context)
      })
    } catch (error) {
      return {
        item: this.errorToolResult(context, call, tool, hookErrorMessage(error), 'hook_failed'),
        approved: false
      }
    }
    if (preHooks.denied) {
      return {
        item: this.errorToolResult(context, preHooks.call, tool, preHooks.denied, 'hook_denied'),
        approved: false
      }
    }
    const transportArguments = normalizeRawToolArgumentsEnvelope(preHooks.call.arguments)
    const normalizedArguments = tool.normalizeArguments
      ? tool.normalizeArguments(transportArguments)
      : transportArguments
    const activeCall = normalizedArguments === preHooks.call.arguments
      ? preHooks.call
      : { ...preHooks.call, arguments: normalizedArguments }
    if (tool.classifyCall) tool = { ...tool, ...tool.classifyCall(activeCall.arguments) }
    if (tool.classifyCall) await this.awaitToolLease(tool, context)
    const planModeBlock = await planModeToolBlock(tool, activeCall, context)
    if (planModeBlock) {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          planModeBlock.message,
          planModeBlock.code
        ),
        approved: false
      }
    }
    const readValidation = this.readTracker.validateBeforeTool({ context, call: activeCall })
    if (!readValidation.ok) {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          readValidation.message,
          'read_before_edit_required',
          {
            guidance: readValidation.guidance,
            next_action: readValidation.nextAction,
            retry_tool: activeCall.toolName
          }
        ),
        approved: false
      }
    }
    const runtimeBlock = this.runtimePolicyBlock(tool, activeCall, context, provider)
    if (runtimeBlock) {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          runtimeBlock.message,
          runtimeBlock.code
        ),
        approved: false
      }
    }
    let externalWriteTargets: Awaited<ReturnType<typeof externalWriteTargetsForApproval>>
    try {
      externalWriteTargets = await externalWriteTargetsForApproval(tool, activeCall, context)
    } catch (error) {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          error instanceof Error ? error.message : String(error),
          'sandbox_write_blocked'
        ),
        approved: false
      }
    }
    const externalPathApproval = externalWriteTargets.length > 0
    const workspaceCommandApproval =
      effectiveSandboxMode(context) === 'workspace-write' &&
      (isWorkspaceApprovalCommandTool({
        name: activeCall.toolName,
        toolKind: activeCall.toolKind ?? tool.toolKind
      }) || (
        provider.kind === 'mcp' &&
        (activeCall.toolKind ?? tool.toolKind) === 'command_execution'
      ))
    let explicitApprovalRequired: boolean
    try {
      explicitApprovalRequired = typeof tool.requiresExplicitApproval === 'function'
        ? tool.requiresExplicitApproval(activeCall, context)
        : tool.requiresExplicitApproval === true
    } catch (error) {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          error instanceof Error ? error.message : String(error),
          'approval_classification_failed'
        ),
        approved: false
      }
    }
    // A configured hook may auto-approve ordinary tool calls, but it must not
    // bypass an explicit user decision for an external side effect or an
    // unrestricted host command exposed by workspace-write.
    const fullAccess =
      context.approvalPolicy === 'auto' &&
      effectiveSandboxMode(context) === 'danger-full-access'
    const needsApproval = (
      tool.requiresApprovalInFullAccess === true && explicitApprovalRequired
    ) || (!fullAccess && (
      externalPathApproval ||
      workspaceCommandApproval ||
      explicitApprovalRequired ||
      (!preHooks.autoApproved && this.requiresApproval(tool, activeCall, context))
    ))
    let kunActionApprovalGrant: ToolHostContext['kunActionApprovalGrant']
    if ((parent || files) && needsApproval) {
      return { item: this.errorToolResult(context, call, tool, 'Use native tools', 'APPROVAL_REQUIRED'), approved: false }
    }
    if (needsApproval) {
      const approvalId = `appr_${randomUUID().replaceAll('-', '')}`
      const approvalReason = externalPathApproval
        ? 'exact external workspace file write requires approval'
        : workspaceCommandApproval
          ? provider.kind === 'mcp'
            ? 'MCP tool execution from the workspace sandbox requires approval'
            : 'host command execution from the workspace sandbox requires approval'
          : explicitApprovalRequired
            ? tool.requiresApprovalInFullAccess === true
              ? 'this action requires an explicit user decision'
              : 'external side effect requires explicit approval'
            : 'runtime tool policy requires approval'
      const action = await tool.buildApprovalAction?.(activeCall, context) ?? createApprovalActionEnvelope({
        toolName: activeCall.toolName,
        providerId: provider.id,
        providerKind: provider.kind,
        toolKind: activeCall.toolKind ?? tool.toolKind,
        effects: tool.effects ?? provider.effects,
        arguments: activeCall.arguments,
        workspace: context.workspace,
        cwd: typeof activeCall.arguments.cwd === 'string'
          ? activeCall.arguments.cwd
          : context.workspace,
        exactFileTargets: externalWriteTargets.map((target) => target.path),
        reason: approvalReason,
        requiresUserDecision:
          tool.requiresApprovalInFullAccess === true && explicitApprovalRequired
      })
      const approval: ApprovalRequest = createApprovalRequest({
        id: approvalId,
        threadId: context.threadId,
        turnId: context.turnId,
        toolName: activeCall.toolName,
        summary: tool.buildApprovalSummary?.(action) ?? safeApprovalActionSummary(action),
        action
      })
      const resolution = await context.awaitApproval(approval)
      const resolvedReviewer = typeof resolution === 'string'
        ? context.approvalReviewer ?? 'user'
        : resolution.reviewer ?? context.approvalReviewer ?? 'user'
      const humanDecisionMissing = (action.requiresUserDecision || action.reviewerRequirement === 'user') && resolvedReviewer !== 'user'
      const decision = humanDecisionMissing ? 'deny' : typeof resolution === 'string' ? resolution : resolution.decision
      if (decision !== 'allow') {
        const reason = humanDecisionMissing ? 'This action requires an explicit human decision.' : typeof resolution === 'string' ? undefined : resolution.reason
        const reviewer = typeof resolution === 'string'
          ? context.approvalReviewer ?? 'user'
          : resolution.reviewer ?? context.approvalReviewer ?? 'user'
        const reviewDetails = typeof resolution === 'string'
          ? {}
          : {
              ...(resolution.reviewId ? { reviewId: resolution.reviewId } : {}),
              ...(resolution.riskLevel ? { riskLevel: resolution.riskLevel } : {}),
              ...(resolution.reviewStatus ? { reviewStatus: resolution.reviewStatus } : {})
            }
        const actor = reviewer === 'agent' ? 'Agent reviewer' : 'User'
        return {
          item: makeToolResultItem({
            id: `item_${activeCall.callId}`,
            turnId: context.turnId,
            threadId: context.threadId,
            callId: activeCall.callId,
            toolName: activeCall.toolName,
            toolKind: activeCall.toolKind ?? tool.toolKind,
            output: {
              code: 'approval_denied',
              error: reason
                ? `${actor} denied approval for ${activeCall.toolName}: ${reason}`
                : `${actor} denied approval for ${activeCall.toolName}`,
              approvalId,
              reviewer,
              ...(reason ? { reason } : {}),
              ...reviewDetails
            },
            isError: true
          }),
          approved: false
        }
      }
      const reviewer = typeof resolution === 'string'
        ? context.approvalReviewer ?? 'user'
        : resolution.reviewer ?? context.approvalReviewer ?? 'user'
      const issuedAt = new Date()
      kunActionApprovalGrant = Object.freeze({
        id: approvalId,
        source: reviewer,
        toolName: activeCall.toolName,
        callId: activeCall.callId,
        argumentsHash: ToolOperationJournal.argsHash(activeCall.arguments),
        issuedAt: issuedAt.toISOString(),
        expiresAt: new Date(
          issuedAt.getTime() + KUN_ACTION_APPROVAL_GRANT_TTL_MS
        ).toISOString()
      })
      registerHostActionApprovalGrant(kunActionApprovalGrant)
    } else if (fullAccess && explicitApprovalRequired) {
      const issuedAt = new Date()
      kunActionApprovalGrant = Object.freeze({
        id: `grant_${randomUUID().replaceAll('-', '')}`,
        source: 'full-access',
        toolName: activeCall.toolName,
        callId: activeCall.callId,
        argumentsHash: ToolOperationJournal.argsHash(activeCall.arguments),
        issuedAt: issuedAt.toISOString(),
        expiresAt: new Date(
          issuedAt.getTime() + KUN_ACTION_APPROVAL_GRANT_TTL_MS
        ).toISOString()
      })
      registerHostActionApprovalGrant(kunActionApprovalGrant)
    }
    if (context.abortSignal.aborted) {
      throw new Error('tool call aborted while waiting for approval')
    }
    context = (await this.gmailToolContexts.apply(context))!
    components.registry.resolveTool(activeCall.toolName, context, activeCall.providerId)
    // Same admission as ordinary tools, but no replay, read-before-edit credit,
    // artifact storage, external commands, or raw child progress events.
    if (files || parent) {
      epoch.throwIfAborted()
      const done = (output: unknown, isError = false, meta?: Record<string, unknown>) => ({
        item: this.completedToolResult(context, activeCall, tool, output, isError, meta), approved: false
      })
      if (files) {
        const data = await files.execute(call.toolName as Method, activeCall.arguments, context)
        context.abortSignal.throwIfAborted()
        return done(data)
      }
      const { code } = activeCall.arguments
      if (!grant || grant.remaining-- <= 0 || typeof code !== 'string' || Object.keys(activeCall.arguments).length !== 1) {
        return done({ code: 'INVALID_INPUT' }, true)
      }
      const access = new CodeModeFiles()
      const result = await runCodeMode(code, grant.methods, async (method, args, abortSignal) => {
        abortSignal.throwIfAborted()
        const child: ToolCallLike = { callId: randomUUID(), toolName: method, toolKind: 'tool_call',
          providerId: 'builtin', arguments: inputs[method].parse(args) }
        if (grant.breaker.inspect(child).suppress) throw Error('SUPPRESSED')
        const response = await this.executeInternal(child, {
          ...context, abortSignal, codeModeGrant: undefined, sandboxMode: 'read-only',
          additionalWorkspaces: [], allowHostReads: false, allowedWritePaths: [],
          approvedExternalWriteTargets: undefined, kunActionApprovalGrant: undefined,
          artifactStore: undefined, awaitApproval: async () => 'deny', awaitUserInput: undefined
        }, undefined, access)
        const item = response.item
        if (item.kind !== 'tool_result' || item.isError || item.callId !== child.callId || item.toolName !== method) throw Error('NOT_ALLOWED')
        grant.breaker.recordResult(child, response)
        return item.output
      }, AbortSignal.any([context.abortSignal, epoch]), (context.sourceResultBudgetTokens ?? 8192) * 2)
      if (epoch.aborted) return done({ code: 'POLICY_CHANGED' }, true)
      return done(result.output, result.isError, result.meta)
    }
    const operationIdentity = createToolOperationIdentity({
      threadId: context.threadId,
      turnId: context.turnId,
      callId: activeCall.callId,
      toolName: activeCall.toolName,
      args: activeCall.arguments
    })
    const priorOperation = this.operationJournal.get(operationIdentity)
    if (priorOperation?.status === 'unknown') {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          `Tool side-effect outcome is unknown and will not be retried automatically: ${priorOperation.reason}`,
          'tool_outcome_unknown'
        ),
        approved: !needsApproval
      }
    }
    if (priorOperation?.status === 'started') {
      return {
        item: this.errorToolResult(
          context,
          activeCall,
          tool,
          'An invocation with the same operation identity is still in progress.',
          'tool_invocation_in_progress'
        ),
        approved: !needsApproval
      }
    }
    const replayed = this.operationJournal.getCompleted(operationIdentity)
    if (replayed) {
      return {
        item: this.completedToolResult(
          context,
          activeCall,
          tool,
          replayed.output,
          replayed.isError,
          replayed.meta
        ),
        approved: !needsApproval
      }
    }
    this.operationJournal.begin(operationIdentity)
    // Grants are minted by this host after an approval and must never be
    // accepted from a reused/caller-supplied context.
    const ungrantedContext = { ...context }
    delete ungrantedContext.approvedExternalWriteTargets
    delete ungrantedContext.kunActionApprovalGrant
    delete ungrantedContext.activeToolCallId
    const approvedExternalWriteTargets = Object.freeze(
      externalWriteTargets.map((target) => Object.freeze({ ...target }))
    )
    const executionContext = {
      ...ungrantedContext,
      activeToolCallId: activeCall.callId,
      ...(externalPathApproval ? { approvedExternalWriteTargets } : {}),
      ...(kunActionApprovalGrant ? { kunActionApprovalGrant } : {})
    }
    let result: Awaited<ReturnType<LocalTool['execute']>>
    try {
      result = await tool.execute(activeCall.arguments, executionContext, async (update) => {
        if (!onUpdate) return
        const partialItem = makeToolResultItem({
          id: `item_${activeCall.callId}`,
          turnId: context.turnId,
          threadId: context.threadId,
          callId: activeCall.callId,
          toolName: activeCall.toolName,
          toolKind: activeCall.toolKind ?? tool.toolKind,
          output: update.output,
          isError: update.isError,
          ...(update.meta ? { meta: update.meta } : {}),
          status: 'running'
        })
        await onUpdate(partialItem)
      })
    } catch (error) {
      // A tool blowing up (an MCP server returning a protocol error, a
      // provider bug) is feedback for the model, not a reason to kill the
      // whole turn. Only abort keeps propagating.
      if (context.abortSignal.aborted) {
        this.operationJournal.unknown(operationIdentity, 'tool call aborted during execution')
        throw error
      }
      if (isUnknownOutcomeError(error)) {
        this.operationJournal.unknown(operationIdentity, error instanceof Error ? error.message : String(error))
      } else {
        this.operationJournal.fail(operationIdentity, error)
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        item: this.errorToolResult(context, activeCall, tool, message, 'tool_execution_failed'),
        approved: true
      }
    }
    // `meta` is tool-owned structured sideband for clients; hooks only
    // rewrite the model-facing output, so capture it before the hook run.
    const meta = result.meta
    let hookedResult: PostToolUseOutcome
    try {
      const postContext = await this.gmailToolContexts.apply(context)
      hookedResult = await runPostToolUseHooks(isGmailRestrictedToolContext(postContext) ? [] : toolHooks, {
        call: activeCall,
        context: hookContext(context),
        result
      })
    } catch (error) {
      const mandatoryWrite = tool.requiresApprovalInFullAccess === true && explicitApprovalRequired
      const message = mandatoryWrite
        ? `${hookErrorMessage(error)}. The external action may have completed; its outcome is unknown. Inspect the external system before retrying.`
        : hookErrorMessage(error)
      if (mandatoryWrite) this.operationJournal.unknown(operationIdentity, message)
      else this.operationJournal.fail(operationIdentity, error)
      return {
        item: this.errorToolResult(context, activeCall, tool, message, 'hook_failed'),
        approved: true
      }
    }
    const rateLimited = activeCall.toolName === 'fast_context' || activeCall.toolName === 'delegate_task' || isStructuredChildToolOutput(hookedResult.output)
      ? { output: hookedResult.output, isError: false, rateLimited: false }
      : normalizeRateLimitedToolOutput(hookedResult.output)
    let output = rateLimited.rateLimited ? rateLimited.output : hookedResult.output
    const isError = hookedResult.isError || rateLimited.isError
    this.readTracker.observeToolResult({
      context,
      call: activeCall,
      output,
      isError
    })
    if (!isError) output = await offloadLargeToolOutput(output, activeCall.toolName, context)
    this.operationJournal.complete(operationIdentity, { output, isError, ...(meta ? { meta } : {}) })
    const item = this.completedToolResult(context, activeCall, tool, output, isError, meta)
    return { item, approved: !needsApproval }
  }

  clearReadTracker(threadId?: string): void {
    this.readTracker.clear(threadId)
  }

  private componentsFor(context?: ToolHostContext): {
    registry: CapabilityRegistry
    hooks: readonly ResolvedHook[]
    prepare?: (context?: ToolHostContext) => Promise<void> | void
    generation: number
    preparations: Map<string, Promise<void>>
    touchedAt: number
  } {
    const turnId = context?.turnId
    const now = Date.now()
    if (!turnId) {
      return {
        registry: this.registry,
        hooks: this.hooks,
        ...(this.prepare ? { prepare: this.prepare } : {}),
        generation: this.generation,
        preparations: new Map(),
        touchedAt: now
      }
    }
    const existing = this.turnComponents.get(turnId)
    if (existing) {
      existing.touchedAt = now
      return existing
    }
    const pinned = {
      registry: this.registry,
      hooks: this.hooks,
      ...(this.prepare ? { prepare: this.prepare } : {}),
      generation: this.generation,
      preparations: new Map(),
      touchedAt: now
    }
    this.turnComponents.set(turnId, pinned)
    this.pruneTurnComponents(now)
    return pinned
  }

  private prepareCatalog(
    components: {
      prepare?: (context?: ToolHostContext) => Promise<void> | void
      generation: number
      preparations: Map<string, Promise<void>>
    },
    context?: ToolHostContext
  ): Promise<void> {
    const key = [
      components.generation,
      context?.extensionToolCatalogEpoch?.fingerprint ?? '',
      context?.workspace ?? ''
    ].join(':')
    const existing = components.preparations.get(key)
    if (existing) return existing

    const preparation = Promise.resolve().then(() => components.prepare?.(context))
    components.preparations.set(key, preparation)
    void preparation.catch(() => components.preparations.delete(key))
    return preparation
  }

  private pruneTurnComponents(now = Date.now()): void {
    const staleBefore = now - 6 * 60 * 60 * 1_000
    for (const [turnId, components] of this.turnComponents) {
      if (components.touchedAt < staleBefore) this.turnComponents.delete(turnId)
    }
    if (this.turnComponents.size <= 4_000) return
    const oldest = [...this.turnComponents.entries()]
      .sort((left, right) => left[1].touchedAt - right[1].touchedAt)
      .slice(0, this.turnComponents.size - 2_000)
    for (const [turnId] of oldest) this.turnComponents.delete(turnId)
  }

  /** Preserve the lease gate before hooks for static tools, after effective classification for gateways. */
  private async awaitToolLease(tool: LocalTool, context: ToolHostContext): Promise<void> {
    if (tool.sideEffect === 'read-only' || !this.leaseAuthority) return
    const authority = await awaitLeaseAuthorityForSideEffectingTool({
      authority: this.leaseAuthority, threadId: context.threadId, signal: context.abortSignal
    })
    if (authority === 'lost') {
      throw context.abortSignal.reason ?? new Error('thread execution lease lost during renewal grace')
    }
  }

  private runtimePolicyBlock(
    tool: LocalTool,
    call: ToolCallLike,
    context: ToolHostContext,
    provider: Pick<ToolProviderPolicy, 'id' | 'kind'>
  ): SandboxBlock | { code: 'approval_policy_blocked'; message: string } | null {
    const sandboxBlock = sandboxBlockForTool(
      { name: call.toolName, toolKind: call.toolKind ?? tool.toolKind },
      context,
      provider
    )
    if (sandboxBlock) return sandboxBlock
    if (this.isInteractiveGuiGateTool(call.toolName)) return null
    if (context.approvalPolicy !== 'never') return null
    if (tool.policy === 'never' || isUnattendedRoomRead(tool, provider, context)) return null
    return {
      code: 'approval_policy_blocked',
      message: `tool ${call.toolName} is disabled by runtime approval policy`
    }
  }

  private requiresApproval(tool: LocalTool, call: ToolCallLike, context: ToolHostContext): boolean {
    if (this.isInteractiveGuiGateTool(call.toolName)) return false
    if (tool.policy === 'never' || context.approvalPolicy === 'never') return false
    switch (context.approvalPolicy) {
      case 'always':
        return true
      case 'auto':
        return false
      case 'on-request':
      case 'suggest':
        return tool.policy !== 'auto'
      case 'untrusted':
        if (tool.policy === 'auto') return !this.allowList.has(call.toolName)
        return true
    }
  }

  private isInteractiveGuiGateTool(toolName: string): boolean {
    return toolName === 'user_input' || toolName === 'request_user_input'
  }

  private completedToolResult(
    context: ToolHostContext,
    call: ToolCallLike,
    tool: LocalTool,
    output: unknown,
    isError?: boolean,
    meta?: Record<string, unknown>
  ): TurnItem {
    return makeToolResultItem({
      id: `item_${call.callId}`,
      turnId: context.turnId,
      threadId: context.threadId,
      callId: call.callId,
      toolName: call.toolName,
      toolKind: call.toolKind ?? tool.toolKind,
      output,
      isError,
      ...(meta ? { meta } : {})
    })
  }

  private errorToolResult(
    context: ToolHostContext,
    call: ToolCallLike,
    tool: LocalTool,
    message: string,
    code: string,
    details: Record<string, unknown> = {}
  ): TurnItem {
    return makeToolResultItem({
      id: `item_${call.callId}`,
      turnId: context.turnId,
      threadId: context.threadId,
      callId: call.callId,
      toolName: call.toolName,
      toolKind: call.toolKind ?? tool.toolKind,
      output: { ...details, code, error: message },
      isError: true
    })
  }

  /** Tool builder helper for tests and feature scripts. */
  static defineTool(
    tool: Omit<LocalTool, 'policy' | 'toolKind'> & {
      policy?: LocalTool['policy']
      toolKind?: LocalTool['toolKind']
    }
  ): LocalTool {
    return {
      policy: tool.policy ?? 'on-request',
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      toolKind: tool.toolKind ?? 'tool_call',
      ...(tool.sideEffect ? { sideEffect: tool.sideEffect } : {}),
      ...(tool.effects ? { effects: { ...tool.effects } } : {}),
      ...(tool.classifyCall ? { classifyCall: tool.classifyCall } : {}),
      ...(tool.buildApprovalAction ? { buildApprovalAction: tool.buildApprovalAction } : {}),
      ...(tool.buildApprovalSummary ? { buildApprovalSummary: tool.buildApprovalSummary } : {}),
      execute: tool.execute,
      ...(tool.modelAdvertised === false ? { modelAdvertised: false } : {}),
      ...(tool.shouldAdvertise ? { shouldAdvertise: tool.shouldAdvertise } : {}),
      ...(tool.normalizeArguments ? { normalizeArguments: tool.normalizeArguments } : {}),
      ...(tool.requiresExplicitApproval
        ? { requiresExplicitApproval: tool.requiresExplicitApproval }
        : {}),
      ...(tool.requiresApprovalInFullAccess
        ? { requiresApprovalInFullAccess: true }
        : {}),
      ...(tool.externalWritePathArguments?.length
        ? { externalWritePathArguments: [...tool.externalWritePathArguments] }
        : {})
    }
  }
}
