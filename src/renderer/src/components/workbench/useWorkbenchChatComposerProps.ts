import { useEffect, useMemo, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { QueuedUserMessage } from '../../store/chat-store-types'
import { setComposerDraft } from '../../store/composer-draft-store'
import {
  canGuideQueuedMessage,
  queuedMessageMatchesRunningTurn
} from '../../store/queued-message-guidance'
import { useChatStore } from '../../store/chat-store'
import { assertQueueEditAccount } from '../../store/queue-edit-handoff'
import { canRestoreQueuedMessageToComposer, queuedMessageEditBlockReason, queuedMessageComposerRestoreText } from '../../store/queued-message-edit'
import type { WorkbenchChatStageProps } from './WorkbenchChatStage'

type ComposerProps = WorkbenchChatStageProps['composerProps']

type UseWorkbenchChatComposerPropsInput = {
  composerMode: ComposerProps['mode']
  autoPlanBuildEnabled: boolean
  setComposerMode: ComposerProps['setMode']
  taskSurface: NonNullable<ComposerProps['taskSurface']>
  taskSurfaceLocked: boolean
  taskSurfaceTransitioning: boolean
  designTaskProfile: NonNullable<ComposerProps['designTaskProfile']>
  designProfileLocked: boolean
  imageGenerationEnabled?: boolean
  imageGenerationAvailable: boolean
  imageGenerationReason?: string
  onTaskSurfaceChange: NonNullable<ComposerProps['onTaskSurfaceChange']>
  onDesignTaskProfileChange: NonNullable<ComposerProps['onDesignTaskProfileChange']>
  onConfigureImageGeneration: NonNullable<ComposerProps['onConfigureImageGeneration']>
  composerOrchestration: NonNullable<ComposerProps['orchestration']>
  graphEnabled: boolean
  setComposerOrchestration: NonNullable<ComposerProps['onOrchestrationChange']>
  openGraph: NonNullable<ComposerProps['onOpenGraph']>
  openGraphChild: NonNullable<ComposerProps['onOpenGraphChild']>
  busy: boolean
  currentTurnOrchestration: ComposerProps['currentTurnOrchestration']
  route: string
  runtimeReady: boolean
  activeThreadId: string | null
  activeClawChannelId: string | null
  activeClawChannelModel: string | undefined
  composerModel: string
  composerProviderId: string | undefined
  composerPickList: ComposerProps['composerPickList']
  composerModelGroups: ComposerProps['composerModelGroups']
  composerReasoningEffort: ComposerProps['composerReasoningEffort']
  composerFastMode: NonNullable<ComposerProps['composerFastMode']>
  composerPersonaId: NonNullable<ComposerProps['composerPersonaId']>
  composerPersonaEnabled: boolean
  codeAgentPresets: NonNullable<ComposerProps['codeAgentPresets']>
  setComposerPersonaId: NonNullable<ComposerProps['onComposerPersonaChange']>
  setComposerReasoningEffort: ComposerProps['onComposerReasoningEffortChange']
  setComposerFastMode: NonNullable<ComposerProps['onComposerFastModeChange']>
  setClawChannelModel: (channelId: string, modelId: string, providerId?: string) => void | Promise<unknown>
  setComposerModel: (modelId: string, providerId?: string) => void
  openProvidersSettings: () => void
  handleSend: ComposerProps['onSend']
  composerAttachments: ComposerProps['attachments']
  contextChips: ComposerProps['contextChips']
  removeContextChip: ComposerProps['onRemoveContextChip']
  attachmentUploadEnabled: boolean
  attachmentUploadBusy: boolean
  attachmentUploadError: string | null
  activeSddDraft: boolean
  composerFileReferences: ComposerProps['fileReferences']
  extraFileMentionCandidates: ComposerProps['extraFileMentionCandidates']
  webAccessAvailable: boolean
  composerExecutionSettings: ComposerProps['executionSettings']
  composerExecutionApplying: boolean
  runtimeSkills: ComposerProps['skillCommands']
  disabledSkillIds: ComposerProps['disabledSkillIds']
  handlePickAttachments: NonNullable<ComposerProps['onPickAttachments']>
  handlePasteClipboardImage: NonNullable<ComposerProps['onPasteClipboardImage']>
  handlePasteLongText: NonNullable<ComposerProps['onPasteLongText']>
  removeComposerAttachment: ComposerProps['onRemoveAttachment']
  addComposerFileReference: NonNullable<ComposerProps['onAddFileReference']>
  pickComposerFileReferences: () => void | Promise<unknown>
  openFileTreeSidePanel: () => void
  openDesignFileTreeSidePanel: () => void
  removeComposerFileReference: NonNullable<ComposerProps['onRemoveFileReference']>
  restoreComposerAttachments: (attachments: readonly import('../../agent/types').AttachmentReference[]) => void | Promise<void>
  queuedMessages: QueuedUserMessage[]
  removeQueuedMessage: ComposerProps['onRemoveQueuedMessage']
  guideQueuedMessage: NonNullable<ComposerProps['onGuideQueuedMessage']>
  interrupt: ComposerProps['onInterrupt']
  handleGuiPlanCommand: () => void | Promise<unknown>
  useWorktreePool: boolean
  worktreeBranch: string
  setWorktreeBranch: Dispatch<SetStateAction<string>>
  setUseWorktreePool: Dispatch<SetStateAction<boolean>>
  createThread: (options: {
    workspaceRoot?: string
    forceNew?: boolean
    agentSurface?: 'code'
  }) => void | Promise<unknown>
  activeSkillWorkspace: string
  reviewActiveThread: NonNullable<ComposerProps['onReviewCommand']>
  updateComposerExecutionSettings: NonNullable<ComposerProps['onExecutionSettingsChange']>
  spawnSideConversation: (seedText: string) => void | Promise<unknown>
  openSideConversationDraft: () => void
  openSideConversationsTab: () => void
  startNewSddRequirement: NonNullable<ComposerProps['onNewRequirement']>
}

export function useWorkbenchChatComposerProps({
  composerMode,
  autoPlanBuildEnabled,
  setComposerMode,
  taskSurface,
  taskSurfaceLocked,
  taskSurfaceTransitioning,
  designTaskProfile,
  designProfileLocked,
  imageGenerationEnabled,
  imageGenerationAvailable,
  imageGenerationReason,
  onTaskSurfaceChange,
  onDesignTaskProfileChange,
  onConfigureImageGeneration,
  composerOrchestration,
  graphEnabled,
  setComposerOrchestration,
  openGraph,
  openGraphChild,
  busy,
  currentTurnOrchestration,
  route,
  runtimeReady,
  activeThreadId,
  activeClawChannelId,
  activeClawChannelModel,
  composerModel,
  composerProviderId,
  composerPickList,
  composerModelGroups,
  composerReasoningEffort,
  composerFastMode,
  composerPersonaId,
  composerPersonaEnabled,
  codeAgentPresets,
  setComposerPersonaId,
  setComposerReasoningEffort,
  setComposerFastMode,
  setClawChannelModel,
  setComposerModel,
  openProvidersSettings,
  handleSend,
  composerAttachments,
  contextChips,
  removeContextChip,
  attachmentUploadEnabled,
  attachmentUploadBusy,
  attachmentUploadError,
  activeSddDraft,
  composerFileReferences,
  extraFileMentionCandidates,
  webAccessAvailable,
  composerExecutionSettings,
  composerExecutionApplying,
  runtimeSkills,
  disabledSkillIds,
  handlePickAttachments,
  handlePasteClipboardImage,
  handlePasteLongText,
  removeComposerAttachment,
  addComposerFileReference,
  pickComposerFileReferences,
  openFileTreeSidePanel,
  openDesignFileTreeSidePanel,
  removeComposerFileReference,
  restoreComposerAttachments,
  queuedMessages,
  removeQueuedMessage,
  guideQueuedMessage,
  interrupt,
  handleGuiPlanCommand,
  useWorktreePool,
  worktreeBranch,
  setWorktreeBranch,
  setUseWorktreePool,
  createThread,
  activeSkillWorkspace,
  reviewActiveThread,
  updateComposerExecutionSettings,
  spawnSideConversation,
  openSideConversationDraft,
  openSideConversationsTab,
  startNewSddRequirement
}: UseWorkbenchChatComposerPropsInput): ComposerProps {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const runningTurnMeta = useChatStore((state) => {
    const runningUser = state.blocks.find((block) => block.kind === 'user' && (
      block.id === state.currentTurnUserId || block.turnId === state.currentTurnId
    ))
    return runningUser?.kind === 'user' ? runningUser.meta : undefined
  })
  const restoreQueuedMessage = useChatStore((s) => s.restoreQueuedMessage)
  const composerSpeedTier = useChatStore((s) => s.composerSpeedTier)
  const setComposerSpeedTier = useChatStore((s) => s.setComposerSpeedTier)
  return useMemo(() => {
    const designTaskActive = route === 'chat' && !activeSddDraft && taskSurface === 'design'
    return ({
    mode: designTaskActive ? 'agent' : composerMode,
    autoPlanBuildEnabled: route === 'chat' && !activeSddDraft && taskSurface === 'code'
      ? autoPlanBuildEnabled
      : false,
    setMode: setComposerMode,
    taskSurface: route === 'chat' && !activeSddDraft ? taskSurface : undefined,
    taskSurfaceLocked,
    disabled: taskSurfaceTransitioning,
    designTaskProfile,
    designProfileLocked,
    ...(imageGenerationEnabled !== undefined ? { imageGenerationEnabled } : {}),
    imageGenerationAvailable,
    ...(imageGenerationReason ? { imageGenerationReason } : {}),
    onTaskSurfaceChange,
    onDesignTaskProfileChange,
    onConfigureImageGeneration,
    orchestration: designTaskActive ? 'direct' : composerOrchestration,
    graphEnabled: designTaskActive ? false : graphEnabled,
    onOrchestrationChange: designTaskActive ? undefined : setComposerOrchestration,
    onOpenGraph: designTaskActive ? undefined : openGraph,
    onOpenGraphChild: designTaskActive ? undefined : openGraphChild,
    busy,
    currentTurnOrchestration,
    runtimeReady,
    hasActiveThread: Boolean(activeThreadId),
    composerModel: route === 'claw' ? activeClawChannelModel ?? 'auto' : composerModel,
    composerProviderId: route === 'chat' ? composerProviderId : undefined,
    composerPickList,
    composerModelGroups,
    composerReasoningEffort: route === 'chat' || route === 'claw' ? composerReasoningEffort : undefined,
    composerFastMode: route === 'chat' && !activeSddDraft ? composerFastMode : undefined,
    composerSpeedTier: route === 'chat' && !activeSddDraft ? composerSpeedTier : undefined,
    onComposerSpeedTierChange: route === 'chat' && !activeSddDraft ? setComposerSpeedTier : undefined,
    modelControlVariant: route === 'chat' && !activeSddDraft ? 'split' : 'combined',
    onComposerModelChange: (modelId, providerId) => {
      if (route === 'claw' && activeClawChannelId) {
        void setClawChannelModel(activeClawChannelId, modelId, providerId)
        return
      }
      setComposerModel(modelId, providerId)
    },
    onComposerReasoningEffortChange: route === 'chat' || route === 'claw'
      ? setComposerReasoningEffort
      : undefined,
    onComposerFastModeChange: route === 'chat' && !activeSddDraft
      ? setComposerFastMode
      : undefined,
    onConfigureProviders: openProvidersSettings,
    onSend: handleSend,
    attachments: composerAttachments,
    contextChips,
    onRemoveContextChip: removeContextChip,
    attachmentUploadEnabled,
    attachmentUploadBusy,
    attachmentUploadError,
    fileReferenceEnabled: route === 'chat' && !activeSddDraft,
    fileReferences: composerFileReferences,
    extraFileMentionCandidates,
    webAccessAvailable,
    executionSettings: composerExecutionSettings,
    executionSettingsApplying: composerExecutionApplying,
    skillCommands: runtimeSkills,
    disabledSkillIds,
    onPickAttachments: (files) => void handlePickAttachments(files),
    onPasteClipboardImage: (options) => void handlePasteClipboardImage(options),
    onPasteLongText: (text) => void handlePasteLongText(text),
    onRemoveAttachment: removeComposerAttachment,
    onAddFileReference: addComposerFileReference,
    onPickFileReferences: () => void pickComposerFileReferences(),
    onOpenFileReferencePicker: openFileTreeSidePanel,
    onOpenDesignReferencePicker: openDesignFileTreeSidePanel,
    onRemoveFileReference: removeComposerFileReference,
    queuedMessages: queuedMessages.map((message) => ({
      id: message.id,
      text: message.text,
      ...(message.steeringRequest ? { steeringRequest: message.steeringRequest } : {}),
      ...(message.deliveryState ? { deliveryState: message.deliveryState } : {}),
      ...(message.waitForRuntimeAdmission ? { waitForRuntimeAdmission: true } : {}),
      ...(message.deliveryTurnId ? { deliveryTurnId: message.deliveryTurnId } : {}),
      ...(message.deliveryUserMessageItemId
        ? { deliveryUserMessageItemId: message.deliveryUserMessageItemId }
        : {}),
      ...(message.displayText ? { displayText: message.displayText } : {}),
      ...(message.errorCode ? { errorCode: message.errorCode } : {}),
      ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
      ...(message.mode ? { mode: message.mode } : {}),
      ...(message.model ? { model: message.model } : {}),
      ...(message.reasoningEffort ? { reasoningEffort: message.reasoningEffort } : {}),
      ...(message.approvalPolicy ? { approvalPolicy: message.approvalPolicy } : {}),
      ...(message.sandboxMode ? { sandboxMode: message.sandboxMode } : {}),
      ...(message.approvalReviewer ? { approvalReviewer: message.approvalReviewer } : {}),
      ...(message.guiPlan ? { guiPlan: message.guiPlan } : {}),
      ...(message.attachmentIds?.length ? { attachmentIds: message.attachmentIds } : {}),
      ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      ...(message.fileReferences?.length ? { fileReferences: message.fileReferences } : {}),
      ...(message.composerContexts?.length ? { composerContexts: message.composerContexts } : {}),
      ...(message.guiDesignCanvas ? { guiDesignCanvas: true } : {}),
      ...(message.guiDesignMode ? { guiDesignMode: true } : {}),
      ...(message.guiDesignArtifact ? { guiDesignArtifact: message.guiDesignArtifact } : {}),
      ...(message.writeContext ? { writeContext: message.writeContext } : {}),
      ...(message.scheduledFor ? { scheduledFor: message.scheduledFor } : {}),
      ...(message.scheduleTimeZone ? { scheduleTimeZone: message.scheduleTimeZone } : {}),
      ...(message.scheduleMissedPolicy ? { scheduleMissedPolicy: message.scheduleMissedPolicy } : {}),
      ...(message.scheduleMissedAt ? { scheduleMissedAt: message.scheduleMissedAt } : {}),
      editIntent: message.editIntent,
      composerRestoreBlockReason: queuedMessageEditBlockReason(message),
      composerRestoreEligible: canRestoreQueuedMessageToComposer(message),
      guidanceEligible: !message.scheduledFor &&
        canGuideQueuedMessage(message) &&
        queuedMessageMatchesRunningTurn(message, runningTurnMeta)
    })),
    onRemoveQueuedMessage: removeQueuedMessage,
    onRestoreQueuedMessageToComposer: async (id) => {
      const restored = await restoreQueuedMessage(id, async (message) => {
        const inScope = (): boolean => {
          const state = useChatStore.getState()
          return mounted.current && state.activeThreadId === activeThreadId && state.route === route
        }
        if (!inScope()) return false
        if (message.attachments?.length) await restoreComposerAttachments(message.attachments)
        if (!inScope()) return false
        assertQueueEditAccount(message, useChatStore.getState)
        // Restore the frozen selection, not whichever provider is selected now.
        if (message.mode === 'agent' || message.mode === 'auto' || message.mode === 'plan') setComposerMode(message.mode)
        if (message.model?.trim()) setComposerModel(message.model.trim(), message.providerId)
        if (message.serviceTier === 'ultrafast') setComposerSpeedTier('ultrafast')
        else setComposerFastMode(message.serviceTier === 'priority')
        if (message.reasoningEffort && setComposerReasoningEffort) {
          setComposerReasoningEffort(
            message.reasoningEffort as Parameters<NonNullable<typeof setComposerReasoningEffort>>[0]
          )
        }
        if (message.approvalPolicy || message.sandboxMode || message.approvalReviewer) {
          await updateComposerExecutionSettings({
            ...(message.approvalPolicy ? { approvalPolicy: message.approvalPolicy } : {}),
            ...(message.sandboxMode ? { sandboxMode: message.sandboxMode } : {}),
            ...(message.approvalReviewer ? { approvalReviewer: message.approvalReviewer } : {})
          })
        }
        if (!inScope()) return false
        assertQueueEditAccount(message, useChatStore.getState)
        const text = queuedMessageComposerRestoreText(message)
        setComposerDraft((current) => !text || current === text || current.endsWith(`\n${text}`)
          ? current : current.trim() ? `${current.replace(/\s+$/, '')}\n${text}` : text)
        return true
      })
      return Boolean(restored)
    },
    onGuideQueuedMessage: guideQueuedMessage,
    onInterrupt: (options) => void interrupt(options),
    onPlanCommand: designTaskActive ? undefined : () => void handleGuiPlanCommand(),
    useWorktreePool,
    worktreeBranch,
    onWorktreeBranchChange: setWorktreeBranch,
    onToggleWorktreeMode: () => setUseWorktreePool((value: boolean) => !value),
    // `/new` is the keyboard form of New session: it lands on a reusable empty
    // thread instead of stacking another empty row beside it.
    onNewCommand: () => void createThread({
      workspaceRoot: activeSkillWorkspace,
      agentSurface: 'code'
    }),
    onNewRequirement:
      route === 'chat' && !activeSddDraft && taskSurface === 'code'
        ? () => void startNewSddRequirement()
        : undefined,
    onReviewCommand: reviewActiveThread,
    onExecutionSettingsChange: updateComposerExecutionSettings,
    // Personas are Code-mode only: Write has its own agent presets, and SDD
    // drafts run a fixed prompt contract.
    composerPersonaId:
      route === 'chat' && !activeSddDraft && taskSurface === 'code' && composerPersonaEnabled ? composerPersonaId : undefined,
    codeAgentPresets:
      route === 'chat' && !activeSddDraft && taskSurface === 'code' && composerPersonaEnabled ? codeAgentPresets : undefined,
    onComposerPersonaChange:
      route === 'chat' && !activeSddDraft && taskSurface === 'code' && composerPersonaEnabled
        ? setComposerPersonaId
        : undefined,
    onBtwCommand: (seedText) => {
      if (seedText?.trim()) {
        void spawnSideConversation(seedText)
      } else {
        openSideConversationDraft()
      }
      if (activeThreadId) openSideConversationsTab()
    }
  })
  }, [
    activeClawChannelId,
    codeAgentPresets,
    composerPersonaId,
    composerPersonaEnabled,
    setComposerPersonaId,
    activeClawChannelModel,
    activeSddDraft,
    activeSkillWorkspace,
    activeThreadId,
    taskSurface,
    taskSurfaceLocked,
    designProfileLocked,
    taskSurfaceTransitioning,
    designTaskProfile,
    imageGenerationEnabled,
    imageGenerationAvailable,
    imageGenerationReason,
    onTaskSurfaceChange,
    onDesignTaskProfileChange,
    onConfigureImageGeneration,
    addComposerFileReference,
    attachmentUploadBusy,
    attachmentUploadEnabled,
    attachmentUploadError,
    busy,
    composerAttachments,
    contextChips,
    composerExecutionApplying,
    composerExecutionSettings,
    extraFileMentionCandidates,
    composerFileReferences,
    composerMode,
    autoPlanBuildEnabled,
    composerOrchestration,
    composerModel,
    composerModelGroups,
    composerPickList,
    composerProviderId,
    composerReasoningEffort,
    composerFastMode,
    composerSpeedTier,
    setComposerSpeedTier,
    createThread,
    currentTurnOrchestration,
    disabledSkillIds,
    handleGuiPlanCommand,
    handlePasteClipboardImage,
    handlePasteLongText,
    handlePickAttachments,
    handleSend,
    guideQueuedMessage,
    restoreComposerAttachments,
    restoreQueuedMessage,
    graphEnabled,
    interrupt,
    openDesignFileTreeSidePanel,
    openFileTreeSidePanel,
    openGraph,
    openGraphChild,
    openProvidersSettings,
    openSideConversationDraft,
    openSideConversationsTab,
    pickComposerFileReferences,
    queuedMessages,
    removeComposerAttachment,
    removeContextChip,
    removeComposerFileReference,
    removeQueuedMessage,
    reviewActiveThread,
    runningTurnMeta,
    route,
    runtimeReady,
    runtimeSkills,
    setClawChannelModel,
    setComposerMode,
    setComposerOrchestration,
    setComposerModel,
    setComposerReasoningEffort,
    setComposerFastMode,
    setUseWorktreePool,
    setWorktreeBranch,
    spawnSideConversation,
    startNewSddRequirement,
    updateComposerExecutionSettings,
    useWorktreePool,
    webAccessAvailable,
    worktreeBranch
  ])
}
