import { Suspense, useEffect, useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { OrcaWorkbench } from '../../extensions/OrcaWorkbench'
import { resolveDesktopTitleBarMode, usesWindowsFusedTitleBar } from '@shared/desktop-title-bar'
import { PhoneImContext } from '../chat/PhoneImContext'
import { WorkbenchLeftSidebar } from './WorkbenchLeftSidebar'
import { WorkbenchNavigationRail } from './WorkbenchNavigationRail'
import './responsive-layout.css'
import { InfiniteCanvas } from './workbench-mode-stages'
import { WorkbenchSurfaceErrorBoundary } from '../WorkbenchSurfaceErrorBoundary'
import { KunLoader } from '../KunLoader'
import { useWorkbenchTurnActions } from './useWorkbenchTurnActions'
import { CodeWorkspaceProjectDialog } from '../chat/CodeWorkspaceProjectDialog'
import { DailyNotesDockedColumn } from '../../daily-notes/docked-column'
import { WorkbenchStageRouter } from './WorkbenchStageRouter'
import { RailSlot } from './rail-slot'
import { WriteAssistantStageContext } from '../write/WriteAssistantStageContext'
import { EXTERNAL_SUBAGENT_SOURCE_LABELS, externalSubagentSourceForThread } from '../../agent/external-subagent'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import {
  canOpenHostContextMenuForTarget,
  DeclarativeContextMenuOverlay,
  ExtensionViewOutlet
} from '../../extensions/ControlledContributionSurfaces'
import { extensionWorkbenchClient } from '../../extensions/extension-workbench-client'
import { resolveCommandOpenView } from '../../extensions/ExtensionWorkbenchSurfaces'
import { normalizeWorkbenchRoute } from './workbench-route'
import { shouldShowSideSessionReturnBar } from './workbench-side-session-mode'
import { ensureThreadBinding, useReviewStore } from '../../store/review-store'
import { useActivityStore } from '../../store/activity-store'
import { selectWorkerRowsForParent } from '../../store/activity-selectors'
import { selectSessionExecutionSummary } from '../../store/session-execution-summary'
import { useRemoteMobileLayout } from '../../lib/remote-mobile'
import { useWindowMiniMode } from '../../lib/use-window-mini-mode'
import { WindowsFusedTopBar } from '../windows-titlebar/WindowsFusedTopBar'

const NON_CONVERSATION_ROUTES = new Set([
  'canvas', 'agent-chat', 'extensions', 'plugins', 'schedule', 'board', 'workflow',
  'wardrobe', 'write', 'papers', 'artifacts', 'colab'
])

type Context = Record<string, any>

export function WorkbenchContent({ context }: { context: Context }): ReactElement {
  const {
    shellRef, responsiveLayout, extensionHostContextMenus, activeExtensionCenterView, route, setWorkspaceContextMenu,
    leftSidebarCollapsed, leftSidebarWidth, codeThreads, adeThreads, activeThreadId, adeDraftOpen, sidebarView,
    connectPhoneSidebarOpen, connectPhoneInitialTarget, activeExtensionLeftSidebar, extensionWorkspaceRoot,
    selectExtensionSurface, runtimeConnection, threadSearch, showArchivedThreads,
    setThreadSearch, openThread, renameThread, pinThread, archiveThread,
    deleteThread, startNewChat, startNewAdeChat, startNewAdeOneOnOne, startNewChatInWorkspace,
    openSettings, openPluginsView, openExtensionsView, toggleTheme, toggleConnectPhone, openConnectWeixin,
    openCodeMode, openAdeMode, openWriteMode, openBoardView, openScheduleView, openWorkflowView,
    startNewConversation, beginLeftResize, toggleLeftSidebar, busy,
    rightPanel, writeRuntimeBanner, setInput, sendWritePrompt, attachPaperComposerImage,
    conversationRuntimeBanner, activeSddDraft, rightPanelMode, toggleSddAssistantPanel,
    quoteToSddAssistant, sendSddPrototypeTurn, exploreSddRequirementInDesign, handleSddNextStep,
    dismissActiveSddDraft, sddDraftOperationStatus, stageInsetClass,
    timelineBlocks,
    error, guiPlanSaveStatus, graphEnabled, threads,
    activeThreadParentId, activeThreadRelation, graphChildContext, chatComposerProps,
    activeSkillWorkspace, terminalOpen, fileTreeWorkspaceRoot, terminalHeight, codeRightTabs,
    probeRuntime, buildGuiPlan, openGuiPlanPanel, setRightPanelMode,
    reviewActiveThread, openDevPreview, returnFromSubagent, beginTerminalResize, toggleTerminal,
    toggleCodeRightWorkspace, linkedSddDraft, openLinkedSddDraft, extensionTopBarActions,
    extensionComposerActions, extensionMessageActions, extensionMessageContextMenus,
    extensionAttachmentContextMenus, extensionCommands, extensionResultPreviews,
    messageContributionsForSurface,
    extensionSurfaceItems, openExtensionSurface, openCodeRightTool, currentSideRunningCount,
    extensionRightRailItems, selectRightRailExtension, imageAnnotationHost, planOverlay,
    openManagedExtensionView, activeExtensionAuxiliaryPanel, workspaceContextMenu, activeGuiPlan,
    focusedCanvasWorkspace, openGeneratedDocuments, openGeneratedDocumentPreview,
    writeAssistantStageProps, onOpenCommandPalette
  } = context
  const { t } = useTranslation('common')
  const remoteMobile = useRemoteMobileLayout()
  const miniWindowMode = useWindowMiniMode()
  const platform = typeof window !== 'undefined' ? window.kunGui?.platform ?? 'unknown' : 'unknown'
  const desktopTitleBarMode = typeof window !== 'undefined'
    ? window.kunGui?.desktopTitleBarMode ?? resolveDesktopTitleBarMode(platform, false)
    : resolveDesktopTitleBarMode(platform, false)
  const isRemoteWeb = typeof window !== 'undefined' && window.kunGui?.isRemoteWeb === true
  const windowsFusedTopBar =
    !isRemoteWeb &&
    !remoteMobile &&
    !miniWindowMode &&
    usesWindowsFusedTitleBar(platform, desktopTitleBarMode)
  const normalizedRoute = normalizeWorkbenchRoute(route)
  const canvasActive = normalizedRoute === 'canvas'
  // Load on first entry only. Hiding, rather than unmounting, preserves live PTYs,
  // embedded browsers and the view in each directory across workspace switches.
  const [canvasVisited, setCanvasVisited] = useState(canvasActive)
  useEffect(() => { if (canvasActive) setCanvasVisited(true) }, [canvasActive])
  const effectiveLeftSidebarCollapsed =
    leftSidebarCollapsed || (!canvasActive && activeExtensionCenterView?.point === 'views.fullPage')
  const drawer = remoteMobile || (responsiveLayout && responsiveLayout.navigation !== 'sidebar')
  const showNavigationRail = responsiveLayout?.showRail && !miniWindowMode && !activeExtensionCenterView
  const compactWindowsBar = windowsFusedTopBar && responsiveLayout && responsiveLayout.tool !== 'side'
  const isChatSurface =
    !activeExtensionCenterView &&
    !activeSddDraft &&
    !NON_CONVERSATION_ROUTES.has(normalizedRoute)
  const handleExtensionCommand = async (commandId: string, commandContext: any) => {
    const result = await extensionWorkbenchClient.invokeCommand(
      commandId,
      commandContext,
      extensionWorkspaceRoot || undefined
    )
    const view = resolveCommandOpenView(
      commandId,
      result,
      extensionCommands,
      extensionSurfaceItems
    )
    if (view) openExtensionSurface(view)
    return result
  }
  const activeConversationThread = threads.find((thread: any) => thread.id === activeThreadId)
  const externalSource = activeThreadRelation === 'side' ? externalSubagentSourceForThread(activeThreadId) : undefined
  const reviewEnabled = useReviewStore((s) =>
    activeThreadId ? Boolean(s.bindings[activeThreadId]) : false)
  // Live activity supplies badges, not the availability of historical collaboration.
  const activityRows = useActivityStore((s) => s.rows)
  const activityFeedError = useActivityStore((s) => s.status === 'error')
  // The plan controller rebuilds `buildGuiPlan` every render and the timeline
  // memoises turns on these identities, so the shell keeps them stable.
  const { onBuildPlan, onOpenPlan, onOpenChanges, onReviewChanges } = useWorkbenchTurnActions({
    onBuildPlan: (orchestration, meta) => void buildGuiPlan(orchestration, meta),
    onOpenPlan: (meta) => openGuiPlanPanel(meta),
    onOpenChanges: () => setRightPanelMode(BUILTIN_RIGHT_PANEL_IDS.changes),
    onReviewChanges: () => void reviewActiveThread({ kind: 'uncommittedChanges' })
  })
  const workerSummary = useMemo(() => {
    if (!activeThreadId) return null
    const rows = selectWorkerRowsForParent(activityRows, activeThreadId)
    if (rows.length === 0) return null
    return selectSessionExecutionSummary(rows, { feedError: activityFeedError })
  }, [activityRows, activeThreadId, activityFeedError])
  useEffect(() => {
    if (activeThreadId) void ensureThreadBinding(activeThreadId)
  }, [activeThreadId])
  const workbenchBody = (
    <>
      {canvasActive || canvasVisited ? (
        <div data-workbench-mode-host style={{ display: canvasActive ? 'contents' : 'none' }} aria-hidden={!canvasActive}>
          <WorkbenchSurfaceErrorBoundary resetKey="infinite-canvas" surface="infinite-canvas" onClose={openCodeMode}>
            <Suspense fallback={<KunLoader fill label={t('workspaceModeCanvasLabel')} />}>
              <InfiniteCanvas
                active={canvasActive}
                collapsed={leftSidebarCollapsed}
                width={leftSidebarWidth}
                fused={windowsFusedTopBar}
                toggleSidebar={toggleLeftSidebar}
                beginResize={beginLeftResize}
                onCodeOpen={openCodeMode}
                onWriteOpen={openWriteMode}
                onOpenThread={openThread}
              />
            </Suspense>
          </WorkbenchSurfaceErrorBoundary>
        </div>
      ) : null}
      {!canvasActive && <>
      {showNavigationRail && (
        <WorkbenchNavigationRail
          onShowThreads={toggleLeftSidebar}
          onNewChat={sidebarView === 'ade' ? startNewAdeChat : startNewChat}
          onSearch={onOpenCommandPalette}
          onSettings={() => openSettings()}
        />
      )}
      <WorkbenchLeftSidebar
        drawer={drawer}
        remoteMobile={remoteMobile}
        collapsed={effectiveLeftSidebarCollapsed}
        width={leftSidebarWidth}
        route={normalizedRoute}
        codeThreads={codeThreads}
        adeThreads={adeThreads}
        activeThreadId={activeThreadId}
        sidebarView={sidebarView}
        connectPhoneSidebarOpen={connectPhoneSidebarOpen}
        connectPhoneInitialTarget={connectPhoneInitialTarget}
        extensionsActive={normalizedRoute === 'extensions'}
        extensionView={activeExtensionLeftSidebar}
        workspaceRoot={extensionWorkspaceRoot}
        onCloseExtensionView={() => selectExtensionSurface(null)}
        runtimeReady={runtimeConnection === 'ready'}
        threadSearch={threadSearch}
        showArchivedThreads={showArchivedThreads}
        onThreadSearchChange={setThreadSearch}
        onSelectThread={openThread}
        onRenameThread={renameThread}
        onPinThread={pinThread}
        onArchiveThread={(id) => archiveThread(id, true)}
        onDeleteThread={deleteThread}
        onRestoreThread={(id) => archiveThread(id, false)}
        onNewChat={startNewChat}
        onNewChatInWorkspace={startNewChatInWorkspace}
        onOpenSettings={(section) => openSettings(section)}
        onOpenPlugins={openPluginsView}
        onOpenExtensions={openExtensionsView}
        onToggleTheme={toggleTheme}
        onToggleConnectPhone={toggleConnectPhone}
        onCodeOpen={openCodeMode}
        onAdeOpen={openAdeMode}
        onNewAdeChat={startNewAdeChat}
        onNewAdeOneOnOne={startNewAdeOneOnOne}
        onWriteOpen={openWriteMode}
        onScheduleOpen={openScheduleView}
        onBoardOpen={openBoardView}
        onWorkflowOpen={openWorkflowView}
        onNewConversation={startNewConversation}
        onBeginResize={beginLeftResize}
        onBackdropClose={toggleLeftSidebar}
        windowsFusedTopBar={windowsFusedTopBar}
      />
      <CodeWorkspaceProjectDialog />
      <DailyNotesDockedColumn />

      <div className="ds-workbench-card relative flex min-h-0 min-w-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {activeExtensionCenterView ? (
        <main className="ds-stage-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="ds-stage-route-host relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <ExtensionViewOutlet
              contribution={activeExtensionCenterView}
              workspaceRoot={extensionWorkspaceRoot}
              onClose={() => selectExtensionSurface(null)}
            />
          </div>
        </main>
      ) : (
      <WriteAssistantStageContext.Provider value={writeAssistantStageProps ?? null}>
      <PhoneImContext.Provider value={toggleConnectPhone}>
      <WorkbenchStageRouter
        route={normalizedRoute}
        adeDraftOpen={adeDraftOpen === true}
        leftSidebarCollapsed={leftSidebarCollapsed}
        onToggleLeftSidebar={toggleLeftSidebar}
        onOpenThread={openThread}
        onOpenPlugins={openPluginsView}
        onConnectWeixin={openConnectWeixin}
        write={{
          runtimeBanner: writeRuntimeBanner,
          leftSidebarCollapsed,
          onToggleLeftSidebar: toggleLeftSidebar,
          setInput,
          onSubmitPrompt: sendWritePrompt,
          onAttachImage: attachPaperComposerImage,
          onOpenAgentSettings: () => openSettings('write'),
          rightPanel
        }}
        conversation={{
          route: normalizedRoute,
          presentation: miniWindowMode ? 'side' : responsiveLayout?.tool,
          sheetRail: !miniWindowMode && responsiveLayout?.sheetRail,
          mainWidth: responsiveLayout?.mainWidth,
          runtimeBanner: conversationRuntimeBanner,
          activeSddDraft: Boolean(activeSddDraft),
          sdd: {
            leftSidebarCollapsed,
            assistantOpen: rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.sddAi,
            onToggleLeftSidebar: toggleLeftSidebar,
            onToggleAssistant: () => void toggleSddAssistantPanel(),
            onAssistantQuote: quoteToSddAssistant,
            onPrototypeTurn: sendSddPrototypeTurn,
            onExploreInDesign: exploreSddRequirementInDesign,
            onNext: () => void handleSddNextStep(),
            onClose: () => dismissActiveSddDraft({ closeAssistant: true }),
            nextDisabled: busy || runtimeConnection !== 'ready' || sddDraftOperationStatus === 'upgrading'
          },
          chat: {
            // Resume card on the Code home; ADE drafts keep their own empty state.
            onOpenThread: route === 'chat' && !adeDraftOpen ? openThread : undefined,
            stageInsetClass,
            leftSidebarCollapsed,
            busy,
            blocks: timelineBlocks,
            activeThreadId,
            runtimeConnection,
            runtimeError: error,
            planActionsBusy:
              busy ||
              runtimeConnection !== 'ready' ||
              guiPlanSaveStatus === 'saving',
            graphEnabled,
            devPreviewEnabled: normalizedRoute === 'chat',
            devPreviewOpened: rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.browser,
            returnParentTitle: threads.find((thread: any) => thread.id === activeThreadParentId)?.title?.trim() ?? '',
            showReturnBar: shouldShowSideSessionReturnBar({
              thread: activeConversationThread,
              relation: activeThreadRelation,
              parentThreadId: activeThreadParentId
            }),
            returnBarVariant: (
              externalSource ? 'external'
                : activeConversationThread?.agentId === 'explore'
                ? 'explore'
                : 'subagent'
            ) as 'explore' | 'subagent' | 'external',
            ...(externalSource ? { returnBarAgentName: EXTERNAL_SUBAGENT_SOURCE_LABELS[externalSource] } : {}),
            graphChildContext,
            composerProps: chatComposerProps,
            conversationDropWorkspaceRoot: activeSkillWorkspace,
            terminalOpen,
            terminalWorkspaceRoot: fileTreeWorkspaceRoot,
            terminalHeight,
            rightWorkspaceExpanded: codeRightTabs.expanded,
            onToggleLeftSidebar: toggleLeftSidebar,
            onRetryConnection: () => void probeRuntime('user', { restart: true }),
            onOpenSettings: () => openSettings('agents'),
            onSelectSuggestion: (text) => setInput(text),
            onBuildPlan,
            onOpenPlan,
            onOpenChanges,
            onReviewChanges,
            reviewChangesDisabled: busy || runtimeConnection !== 'ready',
            onPreviewGeneratedDocument: openGeneratedDocumentPreview,
            onOpenGeneratedDocuments: openGeneratedDocuments,
            onOpenDevPreview: openDevPreview,
            onBackToParent: returnFromSubagent,
            onBeginTerminalResize: beginTerminalResize,
            onToggleTerminal: toggleTerminal,
            onToggleRightWorkspace: toggleCodeRightWorkspace,
            onOpenCommandPalette,
            onOpenRequirementDraft: linkedSddDraft ? openLinkedSddDraft : undefined,
            windowsFusedTopBar: windowsFusedTopBar && !compactWindowsBar,
            extensionTopBarActions,
            extensionComposerActions,
            extensionMessageActions,
            extensionContextMenus: extensionMessageContextMenus,
            extensionAttachmentContextMenus,
            extensionCommands,
            extensionResultPreviews,
            messageContributionsForSurface,
            onExtensionCommand: handleExtensionCommand
          },
          rightPanel,
          sideRail: {
            rightPanelMode,
            onToggleRightPanelMode: openCodeRightTool,
            planPanelEnabled: Boolean(activeGuiPlan),
            canvasEnabled: true,
            graphEnabled,
            reviewEnabled,
            workersEnabled: true,
            workersRunning:
              (workerSummary?.counts.running ?? 0) > 0 ||
              (workerSummary?.counts.starting ?? 0) > 0 ||
              workerSummary?.kind === 'running' ||
              workerSummary?.kind === 'starting' ||
              workerSummary?.kind === 'continuing',
            workersUnfinished: workerSummary?.unfinished ?? 0,
            sideChatRunningCount: currentSideRunningCount,
            sideChatOpen: rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.sideConversations,
            sideChatEnabled: runtimeConnection === 'ready' && Boolean(activeThreadId),
            fileTreeOpen: rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.files,
            fileTreeEnabled: Boolean(fileTreeWorkspaceRoot),
            onToggleFileTree: () => openCodeRightTool(BUILTIN_RIGHT_PANEL_IDS.files),
            onOpenSideChat: () => openCodeRightTool(BUILTIN_RIGHT_PANEL_IDS.sideConversations),
            extensionItems: extensionRightRailItems,
            onSelectExtension: selectRightRailExtension
          }
        }}
        imageAnnotationHost={imageAnnotationHost}
        planOverlay={planOverlay}
        extensions={{
          workspaceRoot: extensionWorkspaceRoot,
          onOpenIntegrations: openPluginsView,
          onOpenView: openManagedExtensionView
        }}
      />
      </PhoneImContext.Provider>
      </WriteAssistantStageContext.Provider>
      )}
      {focusedCanvasWorkspace}
      {activeExtensionAuxiliaryPanel ? (
        <div className="ds-no-drag h-[min(38vh,360px)] min-h-48 shrink-0 border-t border-ds-border-muted">
          <ExtensionViewOutlet
            contribution={activeExtensionAuxiliaryPanel}
            workspaceRoot={extensionWorkspaceRoot}
            onClose={() => selectExtensionSurface(null)}
          />
        </div>
      ) : null}
      </div>
      <RailSlot />
      </div>
      </>}
    </>
  )
  return (
    <div
      ref={shellRef}
      data-windows-fused={windowsFusedTopBar ? 'true' : undefined}
      data-nav-rail={showNavigationRail || undefined}
      data-canvas-drawer={(canvasActive && drawer) || undefined}
      data-notes-overlay={responsiveLayout?.notesOverlay || undefined}
      className="ds-workbench-shell relative flex h-full min-h-0 w-full min-w-0 bg-ds-main"
      onContextMenu={(event) => {
        if (
          event.defaultPrevented ||
          extensionHostContextMenus.length === 0 ||
          !canOpenHostContextMenuForTarget(event.target)
        ) return
        const target = event.target instanceof Element ? event.target : null
        if (target?.closest('[data-extension-message-context]')) return
        const viewRoot = target?.closest<HTMLElement>('.ds-extension-view')
        const location = viewRoot
          ? 'view'
          : activeExtensionCenterView || route === 'design' || route === 'write'
            ? 'editor'
            : 'workspace'
        if (!extensionHostContextMenus.some((item: any) => item.payload.location === location)) return
        event.preventDefault()
        setWorkspaceContextMenu({
          position: { x: event.clientX, y: event.clientY },
          location,
          ...(viewRoot?.dataset.contributionId
            ? { contributionId: viewRoot.dataset.contributionId }
            : {})
        })
      }}
    >
      {!isRemoteWeb && !miniWindowMode && runtimeConnection === 'ready' && (
        <OrcaWorkbench
          root={extensionWorkspaceRoot || ''}
          agent={activeThreadId || ''}
          running={Boolean(busy)}
          left={toggleLeftSidebar}
          right={toggleCodeRightWorkspace}
          board={openBoardView}
        />
      )}
      {windowsFusedTopBar ? (
        <>
          <div className="ds-workbench-fused-body relative flex min-h-0 min-w-0 flex-1">
            {workbenchBody}
          </div>
          <WindowsFusedTopBar
            leftSidebarCollapsed={drawer || effectiveLeftSidebarCollapsed}
            leftSidebarWidth={leftSidebarWidth}
            onToggleLeftSidebar={toggleLeftSidebar}
            activeView={sidebarView}
            onCodeOpen={openCodeMode}
            onWriteOpen={openWriteMode}
            isChatSurface={isChatSurface && !compactWindowsBar}
            busy={busy}
            terminalOpen={terminalOpen}
            onToggleTerminal={toggleTerminal}
            rightWorkspaceExpanded={codeRightTabs.expanded}
            onToggleRightWorkspace={toggleCodeRightWorkspace}
            onOpenCommandPalette={onOpenCommandPalette}
            onOpenRequirementDraft={linkedSddDraft ? openLinkedSddDraft : undefined}
            extensionTopBarActions={extensionTopBarActions}
            onExtensionCommand={handleExtensionCommand}
          />
        </>
      ) : (
        workbenchBody
      )}
      <div aria-hidden="true" className="ds-workbench-top-drag-gutter" />
      <DeclarativeContextMenuOverlay
        contributions={extensionHostContextMenus.filter(
          (contribution: any) => contribution.payload.location === workspaceContextMenu?.location)}
        commands={extensionCommands}
        context={{
          surface: workspaceContextMenu?.location ?? 'workspace',
          workspaceRoot: extensionWorkspaceRoot || null,
          contributionId: workspaceContextMenu?.contributionId ?? null
        }}
        position={workspaceContextMenu?.position ?? null}
        onCommand={(commandId, commandContext) =>
          extensionWorkbenchClient.invokeCommand(
            commandId,
            commandContext,
            extensionWorkspaceRoot || undefined
          )}
        onClose={() => setWorkspaceContextMenu(null)}
      />
    </div>
  )
}
