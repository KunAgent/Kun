import { lazy, Suspense, useMemo, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { KunLoader } from '../KunLoader'
import { ConversationLoading } from '../chat/ConversationLoading'
import { WorkbenchConversationStage, type WorkbenchConversationStageProps } from './WorkbenchConversationStage'
import { normalizeWorkbenchRoute } from './workbench-route'
import { PaperNoticeToast } from '../paper/PaperNoticeToast'
import { WriteSideRail } from '../write/WriteSideRail'
import { useRemoteMobileLayout } from '../../lib/remote-mobile'
import { useWorkAssistantSwapped, useWorkConversationStage, WorkStageChromeContext } from '../../write/work-conversation-stage'
import { useAgentChatPicker } from '../rooms/agent-chat-picker'
import { closeAddAssistantDialog, openAssistantConversation, useAssistantNavigationStore } from '../assistants/assistant-navigation'
import { closeWardrobePage } from '../wardrobe/wardrobe-route'
import { useArtifactLibraryStore } from '../../artifacts/artifact-library-store'
import { WorkTabStrip } from '../write/WorkTabStrip'
import type { WorkPromptSubmit } from '../../write/work-session-actions'
import { WorkProjectHost } from '../write/project/WorkProjectHost'
import { useComposerDraftText } from '../../store/composer-draft-store'
import { AgentChatStage, WorkPaperHost, WriteWorkspaceView } from './workbench-mode-stages'
import '../write/work-tabs.css'

const PluginMarketplaceView = lazy(() =>
  import('../PluginMarketplaceView').then((module) => ({ default: module.PluginMarketplaceView }))
)
const ScheduleTasksView = lazy(() =>
  import('../schedule/ScheduleTasksView').then((module) => ({ default: module.ScheduleTasksView }))
)
const ProjectBoardView = lazy(() =>
  import('../project-board/ProjectBoardView').then((module) => ({ default: module.ProjectBoardView }))
)
const WorkflowView = lazy(() =>
  import('../workflow/WorkflowView').then((module) => ({ default: module.WorkflowView }))
)
const WorkflowRunPanel = lazy(() =>
  import('../workflow/WorkflowRunPanel').then((module) => ({ default: module.WorkflowRunPanel }))
)
const AgentChatPickerHost = lazy(() =>
  import('../rooms/AgentChatPickerHost').then((module) => ({ default: module.AgentChatPickerHost }))
)
const AddAssistantDialog = lazy(() =>
  import('../assistants/AddAssistantDialog').then((module) => ({ default: module.AddAssistantDialog }))
)
const WardrobePageView = lazy(() =>
  import('../wardrobe/WardrobePageView').then((module) => ({ default: module.WardrobePageView }))
)
const ArtifactsPage = lazy(() =>
  import('../../artifacts/ArtifactsPage').then((module) => ({ default: module.ArtifactsPage }))
)
const ColabNotebookView = lazy(() =>
  import('../../colab/notebook/ColabNotebookView').then((module) => ({ default: module.ColabNotebookView }))
)
const PapersSurface = lazy(() =>
  import('../paper/PapersSurface').then((module) => ({ default: module.PapersSurface }))
)
const ExtensionManagementCenter = lazy(() =>
  import('../../extensions/ExtensionManagementCenter').then((module) => ({
    default: module.ExtensionManagementCenter
  }))
)
type WriteStageProps = {
  runtimeBanner: ReactNode
  leftSidebarCollapsed: boolean
  onToggleLeftSidebar: () => void
  input: string
  setInput: (value: string) => void
  onSubmitPrompt?: WorkPromptSubmit
  /** Attach a base64 image to the composer (paper reader region capture). */
  onAttachImage?: (input: { dataBase64: string; name: string }) => Promise<boolean>
  onOpenAgentSettings?: () => void
  rightPanel: ReactNode
}

export type WorkbenchStageRouterProps = {
  route: string
  adeDraftOpen: boolean
  leftSidebarCollapsed: boolean
  onToggleLeftSidebar: () => void
  onOpenThread: (threadId: string, turnId?: string) => Promise<void> | void
  onConnectWeixin?: () => void
  onOpenPlugins?: () => void
  write: Omit<WriteStageProps, 'input'>
  conversation: WorkbenchConversationStageProps
  imageAnnotationHost: ReactNode
  planOverlay: ReactNode
  extensions: {
    workspaceRoot: string
    onOpenIntegrations: () => void
    onOpenView: (contributionId: string) => Promise<void>
  }
}

function WorkbenchPaneFallback({ conversation = false }: { conversation?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  return conversation ? <ConversationLoading label={t('loading')} /> : <KunLoader fill label={t('loading')} />
}

/**
 * Work stage: sessions, documents and the two libraries share one tab strip.
 * Paper and artifact data keep their own scopes while the shell stays in Work.
 */
function WriteStageWithDraft({
  write,
  route,
  chat
}: {
  write: Omit<WriteStageProps, 'input'>
  route: 'write' | 'papers' | 'artifacts'
  chat: WorkbenchConversationStageProps['chat']
}): ReactElement {
  // The composer draft lives in the shared draft store; subscribing here keeps
  // the workbench shell out of the per-keystroke render path.
  const input = useComposerDraftText()
  return <WriteStage write={{ ...write, input }} route={route} chat={chat} />
}

function WriteStage({ write, route, chat }: {
  write: WriteStageProps
  route: 'write' | 'papers' | 'artifacts'
  chat: WorkbenchConversationStageProps['chat']
}): ReactElement {
  // The Work rail sits right of the panel; phone-sized remote layouts keep the
  // tab-bar assistant toggle instead.
  const remoteMobile = useRemoteMobileLayout()
  const rightPanel = <>{write.rightPanel}{remoteMobile ? null : <WriteSideRail />}</>
  const conversationStage = useWorkConversationStage()
  const swapped = useWorkAssistantSwapped()
  const chrome = useMemo(() => ({
    leftSidebarCollapsed: write.leftSidebarCollapsed,
    onToggleLeftSidebar: write.onToggleLeftSidebar
  }), [write.leftSidebarCollapsed, write.onToggleLeftSidebar])
  return (
    <WorkStageChromeContext.Provider value={chrome}>
      <WorkProjectHost input={write.input} setInput={write.setInput} />
      <div className={`work-tab-host flex min-h-0 min-w-0 flex-1 flex-col${remoteMobile ? '' : ' has-tab-strip'}`}>
        {route === 'papers' ? (
          <PapersSurface leftSidebarCollapsed={write.leftSidebarCollapsed} onToggleLeftSidebar={write.onToggleLeftSidebar}
            onSubmitPrompt={write.onSubmitPrompt} onAttachImage={write.onAttachImage} embedded={!remoteMobile} />
        ) : route === 'artifacts' ? (
          <ArtifactsPage leftSidebarCollapsed={write.leftSidebarCollapsed} onToggleLeftSidebar={write.onToggleLeftSidebar}
            chat={chat} embedded={!remoteMobile} />
        ) : (<>
          {write.runtimeBanner}
          <WorkPaperHost
            leftSidebarCollapsed={write.leftSidebarCollapsed}
            onToggleLeftSidebar={write.onToggleLeftSidebar}
            input={write.input}
            setInput={write.setInput}
            onSubmitPrompt={write.onSubmitPrompt}
            onAttachImage={write.onAttachImage}
            conversationStage={conversationStage}
            swapped={swapped}
            rightPanel={rightPanel}
          >
            {(submitPrompt) => (
              <WriteWorkspaceView
                leftSidebarCollapsed={write.leftSidebarCollapsed}
                onToggleLeftSidebar={write.onToggleLeftSidebar}
                input={write.input}
                setInput={write.setInput}
                onSubmitPrompt={submitPrompt}
                onOpenAgentSettings={write.onOpenAgentSettings}
              />
            )}
          </WorkPaperHost>
          <PaperNoticeToast />
        </>)}
        {/* Render after the scrollable stage content (visually first via CSS order: -1)
            so scrolled no-drag regions cannot mask window dragging in Electron 44/45. */}
        {remoteMobile ? null : <WorkTabStrip />}
      </div>
    </WorkStageChromeContext.Provider>
  )
}

export function WorkbenchStageRouter({
  route,
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  onOpenThread,
  onConnectWeixin = () => undefined,
  onOpenPlugins = () => undefined,
  write,
  conversation,
  imageAnnotationHost,
  planOverlay,
  extensions
}: WorkbenchStageRouterProps): ReactElement {
  const normalizedRoute = normalizeWorkbenchRoute(route)
  const artifactsFromWork = useArtifactLibraryStore((state) => state.source === 'work')
  const remoteMobile = useRemoteMobileLayout()
  const agentChatDialogOpen = useAgentChatPicker((state) => state.dialog !== null)
  const addingAssistant = useAssistantNavigationStore((state) => state.connecting)
  return (
    <main
      className={`ds-stage-surface relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${
        normalizedRoute === 'plugins' ? 'px-0' : ''
      }`}
    >
      <div className="ds-stage-route-host relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {normalizedRoute === 'agent-chat' ? (
          <Suspense fallback={<WorkbenchPaneFallback conversation />}>
            {/* The 对话 tour points at the whole conversation area, whichever kind is open. */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-agent-chat-stage>
              <AgentChatStage onOpenThread={onOpenThread} onOpenPlugins={onOpenPlugins}
                onToggleLeftSidebar={onToggleLeftSidebar} />
            </div>
          </Suspense>
        ) : normalizedRoute === 'extensions' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <ExtensionManagementCenter
              key={extensions.workspaceRoot || '__global__'}
              leftSidebarCollapsed={leftSidebarCollapsed}
              onToggleLeftSidebar={onToggleLeftSidebar}
              workspaceRoot={extensions.workspaceRoot}
              onOpenIntegrations={extensions.onOpenIntegrations}
              onOpenView={extensions.onOpenView}
            />
          </Suspense>
        ) : normalizedRoute === 'plugins' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <PluginMarketplaceView
              leftSidebarCollapsed={leftSidebarCollapsed}
              onToggleLeftSidebar={onToggleLeftSidebar}
            />
          </Suspense>
        ) : normalizedRoute === 'schedule' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <ScheduleTasksView
              leftSidebarCollapsed={leftSidebarCollapsed}
              onToggleLeftSidebar={onToggleLeftSidebar}
              onOpenThread={onOpenThread}
              onConnectWeixin={onConnectWeixin}
            />
          </Suspense>
        ) : normalizedRoute === 'board' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <ProjectBoardView
              leftSidebarCollapsed={leftSidebarCollapsed}
              onToggleLeftSidebar={onToggleLeftSidebar}
            />
          </Suspense>
        ) : normalizedRoute === 'workflow' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <WorkflowView
              leftSidebarCollapsed={leftSidebarCollapsed}
              onToggleLeftSidebar={onToggleLeftSidebar}
              onOpenThread={onOpenThread}
            />
          </Suspense>
        ) : normalizedRoute === 'wardrobe' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <WardrobePageView leftSidebarCollapsed={leftSidebarCollapsed} onToggleLeftSidebar={onToggleLeftSidebar} onClose={closeWardrobePage} />
          </Suspense>
        ) : normalizedRoute === 'write' || normalizedRoute === 'papers' || (normalizedRoute === 'artifacts' && artifactsFromWork && !remoteMobile) ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <WriteStageWithDraft write={write} route={normalizedRoute} chat={conversation.chat} />
          </Suspense>
        ) : normalizedRoute === 'artifacts' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <ArtifactsPage leftSidebarCollapsed={leftSidebarCollapsed} onToggleLeftSidebar={onToggleLeftSidebar} chat={conversation.chat} />
          </Suspense>
        ) : normalizedRoute === 'colab' ? (
          <Suspense fallback={<WorkbenchPaneFallback />}>
            <ColabNotebookView
              leftSidebarCollapsed={leftSidebarCollapsed}
              onToggleLeftSidebar={onToggleLeftSidebar}
              chat={conversation.chat}
            />
          </Suspense>
        ) : (
          <WorkbenchConversationStage {...conversation} route={normalizedRoute} />
        )}
      </div>
      {imageAnnotationHost}
      {planOverlay}
      {agentChatDialogOpen ? <Suspense fallback={null}><AgentChatPickerHost /></Suspense> : null}
      {addingAssistant ? <Suspense fallback={null}><AddAssistantDialog onClose={closeAddAssistantDialog}
        onCreated={(enrollmentId) => {
          closeAddAssistantDialog()
          openAssistantConversation({ kind: 'enrollment', id: enrollmentId })
        }} /></Suspense> : null}
      {normalizedRoute === 'chat' ? (
        <Suspense fallback={null}>
          <WorkflowRunPanel enabled />
        </Suspense>
      ) : null}
    </main>
  )
}
