import { ProjectPreviewPane } from '../../history-reference/ProjectPreviewPane'
import { selectProjectPreview, useProjectPreview } from '../../history-reference/project-preview-state'
import { SessionWatchButton } from '../rooms/SessionWatchButton'
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  type ComponentProps,
  type PointerEventHandler,
  type ReactElement,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatBlock, RuntimeConnectionStatus } from '../../agent/types'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { FloatingComposer } from '../chat/FloatingComposer'
import { ChatFindBar } from '../chat/ChatFindBar'
import { ConversationFileDropZone } from '../chat/ConversationFileDropZone'
import { MessageEditAssistProvider } from '../chat/UserMessageEditField'
import { EMPTY_SKILL_COMMANDS } from '../chat/floating-composer-policy'
import { ThreadHydrationLoading } from '../chat/ThreadHydrationLoading'
import { DelegatedSessionHeader } from '../chat/DelegatedSessionHeader'
import { delegatedSession } from '../chat/subagent-session-progress'
import { TaskSessionBar } from '../chat/TaskSessionBar'
import { PlanBuildSessionCard, useIsPlanBuildSession } from '../plan/PlanBuildSessionCard'
import {
  GraphChildSessionBar,
  SubagentReturnBar,
  type GraphChildSessionContext
} from '../chat/message-timeline-empty'
import { WorkbenchTopActions } from '../chat/WorkbenchTopBar'
import { ActiveUiPluginStagePresentation } from '../chat/UiPluginStagePresentation'
import { AgentBrowserFloatingPreview } from '../AgentBrowserFloatingPreview'
import { SessionHeader } from '../SessionHeader'
import { CONVERSATION_MIN } from './responsive-layout'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import type { JsonValue } from '@kun/extension-api'
import type { RegisteredContribution } from '../../extensions/contribution-registry'
import { DeclarativeActionBar } from '../../extensions/ControlledContributionSurfaces'
import type { PlanBuildOrchestration } from '../../plan/plan-build'
import type { GuiPlanToolMeta } from '../../plan/plan-tool'
import { useChatStore } from '../../store/chat-store'
import { hasLivePendingUserInput } from '../../store/chat-store-runtime-helpers'
import { isActiveThreadRefreshing, shouldUseEmptyTaskLayout } from './workbench-chat-layout'
import { Loader2 } from 'lucide-react'
import { KubaiCircleHelp as CircleHelp } from '../icons/kubai-main-icons'
import type {
  GeneratedDocumentArtifact,
  GeneratedDocumentCollection
} from '../chat/generated-document-artifacts'
import { trajectoryUiState, useTrajectoryUiStore } from '../../store/trajectory-ui-store'
import { useTrajectoryData } from '../trajectory/useTrajectoryData'
import { TrajectoryView } from '../trajectory/TrajectoryView'
import { CodeHomeQuickStart } from '../chat/CodeHomeQuickStart'
import { HomeGlyphRipple } from '../chat/HomeGlyphRipple'
import { useComposerDockHandoff } from './use-composer-dock-handoff'
import { prefetchSharedDefaultModelSelection } from '../../agent/kun-runtime-shared-default'
import { useTerminalDockStore } from '../terminal/terminal-dock-store'
import { TerminalChatCollapsedStrip } from '../terminal/TerminalDrawer'
import { setComposerDraft, useComposerDraftStarted } from '../../store/composer-draft-store'
import { useWorkbenchHasLiveText } from './workbench-live-text'
import { ChatComposerSurface, ChatTimelineSurface } from './workbench-chat-live-surface'

const TerminalDrawer = lazy(() =>
  import('../terminal/TerminalDrawer').then((module) => ({ default: module.TerminalDrawer }))
)

type FloatingComposerProps = ComponentProps<typeof FloatingComposer>
type LiveComposerProps = Omit<FloatingComposerProps, 'input' | 'setInput'>

export type WorkbenchChatStageProps = {
  mainWidth?: number
  workspaceSwitch?: ReactNode
  compactToolOpen?: boolean
  stageInsetClass: string
  leftSidebarCollapsed: boolean
  busy: boolean
  blocks: ChatBlock[]
  activeThreadId: string | null
  runtimeConnection: RuntimeConnectionStatus
  runtimeError?: string | null
  planActionsBusy: boolean
  graphEnabled: boolean
  devPreviewEnabled: boolean
  devPreviewOpened: boolean
  returnParentTitle: string
  showReturnBar: boolean
  returnBarVariant?: 'explore' | 'subagent' | 'external'
  /** Agent that ran an external subagent session (variant `external`). */
  returnBarAgentName?: string
  graphChildContext?: GraphChildSessionContext
  composerProps: LiveComposerProps
  conversationDropWorkspaceRoot: string
  terminalOpen: boolean
  terminalWorkspaceRoot: string
  terminalHeight: number
  rightWorkspaceExpanded: boolean
  onToggleLeftSidebar: () => void
  onRetryConnection: () => void
  onOpenSettings: () => void
  onSelectSuggestion: (text: string) => void
  onBuildPlan: (orchestration: PlanBuildOrchestration, meta?: GuiPlanToolMeta) => void
  onOpenPlan: (meta?: GuiPlanToolMeta) => void
  onOpenChanges: () => void
  onReviewChanges: () => void
  reviewChangesDisabled: boolean
  onPreviewGeneratedDocument: (
    file: GeneratedDocumentArtifact,
    workspaceRoot: string
  ) => void
  onOpenGeneratedDocuments: (collection: GeneratedDocumentCollection) => void
  onOpenDevPreview: () => void
  onBackToParent: () => void
  onBeginTerminalResize: PointerEventHandler<HTMLDivElement>
  onToggleTerminal: () => void
  onToggleRightWorkspace: () => void
  onOpenCommandPalette?: () => void
  onOpenRequirementDraft?: () => void
  /** Code home only: opens a task like the sidebar does, for the resume card under the composer. */
  onOpenThread?: (threadId: string) => unknown
  /** Opens the tool picker when the rail is no longer docked. */
  onOpenMobileRail?: () => void
  /** Windows fused 52px topbar replaces the inner chat-topbar row. */
  windowsFusedTopBar?: boolean
  extensionTopBarActions?: readonly RegisteredContribution<'actions.topBar'>[]
  extensionComposerActions?: readonly RegisteredContribution<'actions.composer'>[]
  extensionMessageActions?: readonly RegisteredContribution<'actions.message'>[]
  extensionContextMenus?: readonly RegisteredContribution<'contextMenus'>[]
  extensionAttachmentContextMenus?: readonly RegisteredContribution<'contextMenus'>[]
  extensionCommands?: readonly RegisteredContribution<'commands'>[]
  extensionResultPreviews?: readonly RegisteredContribution<'message.resultPreviews'>[]
  messageContributionsForSurface?: (surface: 'code' | 'design') => {
    actions: readonly RegisteredContribution<'actions.message'>[]
    contextMenus: readonly RegisteredContribution<'contextMenus'>[]
    attachmentContextMenus: readonly RegisteredContribution<'contextMenus'>[]
    resultPreviews: readonly RegisteredContribution<'message.resultPreviews'>[]
  } | null
  onExtensionCommand?: (commandId: string, context: JsonValue) => void | Promise<unknown>
}

function WorkbenchPaneFallback(): ReactElement {
  return <div className="h-full min-h-0 w-full bg-white dark:bg-ds-main" aria-hidden />
}

export function WorkbenchChatStage({
  stageInsetClass,
  leftSidebarCollapsed,
  busy,
  blocks,
  activeThreadId,
  runtimeConnection,
  runtimeError,
  planActionsBusy,
  graphEnabled,
  devPreviewEnabled,
  devPreviewOpened,
  returnParentTitle,
  showReturnBar,
  returnBarVariant = 'subagent',
  returnBarAgentName,
  graphChildContext,
  composerProps,
  conversationDropWorkspaceRoot,
  terminalOpen,
  terminalWorkspaceRoot,
  terminalHeight,
  rightWorkspaceExpanded,
  onToggleLeftSidebar,
  onRetryConnection,
  onOpenSettings,
  onSelectSuggestion,
  onBuildPlan,
  onOpenPlan,
  onOpenChanges,
  onReviewChanges,
  reviewChangesDisabled,
  onPreviewGeneratedDocument,
  onOpenGeneratedDocuments,
  onOpenDevPreview,
  onBackToParent,
  onBeginTerminalResize,
  onToggleTerminal,
  onToggleRightWorkspace,
  onOpenCommandPalette,
  onOpenRequirementDraft,
  onOpenThread,
  onOpenMobileRail,
  mainWidth,
  workspaceSwitch,
  compactToolOpen,
  windowsFusedTopBar = false,
  extensionTopBarActions = [],
  extensionComposerActions = [],
  extensionMessageActions = [],
  extensionContextMenus = [],
  extensionAttachmentContextMenus = [],
  extensionCommands = [],
  extensionResultPreviews = [],
  messageContributionsForSurface,
  onExtensionCommand
}: WorkbenchChatStageProps): ReactElement {
  const { t } = useTranslation('common')
  const selection = useProjectPreview()
  const preview = runtimeConnection === 'ready' && onOpenThread ? selection : undefined
  useEffect(() => {
    if (selection && !preview) selectProjectPreview()
  }, [selection, preview])
  const terminalDockLayout = useTerminalDockStore((state) => state.layout)
  const childSession = useChatStore((state) => showReturnBar && activeThreadId
    ? delegatedSession(state.threads.find((thread) => thread.id === activeThreadId), returnBarVariant, Boolean(graphChildContext))
    : undefined)
  const threadLoadingId = useChatStore((state) => state.threadLoadingId)
  const threadRefreshingId = useChatStore((state) => state.threadRefreshingId)
  const trajectoryByThread = useTrajectoryUiStore((state) => state.byThread)
  const updateTrajectoryUi = useTrajectoryUiStore((state) => state.update)
  const trajectoryUi = trajectoryUiState(trajectoryByThread, activeThreadId)
  const trajectoryOpen = !preview && trajectoryUi.view === 'trajectory' && Boolean(activeThreadId)
  const hasLiveText = useWorkbenchHasLiveText()
  const trajectoryData = useTrajectoryData({
    threadId: activeThreadId,
    visible: trajectoryOpen,
    threadRunning: busy,
    filter: trajectoryUi.filter,
    query: trajectoryUi.query
  })
  const mainStackRef = useRef<HTMLDivElement>(null)
  const composerDockRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const stack = mainStackRef.current
    if (!stack || !trajectoryOpen) return
    // DSH keeps the Composer state resident while its Trajectory view owns the
    // interaction surface. Remove the hidden seat from hit-testing and from
    // the ledger's bottom clearance without unmounting the draft/model state.
    stack.style.setProperty('--trajectory-composer-height', '0px')
    return () => {
      stack.style.removeProperty('--trajectory-composer-height')
    }
  }, [trajectoryOpen])
  const effectiveConversationDropWorkspaceRoot = normalizeWorkspaceRoot(conversationDropWorkspaceRoot)
  const canComposeForConversationDrop =
    composerProps.fileReferenceEnabled === true &&
    composerProps.runtimeReady &&
    (composerProps.hasActiveThread || Boolean(effectiveConversationDropWorkspaceRoot))
  // A handed-off plan build shows its build card, never the new-task page.
  const planBuildSession = useIsPlanBuildSession()
  const hasConversationContent = Boolean(blocks.length || hasLiveText || planBuildSession)
  const emptyTaskLayout = shouldUseEmptyTaskLayout({
    activeThreadId,
    threadLoadingId,
    hasConversationContent,
    runtimeReady: runtimeConnection === 'ready',
    hasWorkspace: Boolean(effectiveConversationDropWorkspaceRoot)
  })
  const centerNewTask = emptyTaskLayout && !compactToolOpen && (mainWidth === undefined || mainWidth >= 560)
  useComposerDockHandoff(composerDockRef, centerNewTask)
  // Warm the new-thread model defaults while a first message is being typed,
  // so Enter does not wait on that runtime read before creating the task.
  const draftStarted = useComposerDraftStarted()
  const homeDraftStarted = emptyTaskLayout && !activeThreadId && draftStarted
  useEffect(() => {
    if (homeDraftStarted && runtimeConnection === 'ready') prefetchSharedDefaultModelSelection()
  }, [homeDraftStarted, runtimeConnection])
  const conversationFileDropOptions = {
    canPickAttachment:
      canComposeForConversationDrop &&
      composerProps.attachmentUploadEnabled === true &&
      composerProps.attachmentUploadBusy !== true,
    canPickLocalFileReference:
      canComposeForConversationDrop &&
      Boolean(composerProps.onPickFileReferences),
    canAddFileReference:
      canComposeForConversationDrop &&
      Boolean(effectiveConversationDropWorkspaceRoot) &&
      Boolean(composerProps.onAddFileReference),
    workspaceRoot: effectiveConversationDropWorkspaceRoot,
    onPickAttachments: composerProps.onPickAttachments,
    onAddFileReference: composerProps.onAddFileReference,
    getPathForFile: (file: File) => window.kunGui.getPathForFile(file)
  }

  const terminalBeside = terminalOpen && terminalDockLayout.position === 'right' &&
    (mainWidth === undefined || mainWidth >= terminalDockLayout.rightWidth + CONVERSATION_MIN + 6)
  const terminalMaximized = !preview && terminalOpen && !terminalBeside && terminalDockLayout.maximized
  const terminalDrawer = terminalOpen ? (
    <Suspense fallback={null}>
      <TerminalDrawer
        workspaceRoot={terminalWorkspaceRoot}
        height={terminalHeight}
        onBeginResize={onBeginTerminalResize}
        onCollapse={onToggleTerminal}
        placement={terminalBeside ? 'right' : 'bottom'}
      />
    </Suspense>
  ) : null

  return (
    <section
      className="ds-chat-stage relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
      data-terminal-open={terminalOpen ? 'true' : 'false'}
      data-empty-task-layout={emptyTaskLayout ? 'true' : 'false'}
    >
      <ActiveUiPluginStagePresentation />
      <div
        className={`${stageInsetClass} ds-ui-plugin-stage-content relative z-[3] flex min-h-0 min-w-0 flex-1 flex-col`}
      >
        {workspaceSwitch}
        {!preview && graphChildContext ? (
          <GraphChildSessionBar context={graphChildContext} onBack={onBackToParent} />
        ) : null}
        {!preview && <TaskSessionBar />}
        {!preview && <PlanBuildSessionCard />}
        {terminalMaximized ? <TerminalChatCollapsedStrip busy={busy} /> : null}
        {/* Keep the same mounted drawer and xterm host when changing dock position. */}
        <div className={`flex min-h-0 min-w-0 flex-1 ${terminalBeside ? 'flex-row' : 'flex-col'}`}>
        {preview && onOpenThread ? <ProjectPreviewPane onOpenThread={onOpenThread} /> : null}
        <div
          ref={mainStackRef}
          inert={Boolean(preview)}
          aria-hidden={preview ? true : undefined}
          className={`ds-chat-main-stack relative ${terminalMaximized || preview ? 'hidden' : 'flex'} min-h-0 min-w-0 flex-1 flex-col ${
            centerNewTask
              ? 'justify-center overflow-y-auto pb-[clamp(4rem,12vh,8rem)]'
              : ''
          }`}
        >
          {onOpenThread ? (
            <HomeGlyphRipple
              hostRef={mainStackRef}
              active={emptyTaskLayout && !trajectoryOpen && !preview}
            />
          ) : null}
          {childSession && !trajectoryOpen && (
            <DelegatedSessionHeader
              thread={childSession}
              parentTitle={returnParentTitle}
              onBack={onBackToParent}
              blocks={blocks}
              busy={busy}
            />
          )}
          <ChatFindBar activeThreadId={activeThreadId} blocks={blocks} />
          <ConversationFileDropZone
            className={`${trajectoryOpen ? 'hidden' : 'flex'} relative min-h-0 min-w-0 flex-col ${centerNewTask ? 'flex-none' : 'flex-1'}`}
            options={conversationFileDropOptions}
          >
            <MessageEditAssistProvider
              skillCommands={composerProps.skillCommands ?? EMPTY_SKILL_COMMANDS}
              disabledSkillIds={composerProps.disabledSkillIds}
            >
              <ChatTimelineSurface
                fallback={activeThreadId ? <ThreadHydrationLoading /> : <WorkbenchPaneFallback />}
                blocks={blocks}
                devPreviewEnabled={devPreviewEnabled}
                devPreviewOpened={devPreviewOpened}
                onOpenDevPreview={onOpenDevPreview}
                activeThreadId={activeThreadId}
                runtimeConnection={runtimeConnection}
                runtimeError={runtimeError}
                onRetryConnection={onRetryConnection}
                onOpenSettings={onOpenSettings}
                onSelectSuggestion={onSelectSuggestion}
                messageSelectionToolbar
                planActionsBusy={planActionsBusy}
                graphEnabled={graphEnabled}
                onBuildPlan={onBuildPlan}
                onOpenPlan={onOpenPlan}
                onOpenChanges={onOpenChanges}
                onReviewChanges={onReviewChanges}
                reviewChangesDisabled={reviewChangesDisabled}
                onPreviewGeneratedDocument={onPreviewGeneratedDocument}
                onOpenGeneratedDocuments={onOpenGeneratedDocuments}
                onComponentPrototypePrompt={setComposerDraft}
                extensionMessageActions={extensionMessageActions}
                extensionContextMenus={extensionContextMenus}
                extensionAttachmentContextMenus={extensionAttachmentContextMenus}
                extensionCommands={extensionCommands}
                extensionResultPreviews={extensionResultPreviews}
                messageContributionsForSurface={messageContributionsForSurface}
                onExtensionCommand={onExtensionCommand}
              />
            </MessageEditAssistProvider>
            <AgentBrowserFloatingPreview activeThreadId={trajectoryOpen || terminalMaximized || preview ? null : activeThreadId} onOpenInPanel={onOpenDevPreview} />
          </ConversationFileDropZone>
          {trajectoryOpen && activeThreadId ? (
            <TrajectoryView threadId={activeThreadId} data={trajectoryData} />
          ) : null}
          <div
            ref={composerDockRef}
            className={`ds-composer-dock ds-no-drag flex justify-center px-2 pt-0 sm:px-4 md:px-6 lg:px-8 ${trajectoryOpen ? 'pointer-events-none invisible absolute inset-x-0 bottom-0 z-20' : 'relative shrink-0'} ${
              emptyTaskLayout ? 'pb-0' : 'pb-3'
            }`}
            aria-hidden={trajectoryOpen || undefined}
            inert={trajectoryOpen || undefined}
            data-trajectory-composer-hidden={trajectoryOpen || undefined}
            data-primary-floating-composer
            data-usage-history-boundary
          >
            {childSession ? null : showReturnBar ? (
              <SubagentReturnBar
                parentTitle={returnParentTitle}
                onBack={onBackToParent}
                variant={returnBarVariant}
                agentName={returnBarAgentName}
              />
            ) : (
              <div className="flex w-full min-w-0 flex-col items-center gap-1">
                {extensionComposerActions.length && onExtensionCommand ? (
                  <DeclarativeActionBar
                    contributions={extensionComposerActions}
                    context={{ surface: 'composer', threadId: activeThreadId }}
                    onCommand={onExtensionCommand}
                  />
                ) : null}
                <ChatComposerSurface
                  composerProps={{ ...composerProps, predictionContext: {
                    threadId: trajectoryOpen || terminalMaximized || preview ? null : activeThreadId, blocks
                  } }}
                  emptyTaskLayout={emptyTaskLayout}
                />
                {emptyTaskLayout && onOpenThread ? (
                  <CodeHomeQuickStart disabled={runtimeConnection !== 'ready'} onOpenThread={onOpenThread} />
                ) : null}
              </div>
            )}
          </div>
        </div>
        {terminalDrawer}
        </div>
        {/* Render after the scrollable timeline (visually pinned first via -order-1)
            so unclipped scrolled-out no-drag regions cannot override the header drag
            bar in Electron 44/45 (electron/electron#55476). */}
        {!windowsFusedTopBar ? (
        <header className="chat-topbar ds-topbar-surface -order-1 relative z-10 flex w-full shrink-0 items-stretch overflow-visible">
          <div className="chat-topbar-grid grid w-full min-w-0 items-center gap-2.5 px-3 py-2 sm:px-4 md:pl-5 md:pr-2">
            <div
              className={`chat-topbar-session flex min-w-0 items-center gap-2.5 ${
                leftSidebarCollapsed ? 'ds-window-controls-collapsed-titlebar-inset' : ''
              }`}
            >
              <SidebarTitlebarToggleButton
                onClick={onToggleLeftSidebar}
                title={leftSidebarCollapsed ? t('sidebarExpand') : t('sidebarCollapse')}
                ariaLabel={leftSidebarCollapsed ? t('sidebarExpand') : t('sidebarCollapse')}
              />
              {preview ? <span className="min-w-0 flex-1 truncate text-sm font-medium text-ds-ink" title={preview.row.session.title}>
                {preview.row.session.title || preview.row.session.sessionId}
              </span> : <SessionHeader
                compact
                className="min-w-0 flex-1"
                onOpenRequirementDraft={onOpenRequirementDraft}
                trajectoryEnabled={Boolean(activeThreadId)}
                trajectoryOpen={trajectoryOpen}
                trajectoryRunning={busy || trajectoryData.summary.runningCount > 0}
                trajectoryFailed={trajectoryData.summary.lastStatus === 'failed'}
                onToggleTrajectory={() => {
                  if (!activeThreadId) return
                  updateTrajectoryUi(activeThreadId, trajectoryOpen
                    ? { view: 'chat' }
                    : {
                        view: 'trajectory',
                        selectedRecordId: null,
                        selectedRequestId: null,
                        timelineRange: null
                      })
                }}
              />}
            </div>
            <div className="chat-topbar-actions flex min-w-0 flex-wrap items-center justify-end gap-2 self-center">
              {!preview && extensionTopBarActions.length && onExtensionCommand ? (
                <DeclarativeActionBar
                  contributions={extensionTopBarActions}
                  context={{ surface: 'topBar', threadId: activeThreadId }}
                  onCommand={onExtensionCommand}
                  compact
                />
              ) : null}
              {!preview && isActiveThreadRefreshing(threadRefreshingId, activeThreadId) ? (
                <span
                  className="ds-refresh-status inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground"
                  role="status"
                  aria-label={t('threadRefreshing')}
                >
                  <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
                  <span>{t('threadRefreshing')}</span>
                </span>
              ) : null}
              {/* A plain running turn is already shown by its own status row and the stop button. */}
              {!preview && busy && hasLivePendingUserInput(blocks) ? (
                <span role="status" aria-label={t('awaitingYourInput')} data-tooltip={t('awaitingYourInput')} className="ds-pending-input inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-500/25 px-2.5 py-1 text-[11.5px] font-semibold text-amber-950 motion-safe:animate-pulse dark:text-amber-100">
                  <CircleHelp className="h-3 w-3" strokeWidth={2.2} aria-hidden="true" />
                  <span>{t('awaitingYourInput')}</span>
                </span>
              ) : null}
              {!preview && activeThreadId && (
                <SessionWatchButton key={activeThreadId} threadId={activeThreadId} compact={mainWidth !== undefined && mainWidth < 760} />
              )}
              <WorkbenchTopActions
                availableWidth={mainWidth}
                terminalOpen={terminalOpen}
                onToggleTerminal={onToggleTerminal}
                rightWorkspaceExpanded={rightWorkspaceExpanded}
                onToggleRightWorkspace={onToggleRightWorkspace}
                onOpenCommandPalette={onOpenCommandPalette}
                onOpenMobileRail={onOpenMobileRail}
              />
            </div>
          </div>
        </header>
        ) : null}
      </div>
    </section>
  )
}
