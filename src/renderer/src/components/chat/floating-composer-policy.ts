import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import type { KunSpeechToTextSettingsV1, CodeAgentPresetV1 } from '@shared/app-settings'
import { isSpeechToTextConfigured } from '@shared/speech-to-text'
import type { AttachmentReference, ChatBlock, ReviewTarget } from '../../agent/types'
import type { AppRoute } from '../../store/chat-store-types'
import type { ComposerFileReference } from '../../lib/composer-file-references'
import type { DesignComposerContext } from '../../design/design-composer-context'
import type { QueuedComposerMessage } from './FloatingComposerQueuedMessages'
import type { ScheduledSendSelection } from './ScheduledSendPopover'
import type {
  AgentPermissionContext,
  ComposerExecutionSettings
} from './FloatingComposerExecutionPicker'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { ComposerReasoningEffort } from './FloatingComposerModelPicker'
import type { ResolveUserInput } from './use-composer-user-input'
import type { DesignTaskComposerProfile } from './FloatingComposerTaskProfile'
import type { ComposerTaskSurface } from './FloatingComposerTaskSurfacePicker'
import { queuedMessageGuidancePayload } from '../../store/queued-message-guidance'

export function shouldShowVoiceDictation(
  speechToText: KunSpeechToTextSettingsV1 | null | undefined,
  credentialReady = false
): boolean {
  return speechToText != null && isSpeechToTextConfigured(speechToText, { credentialReady })
}

/**
 * - interrupt: a turn runs and the draft is empty → grey Stop (Esc also stops).
 * - queue: a turn runs and the draft has a payload → the send queues it.
 * - submit: idle send.
 * `queue` and `submit` both run the primary send path (slash commands and
 * goal drafts still win inside it); only the look and tooltip differ.
 */
export type ComposerPrimaryActionKind = 'interrupt' | 'queue' | 'submit'

export function resolveComposerPrimaryActionKind({
  busy,
  input,
  attachmentUploadEnabled,
  attachmentCount,
  fileReferenceEnabled,
  fileReferenceCount
}: {
  busy: boolean
  input: string
  attachmentUploadEnabled: boolean
  attachmentCount: number
  fileReferenceEnabled: boolean
  fileReferenceCount: number
}): ComposerPrimaryActionKind {
  const hasDraftPayload = input.trim().length > 0
    || (attachmentUploadEnabled && attachmentCount > 0)
    || (fileReferenceEnabled && fileReferenceCount > 0)

  if (!busy) return 'submit'
  return hasDraftPayload ? 'queue' : 'interrupt'
}

export function returnQueuedMessageToComposer(
  message: QueuedComposerMessage,
  onRemove: (id: string) => void,
  setInput: (value: string) => void
): void {
  onRemove(message.id)
  setInput(message.displayText ?? message.text)
}

/**
 * OpenMausBot-style double-Enter steering: once a send lands in the queue
 * while a turn runs, a second Enter within this window steers the queue head
 * into the running turn instead of no-oping on the empty composer.
 */
export const DOUBLE_ENTER_STEER_WINDOW_MS = 1500

/**
 * Mirrors the queue dock's steer gate for the running-turn case only. Paused
 * and failed rows use retry semantics, not steering, so they are excluded;
 * `in_flight` rows remain steerable exactly as the dock's guide button allows.
 */
export function steerableQueuedMessage(
  message: QueuedComposerMessage | undefined,
  running: boolean
): QueuedComposerMessage | null {
  if (!message || !running) return null
  if (message.scheduledFor) return null
  if (message.editIntent || message.steeringRequest) return null
  if (
    message.deliveryState === 'starting' ||
    message.deliveryState === 'paused' ||
    message.deliveryState === 'failed'
  ) {
    return null
  }
  if (message.guidanceEligible === false) return null
  return queuedMessageGuidancePayload(message) !== null ? message : null
}

export function shouldSurfaceComposerUserInput(route: AppRoute, compact: boolean): boolean {
  // Write owns a single compact composer in its assistant rail, so it must
  // surface the same runtime gate there. Other compact composers mirror a main
  // Chat/Design surface and would duplicate the prompt if they rendered it.
  if (route === 'write' || route === 'papers') return true
  return !compact && (route === 'chat' || route === 'design')
}

/**
 * Pending runtime approvals for the composer takeover panel. Only the main
 * thread's composer surfaces them — side conversations carry their own block
 * list but cannot resolve approvals through the main-thread store, and an
 * idle thread's leftover `pending` block would hit a dead gate.
 */
export function listPendingComposerApprovals({
  blocks,
  busy,
  compact,
  route,
  side,
  hasScopedBlocks
}: {
  blocks: ChatBlock[]
  busy: boolean
  compact: boolean
  route: AppRoute
  side: boolean
  hasScopedBlocks: boolean
}): Extract<ChatBlock, { kind: 'approval' }>[] {
  if (hasScopedBlocks || side || !shouldSurfaceComposerUserInput(route, compact) || !busy) {
    return EMPTY_APPROVAL_BLOCKS
  }
  return blocks.filter(
    (block): block is Extract<ChatBlock, { kind: 'approval' }> =>
      block.kind === 'approval' && (block.status === 'pending' || block.status === 'submitting')
  )
}

export function shouldShowWorkspaceControls({
  compact,
  route,
  hasActiveThread,
  hasConversationStarted
}: {
  compact: boolean
  route: AppRoute
  hasActiveThread: boolean
  hasConversationStarted: boolean
}): boolean {
  return !compact && route === 'chat' && (!hasActiveThread || !hasConversationStarted)
}

export function shouldShowUsageHistory({
  compact,
  route,
  runtimeReady
}: {
  compact: boolean
  route: AppRoute
  runtimeReady: boolean
}): boolean {
  return !compact && route === 'chat' && runtimeReady
}

export function codeExecutionControlsAvailable(
  taskSurface: ComposerTaskSurface | undefined
): boolean {
  return taskSurface !== 'design'
}

/**
 * Agent identity, permission ladder and availability for one branch
 * conversation. Every callback applies to that branch only.
 */
export type SideAgentControls = {
  contextKey: string
  credentialMode?: 'native-login' | 'provider' | 'kun-gateway'
  selectionReady: boolean
  modelsLoading: boolean
  modelsError?: string
  nativeProfileReady: boolean
  rows: AdeHarnessRow[]
  loading: boolean
  harnessId: string
  harnessLabel: string
  /** Ask before retargeting a branch that already produced turns. */
  needsConfirm: (nextHarnessId: string) => boolean
  onSelect: (harnessId: string) => void
  onOpen: () => void
  onManage: (harnessId?: string) => void
  /** Native permission wording for the selected external Agent. */
  agentPermission?: AgentPermissionContext
  disabled?: boolean
}
export type { DesignComposerContext } from '../../design/design-composer-context'

export type FloatingComposerProps = {
  /** Only the thread whose messages and reply field this host is displaying. */
  predictionContext?: { threadId: string | null | undefined; blocks: readonly ChatBlock[] }
  variant?: 'default' | 'compact' | 'side'
  workspaceRootOverride?: string
  /** Bind compact or side composers to the thread they render. */
  activeThreadIdOverride?: string | null
  /** Blocks owned by the thread rendered by this composer. */
  userInputBlocksOverride?: ChatBlock[]
  /** Resolver paired with userInputBlocksOverride. */
  onResolveUserInput?: ResolveUserInput
  input: string
  setInput: (v: string) => void
  mode: 'plan' | 'agent' | 'auto'
  setMode: (m: 'plan' | 'agent' | 'auto') => void
  /** Next-turn intent. Undefined hides the control on compact/non-Code surfaces. */
  taskSurface?: ComposerTaskSurface
  taskSurfaceLocked?: boolean
  /** Gives an empty conversation a larger composer; task intent remains in its toolbar. */
  emptyTaskLayout?: boolean
  /** Surface-specific idle placeholder (runtime, queue and plan hints still win). */
  placeholderOverride?: string
  /**
   * Code's Agent controls (Kun / external Agents, permission, "+") on a
   * composer outside Code, e.g. the Work assistant. Sends must route through
   * the composer's Agent too (`useComposerAgent`).
   */
  agentSwitcher?: boolean
  /** GUI-only Laboratory availability for Automatic (plan + build). */
  autoPlanBuildEnabled?: boolean
  designTaskProfile?: DesignTaskComposerProfile
  designProfileLocked?: boolean
  imageGenerationEnabled?: boolean
  imageGenerationAvailable?: boolean
  imageGenerationReason?: string
  onTaskSurfaceChange?: (surface: ComposerTaskSurface) => void
  onDesignTaskProfileChange?: (patch: Partial<DesignTaskComposerProfile>) => void
  onConfigureImageGeneration?: () => void
  orchestration?: 'direct' | 'graph'
  graphEnabled?: boolean
  onOrchestrationChange?: (mode: 'direct' | 'graph') => void
  onOpenGraph?: (runId: string, nodeId?: string) => void
  onOpenGraphChild?: (
    runId: string,
    nodeId: string,
    attemptId: string,
    childThreadId: string
  ) => void
  /** Hard-disable editing and submission for an external destructive operation. */
  disabled?: boolean
  /** Visible explanation when an external lifecycle makes the composer read-only. */
  disabledReason?: string
  busy: boolean
  currentTurnOrchestration?: 'direct' | 'graph' | null
  runtimeReady: boolean
  hasActiveThread: boolean
  composerModel: string
  composerProviderId?: string
  composerPickList: string[]
  composerModelGroups?: ModelProviderModelGroup[]
  composerReasoningEffort?: string
  composerFastMode?: boolean
  composerSpeedTier?: 'standard' | 'priority' | 'ultrafast'
  /** Selected Code-persona preset id; undefined hides the picker (non-Code surfaces). */
  composerPersonaId?: string
  codeAgentPresets?: readonly CodeAgentPresetV1[]
  showProviderInModelLabel?: boolean
  onComposerModelChange: (modelId: string, providerId?: string) => void
  onComposerReasoningEffortChange?: (effort: ComposerReasoningEffort) => void
  onComposerFastModeChange?: (enabled: boolean) => void
  onComposerSpeedTierChange?: (tier: 'standard' | 'priority' | 'ultrafast') => void
  onComposerPersonaChange?: (presetId: string) => void
  onConfigureProviders?: () => void
  hideModelPicker?: boolean
  modelPickerMode?: 'select' | 'combobox'
  modelControlVariant?: 'combined' | 'split'
  queuedMessages: QueuedComposerMessage[]
  onRemoveQueuedMessage: (id: string) => void
  onRestoreQueuedMessageToComposer?: (id: string) => boolean | void | Promise<boolean | void>
  onReorderQueuedMessage?: (
    id: string,
    targetId: string,
    position: 'before' | 'after'
  ) => void
  onGuideQueuedMessage?: (id: string) => void | Promise<unknown>
  onSendScheduledMessageNow?: (id: string) => void | Promise<unknown>
  onRescheduleQueuedMessage?: (id: string, input: ScheduledSendSelection) => void | Promise<unknown>
  onResumeQueuedMessages?: () => void | Promise<unknown>
  attachments?: AttachmentReference[]
  attachmentUploadEnabled?: boolean
  attachmentUploadBusy?: boolean
  attachmentUploadError?: string | null
  contextChips?: DesignComposerContext[]
  fileReferenceEnabled?: boolean
  fileReferences?: ComposerFileReference[]
  extraFileMentionCandidates?: ComposerFileReference[]
  webAccessAvailable?: boolean
  executionSettings?: ComposerExecutionSettings | null
  executionSettingsApplying?: boolean
  /**
   * Branch-scoped Agent controls. Present only on the side-conversation
   * composer: values and callbacks belong to that branch, so selecting an Agent
   * here never writes the main composer selection.
   */
  sideAgentControls?: SideAgentControls
  skillCommands?: Array<{
    id: string
    name: string
    description?: string
    root?: string
    scope?: 'project' | 'global'
    legacy?: boolean
    triggers?: {
      commands?: string[]
      fileTypes?: string[]
      promptPatterns?: string[]
    }
  }>
  disabledSkillIds?: string[]
  onPickAttachments?: (files: File[]) => void
  onPasteClipboardImage?: (options?: { silentNoImage?: boolean }) => void | Promise<void>
  onPasteLongText?: (text: string) => void | Promise<void>
  onRemoveAttachment?: (id: string) => void
  onRemoveContextChip?: (id: string) => void
  onAddFileReference?: (reference: ComposerFileReference) => void
  onPickFileReferences?: () => void
  onOpenFileReferencePicker?: () => void
  onOpenDesignReferencePicker?: () => void
  onRemoveFileReference?: (relativePath: string) => void
  onSend: (schedule?: ScheduledSendSelection) => void
  onInterrupt: (options?: { discard?: boolean }) => void
  onPlanCommand?: () => void
  onNewCommand?: () => void
  /** Starts a new structured requirement from the empty Code home. */
  onNewRequirement?: () => void
  /** Worktree parallel mode toggle (single-use per new conversation). */
  useWorktreePool?: boolean
  worktreeBranch?: string
  onWorktreeBranchChange?: (branch: string) => void
  onToggleWorktreeMode?: () => void
  onReviewCommand?: (target: ReviewTarget) => void
  onExecutionSettingsChange?: (patch: Partial<ComposerExecutionSettings>) => void
  /**
   * When set, the `/btw` slash command is offered. It is omitted from
   * side-conversation composers (non-goal: no nested `/btw`).
   */
  onBtwCommand?: (seedText?: string) => void
  /**
   * Hide the `/btw` slash entry (e.g. inside a side conversation).
   */
  hideBtwCommand?: boolean
}

export const EMPTY_MODEL_GROUPS: ModelProviderModelGroup[] = []
export const EMPTY_ATTACHMENTS: AttachmentReference[] = []
export const EMPTY_CONTEXT_CHIPS: DesignComposerContext[] = []
export const EMPTY_FILE_REFERENCES: ComposerFileReference[] = []
export const EMPTY_SKILL_COMMANDS: NonNullable<FloatingComposerProps['skillCommands']> = []
export const EMPTY_APPROVAL_BLOCKS: Extract<ChatBlock, { kind: 'approval' }>[] = []

export function formatGoalElapsedSeconds(seconds: number): string {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  if (value < 60) return `${value}s`
  const minutes = Math.floor(value / 60)
  const remainingSeconds = value % 60
  if (value < 3600) {
    return remainingSeconds === 0
      ? `${minutes}m`
      : `${minutes}m ${remainingSeconds}s`
  }
  const hours = Math.floor(value / 3600)
  const remainingMinutes = Math.floor((value % 3600) / 60)
  return remainingMinutes === 0
    ? `${hours}h`
    : `${hours}h ${remainingMinutes}m`
}

export function shouldShowGoalFloater({
  compact,
  hasActiveGoal,
  slashQuery,
  goalPanelOpen,
  composerMenuOpen
}: {
  compact: boolean
  hasActiveGoal: boolean
  slashQuery: string | null
  goalPanelOpen: boolean
  composerMenuOpen: boolean
}): boolean {
  return !compact && hasActiveGoal && slashQuery == null && !goalPanelOpen && !composerMenuOpen
}
