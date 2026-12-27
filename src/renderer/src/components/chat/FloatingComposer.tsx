import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import {
  ImagePlus,
  Loader2,
  Monitor,
  Paperclip,
  PauseCircle,
  PlayCircle,
  Share2,
  Square,
  Target,
  Trash2,
  Type as TypeIcon,
  X
} from 'lucide-react'
import {
  KubaiBarChart as BarChart3,
  KubaiBot as Bot,
  KubaiFileText as FileText,
  KubaiFolder as Folder,
  KubaiListTodo as ListTodo,
  KubaiMic as Mic,
  KubaiPlus as Plus,
  KubaiPuzzle as Puzzle,
  KubaiSend as Send,
  KubaiSparkles as Sparkles,
  KubaiSquarePen as Pencil
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { useActiveThreadMayHaveUsage, useChatStore } from '../../store/chat-store'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { isComposerDirectoryReference } from '../../lib/composer-file-references'
import {
  buildResearchPrompt,
  COMPOSER_FOCUS_REQUEST_EVENT,
  getGoalPanelDraftObjective,
  getSlashQuery,
  parseBtwCommand,
  parseCompactCommand,
  parseGoalCommand,
  parseNewCommand,
  parseResearchCommand,
  parseReviewCommand,
  swarmCommandHint
} from './floating-composer-commands'
import {
  formatCompactNumber,
  formatCost,
  formatPercent,
  primaryCacheHitRate,
  formatTtftSeconds,
  formatTps,
  mergeLiveThreadUsage,
  useThreadUsageState
} from '../../hooks/use-thread-usage'
import { FloatingComposerContextCapacity } from './FloatingComposerContextCapacity'
import { FloatingComposerUsageHistory } from './FloatingComposerUsageHistory'
import { GitBranchPicker } from './GitBranchPicker'
import { WorkspaceProjectPicker } from './WorkspaceProjectPicker'
import { FloatingComposerModelPicker } from './FloatingComposerModelPicker'
import { FloatingComposerAgentPicker } from './FloatingComposerAgentPicker'
import { FloatingComposerIsolationPicker } from './FloatingComposerIsolationPicker'
import { FloatingComposerUserInputPanel } from './FloatingComposerUserInputPanel'
import { useComposerUserInput, type PendingUserInputBlock } from './use-composer-user-input'
import { selectLivePendingUserInput } from './user-input-panel-logic'
import { FloatingComposerQueuedMessages } from './FloatingComposerQueuedMessages'
import { FloatingComposerExecutionPicker } from './FloatingComposerExecutionPicker'
import { FloatingComposerActionMenu } from './FloatingComposerActionMenu'
import { resolveCodeAgentPreset } from './code-agent-presets'
import {
  FloatingComposerAttachments,
  handleComposerImagePaste
} from './FloatingComposerAttachments'
import { useComposerDraft } from './use-composer-draft'
import { composerPredictionMessages, useComposerPrediction } from './composer-prediction'
import { useComposerPredictionTurn } from '../../store/composer-prediction-turns'
import { useComposerInputHistory } from './use-composer-input-history'
import { useSpeechToTextSettings, useVoiceDictation } from './use-voice-dictation'
import { useComposerPromptEnhance } from './use-composer-prompt-enhance'
import { VoiceRecordingStrip } from './VoiceRecordingStrip'
import { useComposerFileMentions } from './use-composer-file-mentions'
import { FloatingComposerFileMentionMenu } from './FloatingComposerFileMentionMenu'
import { findNativeCompactCommand, useComposerSlashCommandMenu } from './use-composer-slash-command-menu'
import { useAdeComposerControls } from './use-ade-composer-controls'
import { useCodeCollaboration } from './use-code-collaboration'
import { useComposerAutopilot } from './use-composer-autopilot'
import { FloatingComposerSlashCommandMenu } from './FloatingComposerSlashCommandMenu'
import { FloatingComposerAboveInputStack } from './FloatingComposerAboveInputStack'
import { canAcceptComposerFileDrop, routeComposerFileDrop } from './composer-file-drop'
import { useComposerSendKeySetting } from '../../lib/composer-send-key-settings'
import { isComposerSendHotkey } from '@shared/app-settings'
import { selectGraphPlanningCorrectionDraft, useGraphStore } from '../../graph/graph-store'
import { isAgentTreeGoal } from '../../../../../kun/src/shared/ultra-routing'
import {
  EMPTY_ATTACHMENTS,
  EMPTY_CONTEXT_CHIPS,
  EMPTY_FILE_REFERENCES,
  EMPTY_MODEL_GROUPS,
  EMPTY_SKILL_COMMANDS,
  codeExecutionControlsAvailable,
  listPendingComposerApprovals,
  resolveComposerPrimaryActionKind,
  shouldShowGoalFloater,
  shouldShowUsageHistory,
  shouldShowVoiceDictation,
  shouldShowWorkspaceControls,
  shouldSurfaceComposerUserInput,
  type FloatingComposerProps
} from './floating-composer-policy'
import { useFloatingComposerActions } from './use-floating-composer-actions'
import { useGoalElapsedLabel } from './use-goal-elapsed'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'
import { FloatingComposerApprovalPanel } from './FloatingComposerApprovalPanel'
import { FloatingComposerStackView } from './FloatingComposerStackView'
import { ThreadAgentRecovery } from './ThreadAgentRecovery'
import { useComposerInterrupt } from './use-composer-interrupt'
import { FloatingComposerTaskProfile } from './FloatingComposerTaskProfile'
import { FloatingComposerTaskSurfacePicker } from './FloatingComposerTaskSurfacePicker'
import type { ScheduledSendSelection } from './ScheduledSendPopover'
export * from './floating-composer-public'

export function FloatingComposer({
  predictionContext,
  variant = 'default',
  workspaceRootOverride,
  activeThreadIdOverride,
  userInputBlocksOverride,
  onResolveUserInput,
  input,
  setInput,
  mode,
  setMode,
  taskSurface, taskSurfaceLocked = false, emptyTaskLayout = false, designTaskProfile, placeholderOverride, agentSwitcher = false,
  autoPlanBuildEnabled = false,
  designProfileLocked = false,
  imageGenerationEnabled, imageGenerationAvailable = false, imageGenerationReason,
  onTaskSurfaceChange, onDesignTaskProfileChange, onConfigureImageGeneration,
  orchestration = 'direct',
  graphEnabled = false,
  onOrchestrationChange,
  onOpenGraph,
  onOpenGraphChild,
  disabled = false,
  disabledReason,
  busy,
  currentTurnOrchestration = null,
  runtimeReady,
  hasActiveThread,
  composerModel,
  composerProviderId,
  composerPickList,
  composerModelGroups = EMPTY_MODEL_GROUPS,
  composerReasoningEffort,
  composerFastMode,
  composerSpeedTier,
  composerPersonaId,
  codeAgentPresets,
  showProviderInModelLabel = false,
  onComposerModelChange,
  onComposerReasoningEffortChange,
  onComposerFastModeChange,
  onComposerSpeedTierChange,
  onComposerPersonaChange,
  onConfigureProviders,
  hideModelPicker = false,
  modelPickerMode = 'select',
  modelControlVariant = 'combined',
  queuedMessages,
  onRemoveQueuedMessage,
  onRestoreQueuedMessageToComposer,
  onReorderQueuedMessage, onResumeQueuedMessages,
  onGuideQueuedMessage,
  onSendScheduledMessageNow,
  onRescheduleQueuedMessage,
  attachments = EMPTY_ATTACHMENTS,
  attachmentUploadEnabled = false,
  attachmentUploadBusy = false,
  attachmentUploadError = null,
  contextChips = EMPTY_CONTEXT_CHIPS,
  fileReferenceEnabled = false,
  fileReferences = EMPTY_FILE_REFERENCES,
  extraFileMentionCandidates = EMPTY_FILE_REFERENCES,
  executionSettings = null,
  executionSettingsApplying = false,
  sideAgentControls,
  skillCommands = EMPTY_SKILL_COMMANDS,
  disabledSkillIds,
  onPickAttachments,
  onPasteClipboardImage,
  onPasteLongText,
  onRemoveAttachment,
  onRemoveContextChip,
  onAddFileReference,
  onPickFileReferences,
  onOpenFileReferencePicker,
  onOpenDesignReferencePicker,
  onRemoveFileReference,
  onSend,
  onInterrupt,
  onPlanCommand,
  onNewCommand,
  onNewRequirement,
  useWorktreePool = false,
  worktreeBranch = '',
  onWorktreeBranchChange,
  onToggleWorktreeMode,
  onReviewCommand,
  onExecutionSettingsChange,
  onBtwCommand,
  hideBtwCommand = false
}: FloatingComposerProps): ReactElement {
  const { t, i18n } = useTranslation('common')
  const composerSendKey = useComposerSendKeySetting()
  const route = useChatStore((s) => s.route)
  const workspaceRoot = useChatStore((s) => s.workspaceRoot)
  const storeActiveThreadId = useChatStore((s) => s.activeThreadId)
  const threadLoadingId = useChatStore((s) => s.threadLoadingId)
  const activeThreadId = activeThreadIdOverride === undefined
    ? storeActiveThreadId
    : activeThreadIdOverride
  const graphPlanningCorrectionDraft = useGraphStore((state) =>
    selectGraphPlanningCorrectionDraft(state.drafts, activeThreadId)
  )
  const usageRefreshKey = useChatStore((s) => s.usageRefreshKey)
  const threads = useChatStore((s) => s.threads)
  const compactActiveThread = useChatStore((s) => s.compactActiveThread)
  const forkActiveThread = useChatStore((s) => s.forkActiveThread)
  const archiveThread = useChatStore((s) => s.archiveThread)
  const activeThreadGoal = useChatStore((s) => s.activeThreadGoal)
  const activeThreadTodos = useChatStore((s) => s.activeThreadTodos)
  const setActiveThreadGoal = useChatStore((s) => s.setActiveThreadGoal)
  const setActiveThreadGoalStatus = useChatStore((s) => s.setActiveThreadGoalStatus)
  const clearActiveThreadGoal = useChatStore((s) => s.clearActiveThreadGoal)
  const clawChannels = useChatStore((s) => s.clawChannels)
  const activeClawChannelId = useChatStore((s) => s.activeClawChannelId)
  const blocks = useChatStore((s) => s.blocks)
  const resolveUserInput = useChatStore((s) => s.resolveUserInput)
  const storeReorderQueuedMessage = useChatStore((s) => s.reorderQueuedMessage)
  const storeResumeQueuedMessages = useChatStore((s) => s.resumePausedQueuedMessages)
  const storeSendScheduledMessageNow = useChatStore((s) => s.sendScheduledMessageNow)
  const storeRescheduleQueuedMessage = useChatStore((s) => s.rescheduleQueuedMessage)
  const openSettings = useChatStore((s) => s.openSettings)
  const compact = variant !== 'default'
  const side = variant === 'side'
  // The pending ask-user request for this composer's thread, surfaced as a
  // panel docked above the input. Thread-scoped rails (for example SDD and
  // side conversations) provide their own blocks + resolver because their
  // compact route would otherwise be mistaken for a duplicate main composer.
  const userInputBlocks = userInputBlocksOverride ?? blocks
  const canSurfaceUserInput =
    (userInputBlocksOverride !== undefined && onResolveUserInput !== undefined) ||
    (!side && shouldSurfaceComposerUserInput(route, compact))
  const pendingUserInputBlock = useMemo<PendingUserInputBlock | null>(() => {
    if (!canSurfaceUserInput) return null
    // Only surface a request the live runtime is actively awaiting. A stale
    // `pending` block rehydrated from a finished thread must not re-prompt the
    // user (issue #606) — resolving it would hit a dead gate.
    return selectLivePendingUserInput(userInputBlocks)
  }, [canSurfaceUserInput, userInputBlocks])
  const userInput = useComposerUserInput(
    pendingUserInputBlock,
    onResolveUserInput ?? resolveUserInput
  )
  // Pending runtime approvals dock above the composer on surfaces that own the
  // main thread.
  const pendingApprovals = useMemo(
    () => listPendingComposerApprovals({
      blocks, busy, compact, route, side,
      hasScopedBlocks: userInputBlocksOverride !== undefined
    }),
    [blocks, busy, compact, route, side, userInputBlocksOverride]
  )
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const { speechToText: speechToTextSettings, credentialReady: speechCredentialReady } =
    useSpeechToTextSettings()
  const dictationInputRef = useRef(input)
  useEffect(() => {
    dictationInputRef.current = input
  }, [input])
  const dictationPrimaryActionRef = useRef<(() => void) | null>(null)
  const sourceConfirmingRef = useRef(false)
  const [sourceConfirming, setSourceConfirming] = useState(false)
  const sourceConfirmationEpoch = useRef(0)
  const voiceSendEpoch = useRef(-1)
  const sourceSubmitRevision = useRef(0)
  const [, renderSourceSubmitRevision] = useState(0)
  const onSourceConfirmingChange = useCallback((confirming: boolean): void => {
    if (confirming && !sourceConfirmingRef.current) sourceConfirmationEpoch.current += 1
    sourceConfirmingRef.current = confirming
    setSourceConfirming(confirming)
  }, [])
  const onComposerSubmit = useCallback((): void => {
    sourceSubmitRevision.current += 1
    renderSourceSubmitRevision(sourceSubmitRevision.current)
  }, [])
  const dictation = useVoiceDictation({
    speechToText: speechToTextSettings,
    onText: (text, intent) => {
      const existing = dictationInputRef.current.replace(/\s+$/, '')
      setInput(existing ? `${existing} ${text}` : text)
      const epoch = voiceSendEpoch.current
      if (intent === 'send' && !sourceConfirmingRef.current && epoch === sourceConfirmationEpoch.current) {
        // Submit after the transcript reaches the controlled draft, but never
        // reuse a voice-send gesture interrupted by a source confirmation.
        window.setTimeout(() => {
          if (!sourceConfirmingRef.current && epoch === sourceConfirmationEpoch.current) {
            dictationPrimaryActionRef.current?.()
          }
        }, 0)
      }
    }
  })
  const onVoiceSend = (): void => {
    if (sourceConfirmingRef.current) return
    voiceSendEpoch.current = sourceConfirmationEpoch.current
    dictation.stop('send')
  }
  const showVoiceDictation = shouldShowVoiceDictation(speechToTextSettings, speechCredentialReady)
  const activeClawChannel = useMemo(
    () => clawChannels.find((channel) => channel.id === activeClawChannelId) ?? null,
    [activeClawChannelId, clawChannels]
  )
  const activeThreadWorkspace = activeThreadId
    ? threads.find((thread) => thread.id === activeThreadId)?.workspace
    : ''
  const activeThread = activeThreadId
    ? threads.find((thread) => thread.id === activeThreadId) ?? null
    : null
  const activeThreadArchived = activeThread?.archived === true
  const showUsageHistoryFooter = shouldShowUsageHistory({ compact, route, runtimeReady })
  const hydratingActiveThread = activeThreadId != null && threadLoadingId === activeThreadId
  const hasConversationStarted = (side ? userInputBlocks : blocks).some((block) => block.kind === 'user')
  const showWorkspaceControls = shouldShowWorkspaceControls({
    compact,
    route,
    hasActiveThread,
    hasConversationStarted
  })
  const activeThreadMayHaveUsage = useActiveThreadMayHaveUsage()
  const threadUsageState = useThreadUsageState(activeThreadId,
    showUsageHistoryFooter && activeThreadMayHaveUsage && !hydratingActiveThread,
    `${activeThreadId ?? ''}:${usageRefreshKey}`)
  const threadUsage = threadUsageState.usage
  // Prefer the live usage SSE event; fall back to the REST summary after reloads.
  const liveThreadUsage = useChatStore((s) =>
    s.lastTurnUsage?.threadId === s.activeThreadId ? s.lastTurnUsage.snapshot : null)
  const timingThreadUsage = liveThreadUsage ?? threadUsage
  const displayThreadUsage = mergeLiveThreadUsage(threadUsage, liveThreadUsage)
  const effectiveWorkspaceRoot = normalizeWorkspaceRoot(activeThreadWorkspace || workspaceRootOverride || workspaceRoot)
  const clawAgentName =
    activeClawChannel?.agentProfile.name.trim()
    || activeClawChannel?.label.trim()
    || t('clawEmptyHeroFallbackName')
  const clawHasInboundConversation = Boolean(
    activeThreadId ||
    activeClawChannel?.threadId.trim() ||
    activeClawChannel?.conversations.some((conversation) => conversation.localThreadId.trim()) ||
    activeClawChannel?.conversations.length ||
    activeClawChannel?.remoteSession?.chatId?.trim()
  )

  const canEditComposer = !disabled && !hydratingActiveThread && (route === 'claw' ? clawHasInboundConversation : true)
  const canCompose = !disabled && !hydratingActiveThread && runtimeReady &&
    (route === 'claw' ? clawHasInboundConversation : (hasActiveThread || !!effectiveWorkspaceRoot))
  // In a live main chat only the footer may stage a route change. Direct picks
  // must not bypass terminal confirmation or change the route under a queue.
  const liveChat = route === 'chat' && activeThreadIdOverride === undefined && !!activeThreadId && !side
  const canChangeModel = canCompose && (liveChat ? !busy && !queuedMessages.length
    : !busy || (!side && modelControlVariant === 'split'))
  // Speed is captured at submission; changing it cannot retarget running or queued turns.
  const canChangeSpeed = liveChat ? canCompose : canChangeModel
  const canSend = canCompose && (
    input.trim().length > 0 ||
    (attachmentUploadEnabled && attachments.length > 0) ||
    (fileReferenceEnabled && fileReferences.length > 0)
  )
  const canPickAttachment = canCompose && attachmentUploadEnabled && !attachmentUploadBusy
  const canPickFileReference = canCompose && fileReferenceEnabled && Boolean(effectiveWorkspaceRoot) && Boolean(onOpenFileReferencePicker)
  const canPickDesignReference = canCompose && fileReferenceEnabled && Boolean(onOpenDesignReferencePicker)
  const adeComposerEnabled = !side &&
    (route === 'chat' || route === 'ade' || agentSwitcher || activeThread?.workspaceMode === 'ade')
  const adeComposer = useAdeComposerControls({
    enabled: adeComposerEnabled === true && runtimeReady,
    activeThreadId, workspaceRoot: effectiveWorkspaceRoot,
    threadHarnessId: activeThread?.harnessId,
    threadTaskWorkspaceId: activeThread?.taskWorkspaceId,
    threadHasUserMessages: hasConversationStarted,
    hasConfiguredProvider: composerModelGroups.length > 0,
    onComposerModelChange
  })
  const canPickLocalFileReference = canCompose && fileReferenceEnabled && Boolean(onPickFileReferences)
  const canAddFileReference = canCompose && fileReferenceEnabled && Boolean(effectiveWorkspaceRoot) && Boolean(onAddFileReference)
  const showIntentToolbar = (!compact && route === 'chat') || agentSwitcher, showComposerMenuButton = showIntentToolbar
  const showCodeExecutionControls = adeComposer.harnessId === 'kun' && codeExecutionControlsAvailable(taskSurface)
  const showPlanMenuOption = showCodeExecutionControls && Boolean(onPlanCommand), canTogglePlanMode = canCompose && showPlanMenuOption
  const showAutoPlanBuildMenuOption = showPlanMenuOption && autoPlanBuildEnabled
  const canToggleAutoPlanBuildMode = canCompose && showAutoPlanBuildMenuOption
  const showGraphMenuOption = showCodeExecutionControls && graphEnabled && Boolean(onOrchestrationChange)
  const canToggleGraphMode = canCompose && !busy && showGraphMenuOption
  const graphPlanningNeedsCorrection = Boolean(
    showCodeExecutionControls && graphEnabled &&
    busy &&
    currentTurnOrchestration === 'graph' &&
    graphPlanningCorrectionDraft
  )
  const runningGraphTurn = showCodeExecutionControls && graphEnabled && busy &&
    currentTurnOrchestration === 'graph' && !graphPlanningNeedsCorrection
  const graphTurnId = useChatStore((s) => runningGraphTurn && !side ? s.currentTurnId : null)
  const swarmPhase = useGraphStore((state) => {
    if (!graphTurnId) return null
    const draft = state.drafts.find(({ draft }) => draft.threadId === activeThreadId && draft.sourceTurnId === graphTurnId)?.draft
    return draft && isAgentTreeGoal(draft.goal) ? draft.status : null
  })
  const canCreateNewThread = runtimeReady && route !== 'claw' && Boolean(effectiveWorkspaceRoot) && Boolean(onNewCommand)
  const showGoalMenuOption = showCodeExecutionControls && route !== 'claw' && route !== 'write' && route !== 'papers', canOpenGoalPanel = canCompose && showGoalMenuOption
  const canRunReview = adeComposer.harnessId === 'kun' && canCompose && route !== 'claw' && Boolean(onReviewCommand)
  const canToggleWorktreeMode = canCompose && !activeThreadId && route !== 'claw' && Boolean(onToggleWorktreeMode)
  const canOpenComposerMenu = showComposerMenuButton && (canPickFileReference || canPickDesignReference || canPickLocalFileReference || canTogglePlanMode || canToggleAutoPlanBuildMode || showGraphMenuOption || canCreateNewThread || canOpenGoalPanel || canRunReview || canPickAttachment || route === 'chat' || route === 'ade' || (canCompose && Boolean(codeAgentPresets && onComposerPersonaChange)))
  // A branch composer owns its own Agent control; it has no "+" intent menu.
  const showSideAgentControls = Boolean(sideAgentControls)
  const showToolbarStartControls = showComposerMenuButton || showSideAgentControls
  const showExecutionSettingsPicker = (showIntentToolbar || showSideAgentControls)
    && Boolean(executionSettings)
    && Boolean(onExecutionSettingsChange)
  const stretchModelPicker = compact && modelPickerMode === 'combobox' && !showToolbarStartControls && !hideModelPicker
  // Resolution reads i18n, so memoize per catalog identity rather than per render.
  const resolvedCodeAgentPresets = useMemo(
    () => (codeAgentPresets ?? []).map((preset) => resolveCodeAgentPreset(preset)),
    [codeAgentPresets]
  )
  const noticeHoldThreadId = activeThread?.workspaceMode === 'ade' ? activeThread.id : null
  const draft = useComposerDraft({ input, canCompose: canEditComposer, noticeHoldThreadId })
  const { focusComposer } = draft
  useEffect(() => {
    const onFocusRequest = (): void => focusComposer()
    window.addEventListener(COMPOSER_FOCUS_REQUEST_EVENT, onFocusRequest)
    return () => window.removeEventListener(COMPOSER_FOCUS_REQUEST_EVENT, onFocusRequest)
  }, [focusComposer])
  const inputHistory = useComposerInputHistory()
  const slashQuery = getSlashQuery(input)
  const collaboration = useCodeCollaboration({
    activeThreadId, activeThread, harnessId: adeComposer.harnessId, busy
  })
  const [composerMenuOpen, setComposerMenuOpen] = useState(false)
  const [goalPanelOpen, setGoalPanelOpen] = useState(false)
  const [goalInputMode, setGoalInputMode] = useState(false)
  const autopilot = useComposerAutopilot({
    activeThreadId, activeThread, adeComposer, busy, canCompose, effectiveWorkspaceRoot,
    route, runtimeReady, side, taskSurface,
    onAutopilotEnabled: () => {
      setGoalInputMode(false)
      onOrchestrationChange?.('direct')
      if (mode !== 'agent') setMode('agent')
    }
  })
  const handleAutopilotToolbarClick = (): void => {
    if (autopilot.autopilotDisabled) return
    void autopilot.toggleAutopilot()
    draft.focusComposer()
  }
  useEffect(() => {
    setGoalInputMode(false)
    setGoalPanelOpen(false)
  }, [activeThreadId, route, adeComposer.harnessId])
  useEffect(() => {
    if (mode === 'plan' || mode === 'auto') setGoalInputMode(false)
  }, [mode])
  const fileMentions = useComposerFileMentions({
    enabled: fileReferenceEnabled,
    canCompose,
    input,
    setInput,
    workspaceRoot: effectiveWorkspaceRoot, activeThreadId,
    slashQuery,
    menuBlocked: composerMenuOpen || goalPanelOpen,
    references: fileReferences,
    extraCandidates: extraFileMentionCandidates,
    textareaRef: draft.textareaRef,
    focusComposer: draft.focusComposer,
    onAdd: onAddFileReference,
    onRemove: onRemoveFileReference
  })
  const promptEnhance = useComposerPromptEnhance({
    available: !side && route !== 'papers', editable: canEditComposer, input, setInput, textareaRef: draft.textareaRef, setCursor: fileMentions.setCursor, activeThreadId,
    providerId: composerProviderId ?? '', model: composerModel ?? '', kunHarness: adeComposer.harnessId === 'kun',
    agentLabel: adeComposer.harnessId !== 'kun' && (adeComposer.credentialMode === 'native-login' || adeComposer.harnessId === 'cursor')
      ? adeComposer.harnessLabel : undefined
  })
  const advertisedNativeCompact = useMemo(
    () => findNativeCompactCommand(adeComposer.harnessCommands?.commands),
    [adeComposer.harnessCommands?.commands]
  )
  const nativeCompactCommand = useMemo(() => {
    if (advertisedNativeCompact) return advertisedNativeCompact
    if (!adeComposer.hasHarnessCommandCatalog && adeComposer.harnessId === 'devin') return { text: '/compact', acceptsArgs: false }
    if (!adeComposer.hasHarnessCommandCatalog && adeComposer.harnessId === 'claude-code') return { text: '/compact', acceptsArgs: true }
    if (adeComposer.harnessId === 'codex' || adeComposer.harnessId === 'pi') return { text: '/compact', acceptsArgs: false }
    return null
  }, [advertisedNativeCompact, adeComposer.harnessId, adeComposer.hasHarnessCommandCatalog])
  const slashCommandMenu = useComposerSlashCommandMenu({
    slashQuery,
    route,
    runtimeReady,
    busy,
    activeThreadId,
    activeThreadArchived,
    canOpenGoalPanel,
    canCreateNewThread,
    workspaceRoot: effectiveWorkspaceRoot,
    hasPlanCommand: showPlanMenuOption,
    swarmHint: showCodeExecutionControls && taskSurface === 'code' && !side && onOrchestrationChange
      ? swarmCommandHint(graphEnabled, mode) : undefined,
    hasBtwCommand: Boolean(onBtwCommand),
    hideBtwCommand,
    hasReviewCommand: adeComposer.harnessId === 'kun' && Boolean(onReviewCommand),
    hasCompactCommand: adeComposer.harnessId === 'kun' || (!advertisedNativeCompact && nativeCompactCommand !== null),
    skillCommands,
    disabledSkillIds,
    harnessCommands: adeComposer.harnessCommands ?? undefined,
    onDismiss: () => setInput('')
  })
  const slashCommands = route === 'papers' ? [] : slashCommandMenu.commands
  const filteredSlashCommands = route === 'papers' ? [] : slashCommandMenu.filteredCommands
  const highlightedSlashCommand = route === 'papers' ? undefined : slashCommandMenu.highlightedCommand
  const composerRootRef = useRef<HTMLDivElement | null>(null)
  const composerShellRef = useRef<HTMLDivElement | null>(null)
  const composerMenuButtonRef = useRef<HTMLButtonElement | null>(null)
  const composerMenuPanelRef = useRef<HTMLDivElement | null>(null)
  const goalPanelRef = useRef<HTMLDivElement | null>(null)
  // Approvals (while busy) or the live ask-user request take the shell's place.
  const composerInterrupt = useComposerInterrupt({ pendingApprovals, userInput, focusComposer, composerRootRef })
  const predictionThreadId = predictionContext?.threadId === activeThreadId ? activeThreadId : null
  const predictionTurnId = useComposerPredictionTurn(predictionThreadId)
  const predictionBlocks = predictionContext?.blocks
  const predictionCompletion = useMemo(() => predictionTurnId && predictionBlocks
    ? { id: predictionTurnId, messages: busy ? [] : composerPredictionMessages(predictionBlocks, predictionTurnId) }
    : null, [busy, predictionBlocks, predictionTurnId])
  const prediction = useComposerPrediction({
    target: predictionThreadId ? `thread:${predictionThreadId}` : null,
    completion: predictionCompletion,
    value: input,
    available: canCompose && canEditComposer && !activeThreadArchived,
    blocked: busy || draft.composing || Boolean(composerInterrupt) || composerMenuOpen || goalPanelOpen ||
      goalInputMode || fileMentions.showMenu || slashQuery != null || promptEnhance.running ||
      dictation.status !== 'idle' || attachments.length > 0 || attachmentUploadBusy ||
      fileReferences.length > 0 || queuedMessages.length > 0 ||
      contextChips.some((chip) => chip.kind === 'message-quote' || chip.kind === 'document-quote' ||
        chip.kind === 'terminal-output' || chip.kind === 'tray-reference'),
    onAccept: (text) => {
      fileMentions.updateInput(text, text.length)
      const field = draft.textareaRef.current
      field?.focus()
      window.requestAnimationFrame(() => {
        if (field?.value === text && document.activeElement === field) field.setSelectionRange(text.length, text.length)
      })
    }
  })
  const placeholder = disabled && disabledReason
    ? disabledReason
    : !runtimeReady
    ? t('runtimeActionNeedsConnection')
    : !hasActiveThread && !effectiveWorkspaceRoot
      ? t('workspaceRequiredToCreateThread')
      : (goalInputMode || goalPanelOpen) && route !== 'claw'
        ? t('goalComposerPlaceholder')
      : busy
        ? currentTurnOrchestration === 'graph'
          ? t('composerGraphQueuePlaceholder')
          : t('composerDock.runningPlaceholder')
        : route === 'claw'
            ? clawHasInboundConversation
              ? t('clawPlaceholder', { name: clawAgentName })
              : t('clawPlaceholderNeedsInbound')
            : mode === 'auto'
              ? t('composerAutoPlanBuildPlaceholder')
            : mode === 'plan'
              ? t('composerPlanPlaceholder')
              : placeholderOverride ? placeholderOverride : emptyTaskLayout
                ? t('unifiedTaskComposerPlaceholder')
              : hasActiveThread
                ? t('placeholder')
                : t('composerStartsThread')
  const footerHint = disabled && disabledReason
    ? disabledReason
    : !runtimeReady
    ? t('composerOfflineHint')
    : !hasActiveThread && !effectiveWorkspaceRoot
      ? t('composerWorkspaceHint')
      : route === 'claw'
          ? clawHasInboundConversation
            ? t('clawComposerHint')
            : t('clawComposerHintNeedsInbound')
          : useWorktreePool
            ? t('composerWorktreeModeHint')
            : null
  // Base visibility for the Todo / Graph tray kinds.
  const showTodoProgress = !compact && route === 'chat' && Boolean(activeThreadId) && activeThreadTodos != null
    && activeThreadTodos.threadId === activeThreadId && activeThreadTodos.items.length > 0
    && activeThreadTodos.items.some((item) => item.status !== 'completed')
  const showGraphProgress = showCodeExecutionControls && graphEnabled && !compact && route === 'chat'
    && Boolean(activeThreadId) && runtimeReady

  const parsedGoalCommand = parseGoalCommand(input)
  const goalPanelDraftObjective = getGoalPanelDraftObjective(input, goalPanelOpen)
  const canSetGoalPanelDraft =
    route !== 'claw'
    && runtimeReady
    && canOpenGoalPanel
    && goalPanelDraftObjective.length > 0
  const primaryActionLabel = highlightedSlashCommand
    ? t('slashCommandApply')
    : canSetGoalPanelDraft
      ? t('goalSetCurrentInput')
    : busy
      ? t('composerDock.queueMessage')
      : t('send')
  const primaryActionDisabled = sourceConfirming || (highlightedSlashCommand
    ? highlightedSlashCommand.disabled === true
    : canSetGoalPanelDraft
      ? false
    : !canSend || (side && (busy || sideAgentControls?.selectionReady === false)) || promptEnhance.running || (route === 'ade' && adeComposerEnabled && !activeThreadId &&
      adeComposer.isolation === 'worktree' && !adeComposer.worktreeGit.worktreeGitReady))
  const primaryActionLoading = !runtimeReady
  const primaryActionKind = resolveComposerPrimaryActionKind({
    busy,
    input,
    attachmentUploadEnabled,
    attachmentCount: attachments.length,
    fileReferenceEnabled,
    fileReferenceCount: fileReferences.length
  })
  const goalElapsedLabel = useGoalElapsedLabel({ busy, goal: activeThreadGoal })
  const goalBannerLabel = activeThreadGoal
    ? activeThreadGoal.status === 'active'
      ? t('goalActiveHeading')
      : t(`goalStatusShort.${activeThreadGoal.status}`)
    : ''
  const goalMenuChecked = goalInputMode
  const showGoalFloater = showGoalMenuOption && shouldShowGoalFloater({
    compact,
    hasActiveGoal: Boolean(activeThreadGoal),
    slashQuery,
    goalPanelOpen,
    composerMenuOpen
  })

  useEffect(() => {
    if (slashQuery != null || goalPanelOpen) setComposerMenuOpen(false)
  }, [goalPanelOpen, slashQuery])

  useEffect(() => {
    if (!composerMenuOpen && !goalPanelOpen) return

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (composerMenuButtonRef.current?.contains(target)) return
      if (composerMenuPanelRef.current?.contains(target)) return
      if (goalPanelRef.current?.contains(target)) return
      setComposerMenuOpen(false)
      setGoalPanelOpen(false)
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setComposerMenuOpen(false)
      setGoalPanelOpen(false)
    }

    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [composerMenuOpen, goalPanelOpen])

  useLayoutEffect(() => {
    const guardSendPointerDown = (event: PointerEvent): void => {
      if (!sourceConfirmingRef.current) return
      const send = event.target instanceof Element && event.target.closest('[data-composer-send]')
      if (!send || !composerRootRef.current?.contains(send)) return
      // Do not let outside-dismiss close the preview before this gesture clicks Send.
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('pointerdown', guardSendPointerDown, true)
    return () => window.removeEventListener('pointerdown', guardSendPointerDown, true)
  }, [composerRootRef])

  const guideQueuedMessage = useMemo(() => onGuideQueuedMessage && ((id: string) => {
    if (sourceConfirmingRef.current) return Promise.resolve(false)
    onComposerSubmit()
    return onGuideQueuedMessage(id)
  }), [onGuideQueuedMessage, onComposerSubmit])
  const sendScheduledMessageNow = onSendScheduledMessageNow ?? storeSendScheduledMessageNow
  const rescheduleQueuedMessage = onRescheduleQueuedMessage ?? storeRescheduleQueuedMessage
  const showScheduledSendButton = !side && !compact &&
    (route === 'chat' || route === 'ade') &&
    taskSurface !== 'design' &&
    mode !== 'auto'
  const scheduledSendDisabled =
    primaryActionDisabled ||
    Boolean(highlightedSlashCommand) ||
    canSetGoalPanelDraft ||
    goalInputMode ||
    goalPanelOpen ||
    input.trim().startsWith('/')
  const handleScheduledSend = (selection: ScheduledSendSelection): void => {
    if (scheduledSendDisabled || promptEnhance?.running || sourceConfirmingRef.current || composerInterrupt) return
    inputHistory.push(input)
    onComposerSubmit()
    onSend(selection)
    draft.focusComposer()
  }
  const resumeQueuedMessages = onResumeQueuedMessages ?? storeResumeQueuedMessages
  const actionContext: FloatingComposerRenderContext = {
    activeThreadId, archiveThread, attachments, buildResearchPrompt, busy,
    canAcceptComposerFileDrop,
    canAddFileReference, canEditComposer, canOpenComposerMenu, canOpenGoalPanel,
    canPickAttachment, canPickDesignReference, canPickFileReference,
    canPickLocalFileReference, canSetGoalPanelDraft, canToggleAutoPlanBuildMode, canToggleGraphMode, canTogglePlanMode,
    clearActiveThreadGoal, compact, compactActiveThread, composerInterrupt, composerMenuOpen, composerRootRef, composerSendKey,
    dictationPrimaryActionRef, goalPanelOpen, onInterrupt, primaryActionKind, draft, effectiveWorkspaceRoot, fileInputRef, fileMentions,
    fileReferences,
    forkActiveThread, goalInputMode, goalPanelDraftObjective, handleComposerImagePaste,
    hideBtwCommand, highlightedSlashCommand, input, inputHistory, isComposerSendHotkey,
    mode, nativeCompactCommand, onAddFileReference, onBtwCommand, onGuideQueuedMessage: guideQueuedMessage, onNewCommand, onOpenDesignReferencePicker,
    onOpenFileReferencePicker, onOrchestrationChange, onPasteClipboardImage, onPasteLongText,
    onPickAttachments, onPickFileReferences, onPlanCommand, onReviewCommand: canRunReview ? onReviewCommand : undefined, onSend,
    orchestration, parseBtwCommand, parseCompactCommand, parseGoalCommand, parseNewCommand,
    parseResearchCommand, parseReviewCommand, parsedGoalCommand, primaryActionDisabled,
    queuedMessages,
    route, routeComposerFileDrop, runtimeReady, setActiveThreadGoal, setActiveThreadGoalStatus,
    setComposerMenuOpen, setGoalInputMode, setGoalPanelOpen, setInput, setMode,
    prediction, promptEnhance, slashCommandMenu, slashCommands,
    sourceConfirmingRef, onComposerSubmit,
    t, userInput
  }
  const composerActions = useFloatingComposerActions(actionContext)

  const renderContext: FloatingComposerRenderContext = {
    ...actionContext,
    ...composerActions,
    kunProviderGroups: composerModelGroups, rawProviderId: composerProviderId,
    // Scoped composer projections do not own ADE's shared routing controls.
    showSourceControl: !side && activeThreadIdOverride === undefined && !hideModelPicker &&
      runtimeReady && adeComposerEnabled && ['chat', 'ade', 'write'].includes(route),
    sourceConfirming, onSourceConfirmingChange, sourceSubmitRevision, onVoiceSend,
    BarChart3, Bot, FileText, FloatingComposerAboveInputStack, FloatingComposerAgentPicker, FloatingComposerAttachments, FloatingComposerContextCapacity, FloatingComposerExecutionPicker,
    FloatingComposerApprovalPanel,
    FloatingComposerFileMentionMenu, FloatingComposerIsolationPicker, FloatingComposerModelPicker, FloatingComposerQueuedMessages, FloatingComposerSlashCommandMenu, FloatingComposerTaskProfile, FloatingComposerTaskSurfacePicker, FloatingComposerUsageHistory, FloatingComposerUserInputPanel,
    FloatingComposerActionMenu,
    Folder, GitBranchPicker, ImagePlus, ListTodo, Loader2, Mic, Monitor, Paperclip,
    PauseCircle, Pencil, PlayCircle, Plus, Puzzle, Send, Share2, Sparkles,
    Square, Target, Trash2, TypeIcon, VoiceRecordingStrip, WorkspaceProjectPicker, X, activeThread,
    activeThreadGoal, activeThreadId, activeThreadTodos, adeComposer, adeComposerEnabled, attachmentUploadBusy, attachmentUploadEnabled, attachmentUploadError, attachments, busy, canChangeModel,
    canChangeSpeed, canCompose, canEditComposer, canOpenComposerMenu, canOpenGoalPanel, canPickAttachment, canPickDesignReference, canPickFileReference,
    canPickLocalFileReference, canSetGoalPanelDraft, canToggleAutoPlanBuildMode, canToggleGraphMode, canTogglePlanMode, canToggleWorktreeMode, clearActiveThreadGoal, compact, composerFastMode, composerSpeedTier,
    composerMenuButtonRef, composerMenuOpen, composerMenuPanelRef, composerShellRef, composerModel, composerModelGroups: adeComposer.modelGroups ?? composerModelGroups, composerPickList: adeComposer.pickList ?? composerPickList, composerProviderId: adeComposer.modelGroupId ?? composerProviderId, composerReasoningEffort,
    ...collaboration,
    ...autopilot,
    handleAutopilotToolbarClick,
    contextChips, primaryCacheHitRate, currentTurnOrchestration, designTaskProfile, designProfileLocked, dictation, draft, effectiveWorkspaceRoot, executionSettings, executionSettingsApplying, sideAgentControls,
    fileInputRef, fileMentions, fileReferenceEnabled, fileReferences, filteredSlashCommands, footerHint, formatCompactNumber, formatCost,
    formatPercent, formatTps, formatTtftSeconds, goalBannerLabel, goalElapsedLabel, goalInputMode, goalMenuChecked, goalPanelOpen,
    goalPanelRef, graphEnabled, graphPlanningNeedsCorrection, hideModelPicker, highlightedSlashCommand, i18n, input, isComposerDirectoryReference,
    imageGenerationEnabled, imageGenerationAvailable, imageGenerationReason, mode, modelControlVariant, modelPickerMode, onComposerFastModeChange, onComposerSpeedTierChange, onComposerModelChange: adeComposer.onModelChange ?? onComposerModelChange, onComposerReasoningEffortChange, onConfigureImageGeneration, onConfigureProviders, onDesignTaskProfileChange, onExecutionSettingsChange,
    onComposerPersonaChange, codeAgentPresets, composerPersonaId, resolvedCodeAgentPresets,
    onRestoreQueuedMessageToComposer,
    onReorderQueuedMessage: onReorderQueuedMessage ?? storeReorderQueuedMessage,
    onResumeQueuedMessages: resumeQueuedMessages && (() => {
      if (sourceConfirmingRef.current) return
      onComposerSubmit()
      return resumeQueuedMessages()
    }),
    onGuideQueuedMessage: guideQueuedMessage,
    onSendScheduledMessageNow: sendScheduledMessageNow && ((id: string) => {
      if (sourceConfirmingRef.current) return Promise.resolve(false)
      onComposerSubmit()
      return sendScheduledMessageNow(id)
    }),
    onRescheduleQueuedMessage: rescheduleQueuedMessage,
    showScheduledSendButton,
    scheduledSendDisabled,
    handleScheduledSend,
    onInterrupt, onOpenGraph, onOpenGraphChild, onPickAttachments, onRemoveAttachment, onRemoveContextChip, onRemoveFileReference,
    onRemoveQueuedMessage, onToggleWorktreeMode, onWorktreeBranchChange, openSettings, orchestration, pendingUserInputBlock, placeholder, primaryActionDisabled,
    primaryActionLabel, primaryActionLoading, promptEnhance, queuedMessages,
    pendingApprovals,
    route, runningGraphTurn, swarmPhase, runtimeReady, setActiveThreadGoalStatus, setGoalInputMode, setGoalPanelOpen, setInput, showComposerMenuButton,
    showAutoPlanBuildMenuOption, showCodeExecutionControls, showExecutionSettingsPicker, showGoalFloater, showGoalMenuOption, showGraphMenuOption, showGraphProgress, showPlanMenuOption, showProviderInModelLabel, showTodoProgress, showToolbarStartControls, showUsageHistoryFooter,
    showVoiceDictation, showWorkspaceControls, side, slashCommandMenu, slashQuery, stretchModelPicker, t, threadUsage: displayThreadUsage, primaryActionKind,
    taskSurface, taskSurfaceLocked, emptyTaskLayout, onTaskSurfaceChange, onNewRequirement, agentSwitcher, threadUsageState, timingThreadUsage, useWorktreePool, userInput, worktreeBranch
  }

  return (
    <div
      ref={composerRootRef}
      data-floating-composer
      data-composer-variant={variant}
      className={compact
        ? 'ds-floating-composer ds-no-drag pointer-events-auto w-full pb-0 pt-0'
        : 'ds-floating-composer ds-no-drag ds-chat-column-inset ds-chat-content-max-width pointer-events-auto w-full pb-3 pt-0'}
    >
      {!side && (route === 'chat' || route === 'ade') && canCompose && !busy && !activeThreadArchived &&
        !input.trim() && !composerInterrupt && activeThread && !activeThread.executionUnit && !activeThread.roomContext &&
        !activeThread.workbenchOrigin && (activeThread.latestTurnStatus === 'failed' ||
          (activeThread.harnessId ?? adeComposer.harnessId) !== 'kun') &&
        <ThreadAgentRecovery key={`${activeThread.id}:${activeThread.updatedAt}:${activeThread.latestTurnId}`} threadId={activeThread.id} />}
      <div className="relative" data-composer-stack>
        <FloatingComposerStackView context={renderContext} />
      </div>
    </div>
  )
}
