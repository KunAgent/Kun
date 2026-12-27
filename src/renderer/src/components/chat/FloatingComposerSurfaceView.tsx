import { ActivityGlyph } from '../icons/ActivityGlyph'
import { TurnLifecycleStatus } from './TurnLifecycleStatus'
import { ComposerTermHint } from '../../term-learning/ComposerTermHint'
import { useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { nativePermissionPreview } from '../../lib/harness-native-permission'
import { selectedNativeAgentPreview, useHarnessNativeAgentStore } from '../../lib/harness-native-agent'
import type { KunToolPermissionMode } from '@shared/app-settings'
import type { ComposerFileReference } from '../../lib/composer-file-references'
import { CodexReferenceDialog } from '../../history-reference/CodexReferenceDialog'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { isKunModelProviderGroup } from '../../lib/kun-model-provider-groups'
import { harnessAccountSettingsAction } from '../../lib/harness-account-settings'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import { ComposerInlineError } from './ComposerInlineError'
import { ComposerPromptEnhanceButton, ComposerPromptEnhanceStatus } from './ComposerPromptEnhance'
import { FloatingComposerFooterView } from './FloatingComposerFooterView'
import { FloatingComposerContextChips } from './FloatingComposerContextChips'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'
import { KnowledgeBasePicker } from './KnowledgeBasePicker'
import { composerAgentPickerSurface } from '../../lib/subagent-profile-surface'
import { AdeWorkspaceProjectPicker } from './AdeWorkspaceProjectPicker'
import { AdeWorktreeStartPicker } from './AdeWorktreeStartPicker'
import { FloatingComposerAgentModePicker, type AgentModeSurface, type ComposerAgentModeControls } from './FloatingComposerAgentModePicker'
import { ComposerAgentOnlyProviders } from './ComposerAgentOnlyProviders'
import { ComposerHandoffBanner } from './ComposerHandoffBanner'
import { FloatingComposerNativeAgentPicker } from './FloatingComposerNativeAgentPicker'
import { FloatingComposerAgentSettings } from './FloatingComposerAgentSettings'
import { MODEL_REASONING_EFFORTS } from '@shared/app-settings-types-provider'
import { hasWorkbenchCapabilityConstraints } from '../../../../../kun/src/contracts/thread-workbench-origin'
import { composerToolbarFitRef } from './composer-toolbar-fit'
import { composerSubscriptionSelection, singleReadyProviderAccountId } from './composer-subscription-selection'
import { ComposerStopButton, FloatingComposerPrimaryAction } from './FloatingComposerPrimaryAction'
import { ScheduledSendTriggerButton } from './ScheduledSendPopover'
import { FloatingComposerInterruptSlot } from './FloatingComposerInterruptSlot'
import { ComposerPredictionPreview } from './composer-prediction-preview'
import { FloatingComposerModeBadges } from './FloatingComposerModeBadges'
import type { ComposerInterrupt } from './use-composer-interrupt'
import { resolveComposerTrayPlaceholder } from './composer-tray/composer-tray-placeholder'
import type { TrayKindId } from './composer-tray/tray-kind'

/**
 * Composer controls rows, then `aboveInput` (flow panels + the activity tray,
 * which tucks behind what follows), then the input slot: the interrupt card
 * when one is active, and the shell + footer, kept mounted but hidden and
 * inert while a card holds the slot.
 */
export function FloatingComposerSurfaceView({
  context,
  aboveInput,
  openTrayKind
}: {
  context: FloatingComposerRenderContext
  aboveInput?: ReactNode
  openTrayKind?: TrayKindId | null
}): ReactElement {
  const {
    FileText, FloatingComposerAgentPicker, FloatingComposerAttachments,
    FloatingComposerContextCapacity, FloatingComposerExecutionPicker,
    FloatingComposerIsolationPicker, FloatingComposerModelPicker,
    FloatingComposerTaskProfile,
    Folder, GitBranchPicker, Loader2, Mic, Plus, Send,
    Square, VoiceRecordingStrip, WorkspaceProjectPicker, X, activeThread,
    activeThreadId, adeComposer, adeComposerEnabled, attachmentUploadEnabled, attachmentUploadError, attachments, busy,
    collaborationError, dismissCollaborationError,
    canChangeModel, canChangeSpeed, canCompose, canEditComposer, canOpenComposerMenu,
    canToggleWorktreeMode, compact, composerFastMode, composerSpeedTier, composerMenuButtonRef, composerMenuOpen, composerShellRef,
    composerModel, composerModelGroups, composerPickList, composerProviderId,
    composerReasoningEffort, contextChips, designTaskProfile, designProfileLocked, dictation, draft, effectiveWorkspaceRoot,
    executionSettings, executionSettingsApplying, sideAgentControls, fileInputRef, fileMentions, fileReferences,
    goalInputMode, handleAttachmentInput,
    handleComposerDragOver, handleComposerDrop, handleComposerKeyDown, handleComposerMenuButtonClick,
    handleComposerPaste, handleComposerShellMouseDown, handlePrimaryAction, handleScheduledSend,
    hideModelPicker, input, isComposerDirectoryReference,
    imageGenerationEnabled, imageGenerationAvailable, imageGenerationReason, modelPickerMode, onComposerFastModeChange, onComposerSpeedTierChange, onComposerModelChange,
    onComposerReasoningEffortChange, onConfigureImageGeneration, onConfigureProviders, onDesignTaskProfileChange, onExecutionSettingsChange, onInterrupt,
    onRemoveAttachment, onRemoveContextChip, onRemoveFileReference, onToggleWorktreeMode,
    onWorktreeBranchChange, openSettings, placeholder, primaryActionDisabled,
    primaryActionKind, primaryActionLabel, primaryActionLoading, prediction, promptEnhance, queuedMessages,
    route, runtimeReady, scheduledSendDisabled, showComposerMenuButton,
    showExecutionSettingsPicker, showProviderInModelLabel, showScheduledSendButton, showToolbarStartControls: hasToolbarStart,
    showVoiceDictation, showWorkspaceControls, side, stretchModelPicker, t, useWorktreePool,
    taskSurface, taskSurfaceLocked, emptyTaskLayout, onTaskSurfaceChange, onNewRequirement,
    agentSwitcher, worktreeBranch, composerSendKey
  } = context
  const interrupt = (context.composerInterrupt ?? null) as ComposerInterrupt | null
  const queueDraft = primaryActionKind === 'queue' && !context.highlightedSlashCommand && !context.canSetGoalPanelDraft
  const composerHarnessId = useChatStore((state) => state.composerHarnessId)
  const rawProviderId = useChatStore((state) => state.composerProviderId)
  const rawModelGroups = useChatStore((state) => state.composerModelGroups)
  const gatewayBinding = useChatStore((state) => state.composerGatewayBinding)
  const fallbackWorkspaceRoot = useChatStore((state) => state.workspaceRoot)
  const quotaWorkspaceRoot = activeThread?.workspace || effectiveWorkspaceRoot || fallbackWorkspaceRoot
  const harnessRows = useHarnessStore((state) => state.rows)
  const quotaProviderId = useMemo(() => {
    const trimmed = rawProviderId?.trim() ?? ''
    if (adeComposer?.harnessId === 'cursor' && adeComposer.credentialMode === 'provider' && (!trimmed || trimmed === 'default')) {
      return singleReadyProviderAccountId((harnessRows ?? []).find((row) => row.definition.id === 'cursor')) ?? trimmed
    }
    return trimmed
  }, [adeComposer?.credentialMode, adeComposer?.harnessId, harnessRows, rawProviderId])
  const quotaSelection = useMemo(() => composerSubscriptionSelection({
    enabled: runtimeReady && adeComposerEnabled === true && !side && ['chat', 'ade', 'write'].includes(route),
    harnessId: adeComposer?.harnessId, credentialMode: adeComposer?.credentialMode,
    providerId: quotaProviderId, model: composerModel, modelGroups: rawModelGroups, gatewayBinding, workspaceRoot: quotaWorkspaceRoot
  }), [runtimeReady, adeComposerEnabled, side, route, adeComposer?.harnessId, adeComposer?.credentialMode, quotaProviderId, composerModel, rawModelGroups, gatewayBinding, quotaWorkspaceRoot])
  const runtimeOffline = useChatStore((state) => state.runtimeConnection === 'offline')
  const modelCatalogStatus = useChatStore((state) => state.composerModelCatalogStatus)
  // Re-render the permission preview when the native Agent choice changes.
  useHarnessNativeAgentStore((state) => state.selected)
  const kunComposer = adeComposerEnabled && !side && adeComposer?.harnessId === 'kun'
  const modelGroups: ModelProviderModelGroup[] = kunComposer ? composerModelGroups.filter(isKunModelProviderGroup) : composerModelGroups
  const agentOnlyGroups = kunComposer ? composerModelGroups.filter((group: ModelProviderModelGroup) => !isKunModelProviderGroup(group)) : []
  const selectAgent = (harnessId: string, surface: AgentModeSurface): void => {
    if (!adeComposer) return
    if (harnessId !== adeComposer.harnessId) adeComposer.selectHarness(harnessId)
    else if (harnessId === 'kun' && !composerHarnessId) useChatStore.getState().setComposerHarness('kun', '')
    if (surface !== 'write' && (harnessId !== adeComposer.harnessId || surface !== taskSurface)) onTaskSurfaceChange?.(surface)
  }
  const pickAgentModel = (harnessId: string, modelId: string, groupId?: string): boolean => {
    if (!canChangeModel || !adeComposer?.selectHarnessModel(harnessId, modelId, groupId)) return false
    if (!agentSwitcher && (harnessId !== adeComposer.harnessId || taskSurface !== 'code')) onTaskSurfaceChange?.('code')
    return true
  }
  const manageAgent = (harnessId?: string): void => {
    useHarnessStore.setState({ settingsHarnessId: harnessId ?? adeComposer?.harnessId, settingsHarnessTab: harnessId ? 'connection' : undefined })
    openSettings('agentsHarnesses')
  }
  const modelPickList = kunComposer && (composerModelGroups.length || modelCatalogStatus !== 'ready')
    ? [...new Set(modelGroups.flatMap((group) => group.modelIds))] : composerPickList
  const externalAgent = adeComposerEnabled && !side && adeComposer?.harnessId !== 'kun' && Boolean(adeComposer)
  const modelAgent = sideAgentControls ?? (externalAgent ? adeComposer : undefined)
  const promptTagChip = contextChips.find((chip: { kind: string; promptTag?: { summary: string } }) =>
    chip.kind === 'prompt-tag' && Boolean(chip.promptTag)
  )
  const documentQuoteAttached = contextChips.some((chip: { kind: string }) => chip.kind === 'document-quote')
  const messageQuoteAttached = contextChips.some((chip: { kind: string }) => chip.kind === 'message-quote')
  const trayPlaceholder = resolveComposerTrayPlaceholder({
    canEditComposer, busy, runtimeReady, goalInputMode, goalPanelOpen: context.goalPanelOpen === true, route,
    hasTrayReference: !side && contextChips.some((chip: { kind: string }) => chip.kind === 'tray-reference'),
    openTrayKind: side ? null : openTrayKind, t
  })
  const inputMetrics = compact ? 'ds-type-ui py-2' : 'ds-type-body py-2.5'
  const textareaPlaceholder = messageQuoteAttached
    ? t(side ? 'messageQuoteSidePlaceholder' : 'messageQuoteComposerPlaceholder')
    : documentQuoteAttached
      ? t('composerDocumentQuotePlaceholder')
      : promptTagChip?.promptTag?.summary || trayPlaceholder || placeholder
  // "continue local session" is offered only on a fresh thread when
  // the picked harness exposes a matching historySource + lab flag.
  const [continueDialogOpen, setContinueDialogOpen] = useState(false)
  const openContinueLocalSession = adeComposer?.continuation
    ? () => setContinueDialogOpen(true)
    : undefined
  const agentSwitcherAvailable = Boolean(agentSwitcher || (taskSurface && onTaskSurfaceChange && !taskSurfaceLocked))
  const mainAgentControls: ComposerAgentModeControls | undefined = adeComposerEnabled && !side && adeComposer ? {
    contextKey: activeThreadId ?? effectiveWorkspaceRoot,
    harnessId: adeComposer.harnessId,
    harnessLabel: adeComposer.harnessLabel,
    credentialMode: adeComposer.credentialMode,
    ...(quotaProviderId ? { providerId: quotaProviderId } : {}),
    quotaSelection,
    rows: adeComposer.rows,
    discoverLocalAgents: runtimeReady && ['chat', 'ade', 'write'].includes(route) &&
      typeof window !== 'undefined' && Boolean(window.kunGui?.runtimeRequest) && !window.kunGui.isRemoteWeb,
    loading: adeComposer.rowsLoading,
    workspaceRoots: adeComposer.workspaceRoots,
    supportsAdditionalRoots: adeComposer.supportsAdditionalRoots,
    needsConfirm: adeComposer.needsSwitchConfirm,
    onSelect: selectAgent,
    onOpen: adeComposer.refreshRows,
    onManage: manageAgent,
    onContinueLocalSession: openContinueLocalSession
  } : undefined
  const adeWorkspaceDisabledReason = activeThreadId && busy
    ? t('adeWorkspace.busyRunning')
    : activeThreadId && queuedMessages?.length
      ? t('adeWorkspace.busyQueued')
      : activeThreadId && (adeComposer?.prep?.state === 'creating' || adeComposer?.prep?.state === 'setting-up')
        ? t('adeWorkspace.busyPreparing')
        : undefined
  return (
    <>
        {!compact && !emptyTaskLayout && !externalAgent && taskSurface === 'design' && designTaskProfile ? (
          <div className="ds-composer-task-controls ds-no-drag flex min-h-9 min-w-0 flex-wrap items-center gap-2 px-3 pb-1">
            <FloatingComposerTaskProfile
              surface="design"
              locked={taskSurfaceLocked === true}
              profileLocked={designProfileLocked === true}
              disabled={!canCompose || busy}
              profile={designTaskProfile}
              imageGenerationEnabled={imageGenerationEnabled}
              imageGenerationAvailable={imageGenerationAvailable === true}
              imageGenerationReason={imageGenerationReason}
              onProfileChange={onDesignTaskProfileChange}
              onConfigureImageGeneration={onConfigureImageGeneration}
            />
          </div>
        ) : null}
        {adeComposer?.enabled && adeComposer.managedDraft && !compact && !side ? (
          <div
            className="ds-composer-workspace-controls ds-no-drag flex min-h-9 min-w-0 flex-wrap items-center gap-2 px-3 pb-1"
            data-ade-workspace-controls
          >
            <AdeWorkspaceProjectPicker
              workspaceRoot={effectiveWorkspaceRoot}
              activeThreadId={activeThreadId}
              threadWorkspaceRoot={activeThread?.workspace}
              threadTaskWorkspaceId={activeThread?.taskWorkspaceId}
              prep={adeComposer?.prep}
              disabledReason={adeWorkspaceDisabledReason}
            />
            {!activeThreadId && adeComposer?.isolation === 'worktree' ? (
              <AdeWorktreeStartPicker git={adeComposer.worktreeGit} />
            ) : null}
            {!activeThreadId && adeComposer?.isolation === 'worktree' &&
              (adeComposer.worktreeGit.status === 'error' || !adeComposer.worktreeGit.selectedBranchValid) ? (
              <span className="text-xs text-red-600 dark:text-red-300" role="alert">
                {!adeComposer.worktreeGit.selectedBranchValid
                  ? t('adeWorktreeStart.branchMissing')
                  : adeComposer.worktreeGit.error || t('adeWorktreeStart.checkFailed')}
              </span>
            ) : null}
            {!activeThreadId && adeComposer?.worktreeGit.status === 'not-git' ? (
              <span className="text-xs text-amber-700 dark:text-amber-300" role="status">
                {t('adeWorktreeStart.notGit')}
              </span>
            ) : null}
          </div>
        ) : null}
        {showWorkspaceControls && !adeComposer?.managedDraft ? (
          <div
            className="ds-composer-workspace-controls ds-no-drag flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-2 px-3 pb-1"
            data-composer-workspace-controls
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <WorkspaceProjectPicker currentWorkspaceRoot={effectiveWorkspaceRoot} />
              <KnowledgeBasePicker />
              <GitBranchPicker
                workspaceRoot={effectiveWorkspaceRoot}
                useWorktreePool={useWorktreePool}
                worktreeBranch={worktreeBranch}
                onWorktreeBranchChange={onWorktreeBranchChange}
                onToggleWorktreeMode={canToggleWorktreeMode ? onToggleWorktreeMode : undefined}
              />
              {!compact && emptyTaskLayout && !externalAgent && taskSurface === 'code' && onNewRequirement ? (
                <button
                  type="button"
                  data-composer-new-requirement
                  disabled={!runtimeReady || busy}
                  onClick={onNewRequirement}
                  className="ds-composer-new-requirement ds-no-drag inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-[12.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {t('sddNewRequirement')}
                </button>
              ) : null}
            </div>
            {!compact && emptyTaskLayout && !externalAgent && taskSurface === 'design' && designTaskProfile ? (
              <FloatingComposerTaskProfile
                surface="design"
                locked={taskSurfaceLocked === true}
                profileLocked={designProfileLocked === true}
                disabled={!canCompose || busy}
                profile={designTaskProfile}
                imageGenerationEnabled={imageGenerationEnabled}
                imageGenerationAvailable={imageGenerationAvailable === true}
                imageGenerationReason={imageGenerationReason}
                onProfileChange={onDesignTaskProfileChange}
                onConfigureImageGeneration={onConfigureImageGeneration}
              />
            ) : null}
          </div>
        ) : null}

        {aboveInput}
        <TurnLifecycleStatus threadId={activeThreadId ?? null} side={Boolean(side)}
          external={Boolean(externalAgent || (side ? sideAgentControls?.harnessId && sideAgentControls.harnessId !== 'kun'
            : activeThread?.harnessId && activeThread.harnessId !== 'kun'))}
          showStop={interrupt?.kind === 'user-input'} onInterrupt={() => onInterrupt()} />
        {!side && !interrupt && !goalInputMode && canEditComposer && (route === 'ade' || (route === 'chat' && taskSurface)) && (
          <ComposerTermHint text={input} root={activeThread?.workspace || effectiveWorkspaceRoot} threadId={activeThreadId ?? null} composing={draft.composing} />
        )}
        <div className="ds-composer-input-slot" data-composer-input-slot data-interrupt={interrupt?.kind}>
        {interrupt ? <FloatingComposerInterruptSlot interrupt={interrupt} compact={compact} t={t} /> : null}
        <div hidden={interrupt ? true : undefined} inert={interrupt ? true : undefined}
          aria-hidden={interrupt ? true : undefined} data-composer-editor>
        {adeComposer?.handoff && !side && !compact ? (
          <ComposerHandoffBanner
            fromLabel={adeComposer.handoff.fromLabel}
            toLabel={adeComposer.harnessId === 'kun' ? 'Kun' : adeComposer.harnessLabel}
            onUndo={adeComposer.revertHandoff}
            t={t}
          />
        ) : null}
        <div
          ref={composerShellRef}
          className={`ds-composer-shell ds-chat-composer ds-frosted ds-no-drag flex flex-col gap-1 transition ${
            draft.focused ? 'ds-chat-composer-focus' : ''
          } ${compact
            ? 'rounded-[var(--ds-radius-card)] px-3 py-2 shadow-none'
            : emptyTaskLayout
              ? 'rounded-[18px] px-4 pb-2.5 pt-2.5 shadow-[0_10px_28px_rgba(20,47,95,0.07)]'
              : 'px-3 pb-2 pt-2'}`}
          onMouseDown={handleComposerShellMouseDown}
          onPaste={handleComposerPaste}
          onDragOver={handleComposerDragOver}
          onDrop={handleComposerDrop}
        >
          {contextChips.length > 0 ? (
            <FloatingComposerContextChips chips={contextChips} onRemove={onRemoveContextChip} t={t} />
          ) : null}
          <div className="grid min-w-0">
            <textarea
              ref={draft.textareaRef}
              rows={1}
              className={`ds-composer-textarea ds-no-drag col-start-1 row-start-1 block w-full min-w-0 resize-none break-words bg-transparent px-1 ${inputMetrics} text-ds-ink placeholder:text-ds-faint focus:outline-none [overflow-wrap:anywhere] ${
                canEditComposer ? '' : 'opacity-80'
              } ${promptEnhance?.running ? 'text-ds-muted' : ''} ${compact ? '' : emptyTaskLayout ? 'min-h-[64px]' : 'min-h-[40px]'}`}
              aria-label={prediction?.suggestion ? textareaPlaceholder : undefined}
              placeholder={prediction?.suggestion ? '' : textareaPlaceholder}
              value={input}
              disabled={!canEditComposer}
              readOnly={promptEnhance?.running === true}
              aria-busy={promptEnhance?.running === true || undefined}
              onChange={(e) => {
                prediction?.dismiss()
                fileMentions.updateInput(
                  e.target.value,
                  e.target.selectionStart ?? e.target.value.length
                )
              }}
              onSelect={(e) => fileMentions.syncCursor(e.currentTarget)}
              onFocus={draft.onFocus}
              onBlur={draft.onBlur}
              onCompositionStart={() => {
                prediction?.dismiss()
                draft.onCompositionStart()
              }}
              onCompositionEnd={draft.onCompositionEnd}
              onKeyDown={handleComposerKeyDown}
            />
            {prediction?.suggestion ? (
              <div className={`pointer-events-none col-start-1 row-start-1 min-w-0 px-1 [overflow-wrap:anywhere] ${inputMetrics}`}>
                <ComposerPredictionPreview text={prediction.suggestion} onAccept={prediction.accept} />
              </div>
            ) : null}
          </div>
          {fileReferences.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 px-1">
            {fileReferences.map((reference: ComposerFileReference) => {
                const isDirectory = isComposerDirectoryReference(reference)
                const displayPath = isDirectory ? `${reference.relativePath}/` : reference.relativePath
                return (
                  <span
                    key={`${reference.type ?? 'file'}:${reference.relativePath}`}
                    className="ds-no-drag inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-ds-border-muted bg-ds-card px-2 text-[12px] font-medium text-ds-muted"
                    title={displayPath}
                  >
                    {isDirectory ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-ds-faint" strokeWidth={1.8} />
                    )}
                    <span className="max-w-52 truncate">{displayPath}</span>
                    {onRemoveFileReference ? (
                      <button
                        type="button"
                        onClick={() => fileMentions.removeReference(reference)}
                        className="rounded-full p-0.5 text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                        aria-label={t('composerRemoveFileReference')}
                        title={t('composerRemoveFileReference')}
                      >
                        <X className="h-3 w-3" strokeWidth={2} />
                      </button>
                    ) : null}
                  </span>
                )
              })}
            </div>
          ) : null}
          <FloatingComposerAttachments
            attachments={attachments}
            attachmentUploadError={attachmentUploadError}
            onRemoveAttachment={onRemoveAttachment}
          />
          {attachmentUploadEnabled ? (
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf,.pdf,.docx,.xlsx,.pptx"
              multiple
              className="hidden"
              onChange={handleAttachmentInput}
            />
          ) : null}
          {dictation.error ? (
            <ComposerInlineError
              message={dictation.error}
              onDismiss={dictation.clearError}
              dismissLabel={t('composerDismissError')}
            />
          ) : null}
          {collaborationError ? (
            <ComposerInlineError
              message={collaborationError}
              onDismiss={dismissCollaborationError}
              dismissLabel={t('composerDismissError')}
            />
          ) : null}
          {promptEnhance?.visible ? (
            <ComposerPromptEnhanceStatus enhance={promptEnhance} t={t} onOpenSettings={() => openSettings('agents')} />
          ) : null}
          {runtimeReady ? <div
            ref={side ? undefined : composerToolbarFitRef}
            className={`ds-composer-toolbar flex min-h-9 min-w-0 items-center gap-2 ${
              hasToolbarStart ? 'justify-between' : 'justify-end'
            }`}
          >
            {hasToolbarStart ? (
              <div className="ds-composer-toolbar-start flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overflow-y-hidden">
                {sideAgentControls ? (
                  <FloatingComposerAgentModePicker
                    surface="code"
                    disabled={sideAgentControls.disabled === true}
                    controls={{
                      contextKey: sideAgentControls.contextKey,
                      harnessId: sideAgentControls.harnessId,
                      harnessLabel: sideAgentControls.harnessLabel,
                      rows: sideAgentControls.rows,
                      loading: sideAgentControls.loading,
                      needsConfirm: sideAgentControls.needsConfirm,
                      onSelect: (harnessId: string) => sideAgentControls.onSelect(harnessId),
                      onOpen: sideAgentControls.onOpen,
                      onManage: sideAgentControls.onManage
                    }}
                  />
                ) : null}
                {showComposerMenuButton ? (
                  <>
                    <button
                      ref={composerMenuButtonRef}
                      type="button"
                      disabled={!canOpenComposerMenu}
                      onClick={handleComposerMenuButtonClick}
                      className={`ds-composer-menu-button ds-no-drag flex h-9 w-9 shrink-0 items-center justify-center text-ds-muted transition-[background-color,color,border-radius] duration-200 hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-45 ${
                        composerMenuOpen ? 'rounded-[11px] bg-ds-hover text-ds-ink' : 'rounded-full'
                      }`}
                      aria-expanded={composerMenuOpen}
                      aria-haspopup="menu"
                      aria-controls="floating-composer-action-menu"
                      aria-label={t('composerMenuTitle')}
                      title={t('composerMenuTitle')}
                    >
                      <Plus className={`h-5 w-5 transition-transform duration-[240ms] ease-[cubic-bezier(0.23,1,0.32,1)] ${composerMenuOpen ? 'rotate-45' : ''}`} strokeWidth={1.8} />
                    </button>
                    {hideModelPicker && agentSwitcherAvailable && mainAgentControls ? (
                      <FloatingComposerAgentModePicker
                        surface={agentSwitcher ? 'write' : taskSurface}
                        disabled={!canCompose || busy}
                        controls={mainAgentControls}
                      />
                    ) : null}
                    <FloatingComposerModeBadges context={context} />
                  </>
                ) : null}
                {showExecutionSettingsPicker && executionSettings && onExecutionSettingsChange ? (
                  <FloatingComposerExecutionPicker
                    agentPermission={sideAgentControls?.agentPermission ?? (externalAgent && adeComposer ? {
                      agentName: adeComposer.harnessLabel,
                      preview: (mode: KunToolPermissionMode) => selectedNativeAgentPreview(harnessRows.find((row) => row.definition.id === adeComposer.harnessId)) ??
                        nativePermissionPreview(adeComposer.harnessId, adeComposer.permissionModes, mode,
                          adeComposer.requestedPermissionMode, adeComposer.transport)
                    } : undefined)}
                    value={executionSettings}
                    applying={executionSettingsApplying}
                    disabled={!canCompose || busy || sideAgentControls?.disabled === true}
                    onChange={onExecutionSettingsChange}
                    onOpenPermissionSettings={() => openSettings('agents')}
                  />
                ) : null}
              </div>
            ) : null}
            <div
              className={`ds-composer-toolbar-actions flex min-w-0 items-center justify-end gap-1.5 ${
                hasToolbarStart || stretchModelPicker || dictation.status === 'recording' || side
                  ? 'flex-1'
                  : 'shrink-0'
              }`}
            >
              {dictation.status === 'recording' ? (
                <>
                  <VoiceRecordingStrip
                    getLevel={dictation.getLevel}
                    startedAtMs={dictation.startedAtMs}
                  />
                  <button
                    type="button"
                    onClick={() => dictation.stop('insert')}
                    className="ds-no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-ds-border bg-ds-card text-ds-ink transition hover:bg-ds-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/30"
                    aria-label={t('composerVoiceStop')}
                    title={t('composerVoiceStop')}
                  >
                    <Square className="h-3 w-3 fill-current" strokeWidth={2.4} />
                  </button>
                  <button
                    type="button"
                    data-composer-send
                    disabled={context.sourceConfirming === true}
                    onClick={context.onVoiceSend ?? (() => dictation.stop('send'))}
                    className="ds-no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-control text-control-foreground transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-tint/30"
                    aria-label={t('composerVoiceSend')}
                    title={t('composerVoiceSend')}
                  >
                    <Send className="h-4 w-4" strokeWidth={2.2} />
                  </button>
                </>
              ) : (
                <>
                  {side ? null : (
                    <FloatingComposerContextCapacity
                      compact={compact}
                      route={route}
                      activeThreadId={activeThreadId}
                      selectedModel={composerModel}
                      selectedProviderId={composerProviderId}
                      subscriptionSelection={quotaSelection}
                    />
                  )}
                  {adeComposerEnabled === true && !side && adeComposer &&
                    (adeComposer.managedDraft || adeComposer.boundWorkspaceId || adeComposer.prep) ? (
                    <FloatingComposerIsolationPicker
                      disabled={!canCompose || busy}
                      showPicker={!activeThreadId}
                      value={adeComposer.isolation}
                      prep={adeComposer.prep}
                      boundWorkspaceId={adeComposer.boundWorkspaceId}
                      boundWorkspacePath={activeThread?.workspace}
                      showBoundLocal={Boolean(activeThreadId && !adeComposer.boundWorkspaceId)}
                      worktreeDisabledReason={adeComposer.worktreeGit.status === 'not-git' ? t('adeWorktreeStart.notGit') : undefined}
                      onSelect={adeComposer.selectIsolation}
                      onRetryPrep={adeComposer.retryWorkspacePrep}
                    />
                  ) : null}
                  {hideModelPicker ? null : (
                    <FloatingComposerModelPicker
                      agentHarnessId={modelAgent
                        ? (modelAgent.harnessId === 'kun' || modelAgent.credentialMode === 'native-login' ? modelAgent.harnessId : undefined)
                        : adeComposer?.harnessId || activeThread?.harnessId || 'kun'}
                      compact={compact}
                      mode={modelPickerMode}
                      composerModel={composerModel}
                      composerProviderId={composerProviderId}
                      composerPickList={modelPickList}
                      composerModelGroups={modelGroups}
                      emptyModelState={modelAgent?.credentialMode === 'native-login'
                        ? nativeAgentEmptyModelState(modelAgent)
                        : modelAgent?.harnessId === 'cursor' ? modelAgent.modelsLoading ? 'loading' : modelAgent.modelsError ? 'unavailable' : undefined
                        : kunComposer && modelCatalogStatus !== 'ready'
                          ? modelCatalogStatus === 'error' ? 'unavailable' : 'loading' : undefined}
                      emptyModelReason={modelAgent?.modelsError}
                      allowedReasoningEfforts={modelAgent?.harnessId !== 'claude-code' ? undefined
                        : modelAgent.credentialMode === 'kun-gateway' ? ['off']
                        : context.mode === 'plan' || context.orchestration === 'graph' || activeThread?.roomContext ||
                          hasWorkbenchCapabilityConstraints(activeThread?.workbenchOrigin?.capabilityCeiling)
                          ? MODEL_REASONING_EFFORTS : undefined}
                      composerReasoningEffort={composerReasoningEffort}
                      composerFastMode={composerFastMode}
                      composerSpeedTier={composerSpeedTier}
                      onComposerSpeedTierChange={onComposerSpeedTierChange}
                      showProviderInModelLabel={showProviderInModelLabel}
                      canChangeModel={canChangeModel}
                      canChangeSpeed={canChangeSpeed}
                      stretch={stretchModelPicker || hasToolbarStart}
                      onOpenChange={externalAgent ? adeComposer?.onModelPickerOpen : undefined}
                      onComposerModelChange={onComposerModelChange}
                      onComposerReasoningEffortChange={onComposerReasoningEffortChange}
                      onComposerFastModeChange={onComposerFastModeChange}
                      onConfigureProviders={onConfigureProviders}
                      accountSettings={harnessAccountSettingsAction(modelAgent?.harnessId, modelAgent?.credentialMode, t, openSettings)}
                      quickEffort={!side}
                      agentRail={!hideModelPicker && agentSwitcherAvailable && mainAgentControls ? {
                        controls: mainAgentControls,
                        surface: agentSwitcher ? 'write' : taskSurface ?? 'code',
                        disabled: !canCompose,
                        kunModelGroups: (rawModelGroups ?? []).filter(isKunModelProviderGroup),
                        onPickModel: pickAgentModel
                      } : undefined}
                      renderNotice={agentOnlyGroups.length && adeComposer ? (close: () => void, browseAgent?: (harnessId: string) => void) => (
                        <ComposerAgentOnlyProviders groups={agentOnlyGroups} close={close}
                          {...(browseAgent ? { browseAgent } : {})}
                          onSwitch={(harnessId) => { if (canChangeModel) selectAgent(harnessId, agentSwitcher ? 'write' : 'code') }} onManage={manageAgent} />
                      ) : undefined}
                    />
                  )}
                  {hideModelPicker || side || externalAgent ? null : (
                    <FloatingComposerAgentPicker
                      compact={compact}
                      disabled={!canCompose || busy}
                      surface={composerAgentPickerSurface(route, taskSurface)}
                    />
                  )}
                  {!hideModelPicker && externalAgent && adeComposer ? (
                    <FloatingComposerNativeAgentPicker harnessId={adeComposer.harnessId} threadId={activeThreadId}
                      compact={compact} disabled={!canCompose || busy} />
                  ) : null}
                  {!hideModelPicker && externalAgent && adeComposer ? (
                    <FloatingComposerAgentSettings harnessId={adeComposer.harnessId} threadId={activeThreadId}
                      compact={compact} disabled={!canCompose || busy} />
                  ) : null}
                  {!side && showVoiceDictation ? (
                    <button
                      type="button"
                      disabled={dictation.status !== 'idle' || !canEditComposer}
                      onClick={dictation.toggle}
                      className="ds-composer-optional-action ds-composer-voice-action ds-no-drag flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-60"
                      aria-label={
                        dictation.status === 'starting' ? t('composerVoicePreparing')
                          : dictation.status === 'transcribing' ? t('composerVoiceTranscribing')
                          : t('composerVoiceStart')
                      }
                      title={
                        dictation.status === 'starting' ? t('composerVoicePreparing')
                          : dictation.status === 'transcribing' ? t('composerVoiceTranscribing')
                          : t('composerVoiceStart')
                      }
                    >
                      {dictation.status !== 'idle' ? (
                        <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2.2} />
                      ) : (
                        <Mic className="h-4 w-4" strokeWidth={2} />
                      )}
                    </button>
                  ) : null}
                  {!side && promptEnhance?.visible ? <ComposerPromptEnhanceButton enhance={promptEnhance} t={t} /> : null}
                  {queueDraft && !context.sourceConfirming && !compact && composerSendKey !== 'shiftEnter' ? (
                    <span className="ds-composer-queue-hint shrink-0 whitespace-nowrap px-1 text-[12px] text-ds-faint">
                      {t('composerDock.enterToQueue')}
                    </span>
                  ) : null}
                  {showScheduledSendButton && primaryActionKind !== 'interrupt' && handleScheduledSend ? (
                    <ScheduledSendTriggerButton
                      disabled={scheduledSendDisabled === true}
                      approvalPolicy={executionSettings?.approvalPolicy}
                      onSchedule={handleScheduledSend}
                    />
                  ) : null}
                  <FloatingComposerPrimaryAction kind={primaryActionKind ?? 'submit'} label={primaryActionLabel} queueDraft={queueDraft}
                    disabled={primaryActionDisabled === true} loading={primaryActionLoading === true}
                    onInterrupt={() => onInterrupt()} onSubmit={handlePrimaryAction} t={t} />
                </>
              )}
            </div>
          </div> : <div className="ds-composer-toolbar flex min-h-10 items-center gap-2 px-1 text-xs text-ds-faint"
            data-composer-waiting-for-kun role="status" aria-live="polite">
            {!runtimeOffline && <ActivityGlyph action="working" size={16} />}
            <span className="min-w-0 flex-1">{t(runtimeOffline ? 'composerOfflineHint' : 'waitingForKun')}</span>
            {(primaryActionKind === 'interrupt' || primaryActionKind === 'queue') && (
              <ComposerStopButton hasDraft={primaryActionKind === 'queue'} onInterrupt={() => onInterrupt()} t={t} />
            )}
          </div>}
        </div>
        {runtimeReady ? <FloatingComposerFooterView context={context} /> : null}
        </div>
        </div>
        {continueDialogOpen && adeComposer?.continuation ? (
          <CodexReferenceDialog
            workspaceRoot={effectiveWorkspaceRoot}
            fixedProvider={adeComposer.continuation.source}
            harnessId={adeComposer.continuation.harnessId}
            onClose={() => setContinueDialogOpen(false)}
            onCreated={(id) => {
              setContinueDialogOpen(false)
              void useChatStore.getState().selectThread(id)
            }}
          />
        ) : null}
    </>
  )
}

/** Empty model menu state for a native-login Agent, most actionable first. */
export function nativeAgentEmptyModelState(composer: {
  modelsLoading: boolean; modelsError?: string; nativeProfileReady?: boolean
}): 'loading' | 'agent-default' | 'agent-failed' | 'agent-not-ready' {
  if (composer.modelsLoading) return 'loading'
  if (composer.modelsError) return 'agent-failed'
  if (composer.nativeProfileReady === false) return 'agent-not-ready'
  return 'agent-default'
}
