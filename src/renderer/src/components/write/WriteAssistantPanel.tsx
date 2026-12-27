import { useContext, useEffect, useMemo, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  Loader2,
  MessageSquareQuote,
  ArrowLeftRight,
  PanelRightClose,
  Plus,
  TextSelect,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AttachmentReference, RuntimeConnectionStatus, ChatBlock } from '../../agent/types'
import type { CoreRuntimeSkillJson } from '../../agent/kun-contract'
import type { QueuedUserMessage } from '../../store/chat-store-types'
import { useChatStore } from '../../store/chat-store'
import { usePaperModeStore } from '../../paper/paper-mode-store'
import { usePaperStore } from '../../write/paper/paper-store'
import { paperUnitDirForFile, paperUnitDirFromKnownUnits } from '../../write/paper/paper-unit'
import {
  clearUnreadCompletion,
  completionIsCurrentlyVisible
} from '../../store/unread-completions'
import type { ModelProviderModelGroup } from '@shared/kun-gui-api'
import {
  useWriteWorkspaceStore,
  writeBasenameFromPath,
  writeJoinPath,
  writeRelativeToWorkspace
} from '../../write/write-workspace-store'
import { writeThreadIdsForFile, readWriteThreadRegistry } from '../../write/write-thread-registry'
import { workWhiteboardThreadIds } from '../../write/work-whiteboard'
import { useWorkContextStore, workContextKey } from '../../write/work-context-store'
import { WorkContextChip, type WorkContextDescriptor } from './WorkContextChip'
import { selectFocusedPresentationView } from '../../write/write-presentation-view-state'
import { useWorkAnswerActions } from './use-work-answer-actions'
import { WorkAnswerScope } from './work-answer-scope'
import { LazyMessageTimeline } from '../chat/LazyMessageTimeline'
import { FloatingComposer } from '../chat/FloatingComposer'
import type { FloatingComposerProps } from '../chat/floating-composer-policy'
import type { ComposerReasoningEffort } from '../chat/FloatingComposerModelPicker'
import { SubagentReturnBar } from '../chat/message-timeline-empty'
import { WriteAssistantSparkleIcon } from './WriteAssistantIcons'
import { WriteAssistantEmptyState } from './WriteAssistantEmptyState'
import { WorkHomeActions, WorkHomeHero, WorkKunAvatar } from './WorkHomeEmptyState'
import { WorkHomeCards } from './WorkHomeCards'
import {
  useWorkAssistantAlone,
  useWorkAssistantSwapped,
  useWorkConversationStage,
  WorkStageChromeContext
} from '../../write/work-conversation-stage'
import { useWorkSlotsStore } from '../../write/work-slots-store'
import { focusedPaperViewId, paperResearchStageActive } from '../../paper/paper-view'
import type { WritePaperViewId } from '../../write/write-workspace-store-types'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import { workSessionDisplayTitle } from '../../write/work-sessions-model'
import { useWorkSessionStore } from '../../write/work-session-store'
import { prepareWorkSessionForSend } from '../../write/work-session-actions'
import { workAssistantHarnessId } from '../../write/work-assistant-agent'
import { AgentIcon } from '../agent-icon'
import { WritePanelTabbed } from './WriteRightPanelHeader'
import './work-stage.css'
import './work-home.css'
import { WritePresentationViewChip } from './WritePresentationViewChip'
import { useChildThreadViewer } from './useChildThreadViewer'
import { useWorkComposerReferenceProps } from './use-work-composer-references'
import { WorkSessionFileChips } from './WorkSessionFileChips'
import { WorkPaperSearchChip } from './WorkPaperSearchChip'
import { activeComposerDraft, useActiveComposerDraft, useDraftField } from '../../store/composer-draft-store'
import {
  useWorkbenchLiveAssistant,
  useWorkbenchLiveReasoning
} from '../workbench/workbench-live-text'

type Props = {
  input?: string
  setInput?: (value: string) => void
  predictionVisible?: boolean
  mode: 'plan' | 'agent' | 'auto'
  setMode: (value: 'plan' | 'agent' | 'auto') => void
  busy: boolean
  runtimeConnection: RuntimeConnectionStatus
  activeThreadId: string | null
  blocks: ChatBlock[]
  liveReasoning?: string
  liveAssistant?: string
  composerModel: string
  composerProviderId?: string
  composerPickList: string[]
  composerModelGroups?: ModelProviderModelGroup[]
  skillCommands?: CoreRuntimeSkillJson[]
  disabledSkillIds?: string[]
  composerReasoningEffort: ComposerReasoningEffort
  composerFastMode: boolean
  setComposerModel: (modelId: string, providerId?: string) => void
  setComposerReasoningEffort: (effort: ComposerReasoningEffort) => void
  setComposerFastMode: (enabled: boolean) => void
  /** Code's permission setting; Work and Code run the same Agent. */
  executionSettings?: FloatingComposerProps['executionSettings']
  executionSettingsApplying?: boolean
  onExecutionSettingsChange?: FloatingComposerProps['onExecutionSettingsChange']
  queuedMessages: QueuedUserMessage[]
  removeQueuedMessage: (id: string) => void
  guideQueuedMessage: (id: string) => void | Promise<unknown>
  attachments?: AttachmentReference[]
  attachmentUploadEnabled?: boolean
  attachmentUploadBusy?: boolean
  attachmentUploadError?: string | null
  onPickAttachments?: (files: File[]) => void
  onPasteClipboardImage?: (options?: { silentNoImage?: boolean }) => void | Promise<void>
  onPasteLongText?: (text: string) => void
  onRemoveAttachment?: (id: string) => void
  onSend: () => void
  onInterrupt: (options?: { discard?: boolean }) => void
  onRetryConnection: () => void
  onOpenSettings: () => void
  onConfigureProviders?: () => void
  onNewConversation: () => void
  onPickWorkspace: () => void
  onCollapse: () => void
  className?: string
}

const EMPTY_SKILL_COMMANDS: CoreRuntimeSkillJson[] = []

/** Context chip label for a library/discover page, which opens no file. */
const PAPER_VIEW_LABEL_KEYS: Record<WritePaperViewId, string> = {
  library: 'workSidebarLibrary',
  'discover:search': 'writePaperDiscoverTab_search',
  'discover:arxiv': 'writePaperDiscoverNav_arxiv',
  'discover:venue': 'writePaperDiscoverNav_venue',
  'discover:feeds': 'writePaperDiscoverNav_feeds'
}

export function WriteAssistantPanel({
  input: inputProp,
  setInput: setInputProp,
  predictionVisible = true,
  mode,
  setMode,
  busy,
  runtimeConnection,
  activeThreadId,
  blocks,
  liveReasoning: liveReasoningProp,
  liveAssistant: liveAssistantProp,
  composerModel,
  composerProviderId,
  composerPickList,
  composerModelGroups = [],
  skillCommands = EMPTY_SKILL_COMMANDS,
  disabledSkillIds,
  composerReasoningEffort,
  composerFastMode,
  setComposerModel,
  setComposerReasoningEffort,
  setComposerFastMode,
  executionSettings = null,
  executionSettingsApplying = false,
  onExecutionSettingsChange,
  queuedMessages,
  removeQueuedMessage,
  guideQueuedMessage,
  attachments = [],
  attachmentUploadEnabled = false,
  attachmentUploadBusy = false,
  attachmentUploadError = null,
  onPickAttachments,
  onPasteClipboardImage,
  onPasteLongText,
  onRemoveAttachment,
  onSend,
  onInterrupt,
  onRetryConnection,
  onOpenSettings,
  onConfigureProviders,
  onNewConversation,
  onCollapse,
  className = ''
}: Props): ReactElement {
  const { t } = useTranslation('common')
  // The shell no longer renders on every keystroke or token, so the panel owns
  // its draft and live-text subscriptions.
  const draft = useActiveComposerDraft()
  const [draftInput, setDraftInput] = useDraftField(draft, 'text')
  const input = inputProp ?? draftInput
  const setInput: (value: string) => void = setInputProp ?? setDraftInput
  const liveAssistantFromStore = useWorkbenchLiveAssistant()
  const liveReasoningFromStore = useWorkbenchLiveReasoning()
  const liveAssistant = liveAssistantProp ?? liveAssistantFromStore
  const liveReasoning = liveReasoningProp ?? liveReasoningFromStore
  // Field-level subscription: keeps the assistant panel from re-rendering on
  // fileContent updates emitted for every keystroke in the editor.
  const {
    workspaceRoot,
    activeFilePath,
    selection,
    quotedSelections,
    quoteCurrentSelection,
    removeQuotedSelection,
    activeWhiteboard,
    contextKey,
    researchActive
  } = useWriteWorkspaceStore(
    useShallow((s) => ({
      workspaceRoot: s.workspaceRoot,
      activeFilePath: s.activeFilePath,
      selection: s.selection,
      quotedSelections: s.quotedSelections,
      quoteCurrentSelection: s.quoteCurrentSelection,
      removeQuotedSelection: s.removeQuotedSelection,
      activeWhiteboard: s.activeWhiteboardId ? s.whiteboards[s.activeWhiteboardId] ?? null : null,
      contextKey: workContextKey(s),
      researchActive: paperResearchStageActive(s)
    }))
  )
  // Nothing open: the panel is the center stage (Code-like home/conversation).
  const answerActions = useWorkAnswerActions(workspaceRoot, activeThreadId)
  const stage = useWorkConversationStage()
  const swapped = useWorkAssistantSwapped()
  const alone = useWorkAssistantAlone()
  const swapSlots = useWorkSlotsStore((state) => state.swap)
  const stageChrome = useContext(WorkStageChromeContext)
  const tabbed = useContext(WritePanelTabbed)
  const detachedKey = useWorkContextStore((s) => s.detachedKey)
  // A removed chip only applies to the item it was removed from.
  useEffect(() => {
    if (detachedKey && detachedKey !== contextKey) useWorkContextStore.getState().attach()
  }, [contextKey, detachedKey])
  const listedTitle = useWorkSessionStore((s) => s.titles)
  const composerSpeedTier = useChatStore((s) => s.composerSpeedTier)
  const setComposerSpeedTier = useChatStore((s) => s.setComposerSpeedTier)
  const sessionTitle = useChatStore((s) => {
    const thread = s.threads.find((candidate) => candidate.id === s.activeThreadId)
    return workSessionDisplayTitle(thread?.title, thread?.titleAuto, thread?.id)
  }) || (activeThreadId ? listedTitle[activeThreadId] ?? '' : '')
  const agentHarnessId = useChatStore(workAssistantHarnessId)
  const paperEntries = usePaperModeStore((s) => s.entries)
  const readerPage = usePaperModeStore((s) => s.readerPage)
  const knownUnits = usePaperStore((s) => s.unitsByDir)
  // Active paper unit (relative dir) resolved against the library index and
  // the store's known units — drives the context header, the composer chip,
  // and the papers-only empty-state prompts.
  const activeUnitRel = (() => {
    if (!activeFilePath || !workspaceRoot) return null
    const abs = paperUnitDirFromKnownUnits(
      workspaceRoot,
      activeFilePath,
      paperEntries.map((e) => e.unitDir)
    ) ?? paperUnitDirFromKnownUnits(
      workspaceRoot,
      activeFilePath,
      Object.keys(knownUnits)
    )
    return abs ? paperUnitDirForFile(abs, workspaceRoot) : null
  })()
  const activePaperEntry = activeUnitRel
    ? paperEntries.find((e) => e.unitDir === activeUnitRel) ?? null
    : null
  const paperContextLabel = activePaperEntry?.meta.title ?? null
  const activeFileLabel = activeFilePath
    ? writeRelativeToWorkspace(workspaceRoot, activeFilePath)
    : t('writeNoFileOpen')
  const paperView = useWriteWorkspaceStore(focusedPaperViewId)
  const libraryTotal = usePaperModeStore((s) => s.counts.total)
  const paperContext = Boolean(activeUnitRel || paperView)
  const threadCount = useChatStore((s) => s.threads.length)
  // What is open, as the current session's context chip. Its session list is
  // read from the registry only when the item (or the thread list) changes.
  const context = useMemo((): WorkContextDescriptor | null => {
    if (!workspaceRoot || !contextKey) return null
    const registry = readWriteThreadRegistry()
    if (paperView) {
      // A session that took the stage from the research page is not a research run.
      if (researchActive && !swapped) return { kind: 'research', key: contextKey, label: t('paperResearchContext'), sessionIds: [] }
      if (paperView === 'library') {
        return { kind: 'library', key: contextKey, label: t('workSidebarLibrary'),
          detail: t('workContextPaperCount', { count: libraryTotal }), sessionIds: [] }
      }
      return { kind: 'discover', key: contextKey, label: t(PAPER_VIEW_LABEL_KEYS[paperView]), sessionIds: [] }
    }
    if (activeWhiteboard) {
      return { kind: 'whiteboard', key: contextKey, label: activeWhiteboard.title,
        sessionIds: workWhiteboardThreadIds(activeWhiteboard) }
    }
    if (activeUnitRel) {
      return {
        kind: 'paper', key: contextKey, label: paperContextLabel ?? writeBasenameFromPath(activeUnitRel),
        ...(readerPage && readerPage.unitDir === activeUnitRel ? { detail: `p.${readerPage.page}/${readerPage.pageCount || '–'}` } : {}),
        sessionIds: writeThreadIdsForFile(workspaceRoot, writeJoinPath(workspaceRoot, activeUnitRel), registry)
      }
    }
    if (activeFilePath) {
      return { kind: 'file', key: contextKey, label: writeBasenameFromPath(activeFilePath),
        sessionIds: writeThreadIdsForFile(workspaceRoot, activeFilePath, registry) }
    }
    return null
    // threadCount/activeThreadId: a new session about this item joins its list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFilePath, activeThreadId, activeUnitRel, activeWhiteboard, contextKey, libraryTotal, paperContextLabel,
    paperView, readerPage, researchActive, swapped, t, threadCount, workspaceRoot])
  const presentationView = useWriteWorkspaceStore(selectFocusedPresentationView)
  const referenceProps = useWorkComposerReferenceProps(workspaceRoot, draft)
  const {
    childThreadId,
    childBlocks,
    childStatus,
    childLoading,
    childError,
    viewingChildThread,
    openChildThread,
    closeChildThread
  } = useChildThreadViewer(`${activeFilePath ?? ''}\u0000${activeThreadId ?? ''}\u0000${workspaceRoot}`)

  useEffect(() => {
    const threadId = childThreadId?.trim() || activeThreadId?.trim() || null
    useChatStore.getState().setWriteAssistantVisibleThreadId(threadId)
    if (threadId) {
      useChatStore.setState((state) => ({
        unreadThreadIds: completionIsCurrentlyVisible(state, threadId)
          ? clearUnreadCompletion(state.unreadThreadIds, threadId)
          : state.unreadThreadIds
      }))
    }
    return () => {
      const state = useChatStore.getState()
      if (state.writeAssistantVisibleThreadId === threadId) {
        state.setWriteAssistantVisibleThreadId(null)
      }
    }
  }, [activeThreadId, childThreadId])

  // A running session keeps going in the background; a new one is a draft.
  const canCreateConversation = runtimeConnection === 'ready' && !viewingChildThread
  const startNewConversation = (): void => onNewConversation()
  const hasParentTimeline =
    blocks.length > 0 || liveReasoning.trim().length > 0 || liveAssistant.trim().length > 0
  const home = stage && !hasParentTimeline && !viewingChildThread
  const selectionIsReadOnly = selection.sourceKind != null && selection.sourceKind !== 'text'
  const selectionIsSpreadsheet = selection.sourceKind === 'spreadsheet'
  const selectionActionLabel = selectionIsSpreadsheet
    ? t('writeAssistantQuoteSpreadsheetSelection')
    : t(selectionIsReadOnly ? 'writeAssistantExplainPdfSelection' : 'writeAssistantPolishSelection')
  const selectionActionDescription = selectionIsSpreadsheet
    ? selection.charCount > 0
      ? t('writeAssistantQuoteSpreadsheetSelectionActiveSub', {
          sheet: selection.sheetName || t('writeSpreadsheetUnknownSheet'),
          range: selection.cellRange || '—',
          count: selection.charCount
        })
      : t('writeAssistantQuoteSpreadsheetSelectionSub')
    : t(selectionIsReadOnly ? 'writeAssistantExplainPdfSelectionSub' : 'writeAssistantPolishSelectionSub')
  const showSpreadsheetQuoteCandidate =
    !viewingChildThread && selectionIsSpreadsheet && selection.charCount > 0

  const setAssistantPrompt = (prompt: string): void => {
    setInput(input.trim() ? `${input.trim()}\n\n${prompt}` : prompt)
  }

  const quoteSelectionForAssistant = (): void => {
    if (!workspaceRoot.trim()) return
    quoteCurrentSelection(workspaceRoot)
    if (!input.trim()) {
      setInput(t(selectionIsReadOnly ? 'writeAssistantExplainPdfSelectionPrompt' : 'writeAssistantPolishSelectionPrompt'))
    }
  }

  const quoteSpreadsheetSelection = (): void => {
    if (!workspaceRoot.trim()) return
    quoteCurrentSelection(workspaceRoot)
  }

  return (
    <aside
      className={`write-assistant-panel ds-sidebar-surface ds-no-drag flex min-h-0 flex-col border-l border-ds-border-muted backdrop-blur-xl ${stage ? 'is-stage ' : ''}${swapped ? 'is-swapped ' : ''}${home ? 'is-home ' : ''}${className}`}
      data-work-assistant={stage ? 'stage' : 'panel'}
    >
      <div className="write-assistant-header ds-sidebar-surface-chrome relative shrink-0">
        <div className="flex h-[52px] min-w-0 items-center gap-1 border-b border-ds-border-muted pl-4 pr-2.5">
          {stage && stageChrome ? (
            <div className={`mr-1.5 flex shrink-0 items-center ${stageChrome.leftSidebarCollapsed ? 'ds-window-controls-collapsed-titlebar-inset' : ''}`}>
              <SidebarTitlebarToggleButton
                onClick={stageChrome.onToggleLeftSidebar}
                title={stageChrome.leftSidebarCollapsed ? t('sidebarExpand') : t('sidebarCollapse')}
                ariaLabel={stageChrome.leftSidebarCollapsed ? t('sidebarExpand') : t('sidebarCollapse')}
              />
            </div>
          ) : null}
          {/* Who answers: Kun, or the external Agent picked in the composer. */}
          {agentHarnessId === 'kun'
            ? <WorkKunAvatar variant={paperContext ? 'researcher' : 'writer'} size={22} />
            : <AgentIcon harnessId={agentHarnessId} size={22} />}
          {/* The header names the current session; the sidebar lists them all. */}
          <span className="write-assistant-session-title ml-2 text-[14px] font-semibold tracking-[-0.01em] text-ds-ink"
            data-placeholder={sessionTitle ? undefined : 'true'} title={sessionTitle || t('workSessionNew')}>
            {sessionTitle || t('workSessionNew')}
          </span>
          <button
            type="button"
            onClick={startNewConversation}
            disabled={!canCreateConversation}
            className="write-panel-icon-button disabled:cursor-not-allowed disabled:opacity-45"
            aria-label={t('writeAssistantNewConversation')}
            title={t('writeAssistantNewConversation')}
          >
            <Plus className="h-4 w-4" strokeWidth={2} />
          </button>
          {alone ? null : (
            <button
              type="button"
              onClick={swapSlots}
              className="write-panel-icon-button"
              data-work-swap-slots={swapped ? 'file' : 'session'}
              aria-label={swapped ? t('workSwapToFile') : t('workSwapToSession')}
              title={swapped ? t('workSwapToFile') : t('workSwapToSession')}
            >
              <ArrowLeftRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
          )}
          {stage || tabbed ? null : (
            <button
              type="button"
              onClick={onCollapse}
              className="write-panel-icon-button"
              aria-label={t('rightPanelCollapse')}
              title={t('rightPanelCollapse')}
            >
              <PanelRightClose className="h-4 w-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
        {context || (selection.charCount > 0 && !viewingChildThread) ? (
        <div className="write-assistant-context flex min-w-0 items-center gap-1.5 border-b border-ds-border-muted px-4 py-2.5"
          data-work-context={context?.kind}>
          {context ? <WorkContextChip context={context} disabled={busy} /> : null}
          {selection.charCount > 0 && !viewingChildThread ? (
            <span className="write-context-chip is-accent shrink-0">
              <TextSelect className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              {t('workAssistantSelectionChip', { count: selection.charCount })}
            </span>
          ) : null}
        </div>
        ) : null}
      </div>

      <div className="write-assistant-body ds-sidebar-surface-body flex min-h-0 flex-1 flex-col overflow-hidden">
        {viewingChildThread ? (
          <>
            <div
              className="ds-sidebar-surface-chrome shrink-0 border-b border-ds-border-muted/80 px-4 py-3 backdrop-blur-xl"
              data-testid="write-subagent-session-header"
            >
              <div className="flex min-w-0 items-center gap-2">
                <WriteAssistantSparkleIcon className="h-4 w-4 shrink-0 text-accent" />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ds-ink">
                  {t('subagentSessionBannerTitle')}
                </span>
                <span className="max-w-[45%] truncate text-[10.5px] text-ds-faint">
                  {childLoading ? t('designRailChildLoading') : childStatus || childThreadId}
                </span>
              </div>
              {childError ? (
                <div className="mt-2 rounded-lg border border-red-200 bg-red-50/80 px-2.5 py-2 text-[12px] leading-5 text-red-700 dark:border-red-800/50 dark:bg-red-500/10 dark:text-red-200">
                  {t('designRailChildError')}: {childError}
                </div>
              ) : null}
            </div>
            <div className="write-assistant-timeline flex min-h-0 flex-1 flex-col overflow-hidden">
              {childLoading && childBlocks.length === 0 ? (
                <div className="flex min-h-40 flex-1 items-center justify-center gap-2 text-[12.5px] font-medium text-ds-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-accent" strokeWidth={2} />
                  {t('designRailChildLoading')}
                </div>
              ) : childBlocks.length > 0 ? (
                <LazyMessageTimeline
                  blocks={childBlocks}
                  liveReasoning=""
                  live=""
                  activeThreadId={childThreadId}
                  runtimeConnection={runtimeConnection}
                  onRetryConnection={onRetryConnection}
                  onOpenSettings={onOpenSettings}
                  onSelectSuggestion={(text) => setInput(text)}
                  onOpenChildThread={openChildThread}
                  compactCards
                />
              ) : (
                <div className="flex min-h-40 flex-1 items-center justify-center px-6 text-center text-[12.5px] leading-5 text-ds-muted">
                  {t('designRailChildLoading')}
                </div>
              )}
            </div>
          </>
        ) : hasParentTimeline ? (
          <div className="write-assistant-timeline flex min-h-0 flex-1 flex-col overflow-hidden">
            <WorkAnswerScope.Provider value={answerActions}>
              <LazyMessageTimeline
                blocks={blocks}
                liveReasoning={liveReasoning}
                live={liveAssistant}
                activeThreadId={activeThreadId}
                runtimeConnection={runtimeConnection}
                onRetryConnection={onRetryConnection}
                onOpenSettings={onOpenSettings}
                onSelectSuggestion={(text) => setInput(text)}
                onOpenChildThread={openChildThread}
                compactCards={!stage}
              />
            </WorkAnswerScope.Provider>
          </div>
        ) : home ? null : (
          <WriteAssistantEmptyState
            papersSurface={paperContext}
            paperContextLabel={paperContextLabel}
            activeFileLabel={activeFileLabel}
            selectionCharCount={selection.charCount}
            selectionIsSpreadsheet={selectionIsSpreadsheet}
            selectionActionLabel={selectionActionLabel}
            selectionActionDescription={selectionActionDescription}
            setAssistantPrompt={setAssistantPrompt}
            quoteSelectionForAssistant={quoteSelectionForAssistant}
            t={t}
          />
        )}
      </div>

      <div className="write-assistant-footer ds-sidebar-surface-chrome shrink-0 border-t border-ds-border-muted px-3 pb-3 pt-3">
        {home ? <WorkHomeHero /> : null}
        {stage ? <WorkSessionFileChips /> : null}
        {!viewingChildThread && presentationView ? (
          <WritePresentationViewChip view={presentationView} />
        ) : null}
        {showSpreadsheetQuoteCandidate ? (
          <div
            className="mb-3 flex min-w-0 items-center gap-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-[12px] text-ds-muted"
            data-selection-ignore="true"
            data-testid="write-spreadsheet-selection-quote"
          >
            <MessageSquareQuote className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-300" strokeWidth={1.9} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-ds-ink">
                {selectionActionLabel}
              </span>
              <span className="block truncate text-[11px] text-ds-faint" title={selectionActionDescription}>
                {selectionActionDescription}
              </span>
            </span>
            <button
              type="button"
              onClick={quoteSpreadsheetSelection}
              className="shrink-0 rounded-lg bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-700 transition hover:bg-amber-500/25 dark:text-amber-200"
            >
              {t('writeSelectionQuote')}
            </button>
          </div>
        ) : null}
        {!viewingChildThread && quotedSelections.length > 0 ? (
          <div className="mb-3 flex flex-col gap-1.5">
            {quotedSelections.map((quote) => (
              <div
                key={quote.id}
                className="flex min-w-0 items-center gap-2 rounded-xl border border-accent/20 bg-accent/10 px-3 py-2 text-[12px] text-ds-muted"
              >
                <MessageSquareQuote className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.9} />
                <span className="min-w-0 flex-1 truncate">
                  {quote.sourceTitle}
                  {(quote.sourceKind === 'pdf' || quote.sourceKind === 'word') && quote.pageStart != null && quote.pageEnd != null
                    ? ` · p.${quote.pageStart === quote.pageEnd ? quote.pageStart : `${quote.pageStart}-${quote.pageEnd}`}`
                    : quote.sourceKind === 'presentation' && quote.slide != null
                      ? ` · Slide ${quote.slide}`
                      : quote.sourceKind === 'spreadsheet' && quote.sheetName && quote.cellRange
                        ? ` · ${quote.sheetName}!${quote.cellRange}`
                    : quote.lineStart != null && quote.lineEnd != null ? ` · ${quote.lineStart}-${quote.lineEnd}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => removeQuotedSelection(quote.id)}
                  className="rounded-md p-1 text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
                  title={t('writeRemoveQuote')}
                  aria-label={t('writeRemoveQuote')}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.9} />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {viewingChildThread || home ? null : <WorkPaperSearchChip />}
        {viewingChildThread ? (
          <SubagentReturnBar
            parentTitle={t('writeAssistant')}
            onBack={closeChildThread}
          />
        ) : (
          <FloatingComposer
            variant="compact"
            predictionContext={{ threadId: predictionVisible ? activeThreadId : null, blocks }}
            agentSwitcher
            {...referenceProps}
            workspaceRootOverride={workspaceRoot}
            input={input}
            setInput={setInput}
            mode={mode}
            setMode={setMode}
            busy={busy}
            runtimeReady={runtimeConnection === 'ready'}
            hasActiveThread={Boolean(activeThreadId)}
            composerModel={composerModel}
            composerProviderId={composerProviderId}
            composerPickList={composerPickList}
            composerModelGroups={composerModelGroups}
            skillCommands={skillCommands}
            disabledSkillIds={disabledSkillIds}
            composerReasoningEffort={composerReasoningEffort}
            composerFastMode={composerFastMode}
            composerSpeedTier={composerSpeedTier}
            onComposerSpeedTierChange={setComposerSpeedTier}
            onComposerModelChange={setComposerModel}
            onComposerReasoningEffortChange={setComposerReasoningEffort}
            onComposerFastModeChange={setComposerFastMode}
            modelPickerMode="combobox"
            modelControlVariant="split"
            showProviderInModelLabel
            // The home invites like Code's; a docked draft keeps the short prompt.
            placeholderOverride={home ? t('workHomeComposerPlaceholder') : t('workComposerMentionPlaceholder')}
            executionSettings={executionSettings}
            executionSettingsApplying={executionSettingsApplying}
            onExecutionSettingsChange={onExecutionSettingsChange}
            queuedMessages={queuedMessages}
            onRemoveQueuedMessage={removeQueuedMessage}
            onGuideQueuedMessage={guideQueuedMessage}
            attachments={attachments}
            attachmentUploadEnabled={attachmentUploadEnabled}
            attachmentUploadBusy={attachmentUploadBusy}
            attachmentUploadError={attachmentUploadError}
            onPickAttachments={onPickAttachments}
            onPasteClipboardImage={onPasteClipboardImage}
            onPasteLongText={onPasteLongText}
            onRemoveAttachment={onRemoveAttachment}
            // A draft or empty home becomes a new session before the turn; the
            // open document or paper travels with it as context, never a dialog.
            onSend={() => {
              void prepareWorkSessionForSend().then((ready) => {
                if (ready && useChatStore.getState().route === 'write' && activeComposerDraft() === draft &&
                  draft.getState().text === draftInput) onSend()
              })
            }}
            onInterrupt={onInterrupt}
            onConfigureProviders={onConfigureProviders}
          />
        )}
        {home ? (
          <>
            <WorkHomeActions />
            <WorkHomeCards />
          </>
        ) : null}
      </div>
    </aside>
  )
}
