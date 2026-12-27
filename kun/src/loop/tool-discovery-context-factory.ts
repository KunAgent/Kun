import { contextMemoryPolicy } from '../ports/memory-tool-policy.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import type { ToolTurnContextInput } from './turn-execution-types.js'
import type { InteractiveToolBridge } from './interactive-tool-bridge.js'
import { KUN_GMAIL_LOCAL_PROVIDER_ID } from '../gmail/tool-policy.js'

export type ToolDiscoveryContextFactoryDeps = {
  memoryEnabled: boolean
  memoryScopes?: readonly string[]
  allowedProviderIds?: readonly string[]
  allowedSkillIds?: readonly string[]
  allowedReadPaths?: readonly string[]
  allowHostReads?: boolean
  allowedWritePaths?: readonly string[]
  allowedArtifactIds?: readonly string[]
  blockedProviderIds?: readonly string[]
  blockedToolNames?: readonly string[]
  blockedSkillIds?: readonly string[]
  runtimeDataDir?: string
  fastContext?: boolean
  fastContextScopeId?: string
  fastContextTaskCount?: number
  interactiveToolBridge: Pick<InteractiveToolBridge, 'awaitUserInput'>
}

/**
 * Build the context used only to advertise a turn's available tool schema.
 *
 * Discovery must never register an approval gate: listTools may inspect the
 * callback but must not make an approval observable. The execution context is
 * intentionally built by a separate factory, where approval side effects are
 * explicit and persisted.
 */
export function createToolDiscoveryContext(
  input: ToolTurnContextInput,
  deps: ToolDiscoveryContextFactoryDeps
): ToolHostContext {
  return {
    threadId: input.threadId,
    turnId: input.turnId,
    workspace: input.workspace,
    ...(input.attachmentAliases !== undefined ? { attachmentAliases: input.attachmentAliases } : {}),
    ...(input.orchestration ? { orchestration: input.orchestration } : {}),
    ...(input.messageSource && input.messageSource !== 'design_continuation'
      ? { messageSource: input.messageSource }
      : {}),
    ...(input.subagentResume ? { subagentResume: input.subagentResume } : {}),
    ...(input.additionalWorkspaces?.length ? { additionalWorkspaces: input.additionalWorkspaces } : {}),
    ...(input.knowledgeBases?.length ? { knowledgeBases: input.knowledgeBases } : {}),
    clientSurface: input.clientSurface,
    threadMode: input.threadMode,
    ...(input.activePlanContext ? { guiPlan: input.activePlanContext } : {}),
    ...(input.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
    ...(input.guiExcalidrawCanvas ? { guiExcalidrawCanvas: true } : {}),
    ...(input.guiDesignMode ? { guiDesignMode: true } : {}),
    ...(input.designPreviewOnly ? { designPreviewOnly: true } : {}),
    agentSurface: input.agentSurface ?? 'code',
    ...(input.guiDesignArtifact ? { guiDesignArtifact: input.guiDesignArtifact } : {}),
    ...(input.imContext ? { imContext: true } : {}),
    model: input.modelCapabilities,
    // This host-reserved route has no routing/failover, so its discovery fence is already exact.
    ...(input.modelProviderId === KUN_GMAIL_LOCAL_PROVIDER_ID ? { modelProviderId: KUN_GMAIL_LOCAL_PROVIDER_ID } : {}),
    ...(input.harnessId ? { harnessId: input.harnessId } : {}),
    ...(input.workspaceMode ? { workspaceMode: input.workspaceMode } : {}),
    ...(input.collaborationEnabled !== undefined
      ? { collaborationEnabled: input.collaborationEnabled } : {}),
    ...(input.collaborationEverEnabled !== undefined
      ? { collaborationEverEnabled: input.collaborationEverEnabled } : {}),
    ...(input.executionTaskToolsRequested ? { executionTaskToolsRequested: true } : {}),
    ...(input.ultraPlanning ? { ultraPlanning: true } : {}),
    ...(input.executionUnitKind ? { executionUnitKind: input.executionUnitKind } : {}),
    actingModelRoute: input.actingModelRoute,
    activeSkillIds: input.activeSkillIds,
    memoryPolicy: contextMemoryPolicy(deps, input.memoryPolicy),
    delegationPolicy: { enabled: false },
    ...(input.allowedToolNames ? { allowedToolNames: input.allowedToolNames } : {}),
    ...(input.extensionToolCatalogEpoch
      ? { extensionToolCatalogEpoch: input.extensionToolCatalogEpoch }
      : {}),
    ...(deps.allowedProviderIds ? { allowedProviderIds: deps.allowedProviderIds } : {}),
    ...(deps.allowedSkillIds ? { allowedSkillIds: deps.allowedSkillIds } : {}),
    ...(deps.allowedReadPaths ? { allowedReadPaths: deps.allowedReadPaths } : {}),
    ...(deps.allowHostReads ? { allowHostReads: true } : {}),
    ...(deps.allowedWritePaths ? { allowedWritePaths: deps.allowedWritePaths } : {}),
    ...(deps.allowedArtifactIds ? { allowedArtifactIds: deps.allowedArtifactIds } : {}),
    ...(deps.blockedProviderIds ? { blockedProviderIds: deps.blockedProviderIds } : {}),
    ...(deps.blockedToolNames ? { blockedToolNames: deps.blockedToolNames } : {}),
    ...(deps.blockedSkillIds ? { blockedSkillIds: deps.blockedSkillIds } : {}),
    approvalPolicy: input.approvalPolicy,
    approvalReviewer: input.approvalReviewer,
    sandboxMode: input.sandboxMode,
    ...(deps.runtimeDataDir ? { runtimeDataDir: deps.runtimeDataDir } : {}),
    ...(deps.fastContext ? { fastContext: true } : {}),
    ...(deps.fastContextScopeId ? { fastContextScopeId: deps.fastContextScopeId } : {}),
    ...(deps.fastContextTaskCount ? { fastContextTaskCount: deps.fastContextTaskCount } : {}),
    abortSignal: input.signal,
    // A tool schema lookup is not tool execution. Retain the existing inert
    // deny-closed callback so enumeration cannot mint execution authority or
    // create a real approval request merely by inspecting schemas.
    awaitApproval: async () => 'deny',
    ...(input.userInputDisabled
      ? {}
      : {
          awaitUserInput: (request) => deps.interactiveToolBridge.awaitUserInput({
            threadId: input.threadId,
            turnId: input.turnId,
            input: request,
            signal: input.signal
          })
        })
  }
}
