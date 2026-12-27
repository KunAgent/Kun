import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type PointerEventHandler,
  type ReactElement
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  DesignRightPanelContent,
  type DesignRightPanelContentProps
} from '../design/DesignRightPanelContent'
import type { RightPanelMode } from '../chat/WorkbenchTopBar'
import type { RegisteredContribution } from '../../extensions/contribution-registry'
import type { ExtensionRightRailViewEntry } from '../../extensions/contribution-registry'
import { ExtensionViewOutlet } from '../../extensions/ControlledContributionSurfaces'
import { WorkbenchSurfaceErrorBoundary } from '../WorkbenchSurfaceErrorBoundary'
import {
  BUILTIN_RIGHT_PANEL_IDS,
  isExtensionContributionId,
  workerIdFromSessionTab,
  type RightPanelContributionId
} from '../../extensions/contribution-ids'
import type { CodeRightTabsState } from './code-right-tabs-state'
import { codeRightTabsForGraphVisibility } from './code-right-tabs-state'
import { CodeRightPanelTabs, codeRightTabDomIds } from './CodeRightPanelTabs'
import {
  WorkbenchFileTreeSidePanel,
  type WorkbenchFileTreeSidePanelProps
} from './WorkbenchFileTreeSidePanel'
import { WorkbenchRightSidebar } from './WorkbenchRightSidebar'
import { UsageQuotaPanel } from './UsageQuotaPanel'
import { workbenchDividerClassName } from './workbench-divider'
import { useRemoteMobileLayout } from '../../lib/remote-mobile'
import { X } from 'lucide-react'
import type { WriteRightPanelContentProps } from '../write/WriteRightPanelContent'
import type {
  FilePreviewHostTabActions,
  FilePreviewHostTabs,
  FilePreviewHostTabsBridge
} from '../workspace-file-preview-host-tabs'

const OrcaSidePanel = lazy(() => import('../../extensions/OrcaSidePanel'))
const ChangeInspector = lazy(() =>
  import('../ChangeInspector').then((module) => ({ default: module.ChangeInspector }))
)
const CodeChangesPanel = lazy(() =>
  import('../review/CodeChangesPanel').then((module) => ({ default: module.CodeChangesPanel }))
)
const WorkersPanel = lazy(() =>
  import('../workers/WorkersPanel').then((module) => ({ default: module.WorkersPanel }))
)
const ConversationBoardPanel = lazy(() =>
  import('../project-board/ConversationBoardPanel').then((module) => ({ default: module.ConversationBoardPanel }))
)
const WorkerSessionPanel = lazy(() =>
  import('../workers/WorkerSessionPanel').then((module) => ({ default: module.WorkerSessionPanel }))
)
const LocalSimulatorPanel = lazy(() =>
  import('./LocalSimulatorPanel').then((module) => ({ default: module.LocalSimulatorPanel }))
)
const WorkbenchBrowserPanel = lazy(() =>
  import('../WorkbenchBrowserPanel').then((module) => ({ default: module.WorkbenchBrowserPanel }))
)
const WorkspaceFilePreviewPanel = lazy(() =>
  import('../WorkspaceFilePreviewPanel').then((module) => ({
    default: module.WorkspaceFilePreviewPanel
  }))
)
const CodeCanvasPanel = lazy(() =>
  import('../design/canvas/CodeCanvasPanel').then((module) => ({ default: module.CodeCanvasPanel }))
)
const SubagentDetailPanel = lazy(() =>
  import('../subagents/SubagentDetailPanel').then((module) => ({ default: module.SubagentDetailPanel }))
)
const WriteRightPanelContent = lazy(() =>
  import('../write/WriteRightPanelContent').then((module) => ({ default: module.WriteRightPanelContent }))
)
const SddAssistantPanel = lazy(() =>
  import('../sdd/SddAssistantPanel').then((module) => ({ default: module.SddAssistantPanel }))
)
const AppSurfacePanelContent = lazy(() =>
  import('../../app-surfaces/AppSurfacePanelContent').then((module) => ({ default: module.AppSurfacePanelContent }))
)
const SideConversationPanel = lazy(() =>
  import('../chat/SideConversationPanel').then((module) => ({ default: module.SideConversationPanel }))
)
const McpSkillsPanel = lazy(() =>
  import('./McpSkillsPanel').then((module) => ({ default: module.McpSkillsPanel }))
)
const RoomWardrobePanel = lazy(() =>
  import('../rooms/RoomWardrobePanel').then((module) => ({ default: module.RoomWardrobePanel }))
)
const RemoteAccessPanel = lazy(() =>
  import('../remote/RemoteAccessPanel').then((module) => ({ default: module.RemoteAccessPanel }))
)
const GraphModePanel = lazy(() =>
  import('../graph/GraphModePanel').then((module) => ({ default: module.GraphModePanel }))
)
const ColabPanel = lazy(() =>
  import('../../colab/ColabPanel').then((module) => ({ default: module.ColabPanel }))
)

type SddAssistantPanelProps = ComponentProps<typeof SddAssistantPanel>
type ChangeInspectorProps = ComponentProps<typeof ChangeInspector>
type DevBrowserPanelProps = ComponentProps<typeof WorkbenchBrowserPanel>
type CodeCanvasPanelProps = ComponentProps<typeof CodeCanvasPanel>
type WorkspaceFilePreviewPanelProps = ComponentProps<typeof WorkspaceFilePreviewPanel>

export type WorkbenchCodeRightWorkspaceProps = {
  state: CodeRightTabsState
  activeThreadId: string | null
  onAttachSimulatorImage?: ComponentProps<typeof LocalSimulatorPanel>['onAttachImage']
  threadRunning: boolean
  sideConversationCount: number
  sideConversationRunningCount: number
  sideAttachmentStoreAvailable: boolean
  sideDefaultModelSupportsImageInput: boolean
  files: WorkbenchFileTreeSidePanelProps
  extensionItems: readonly ExtensionRightRailViewEntry[]
  extensionViews: readonly RegisteredContribution<'views.rightSidebar'>[]
  onOpen: (id: RightPanelContributionId) => void
  onActivate: (id: RightPanelContributionId) => void
  onClose: (id: RightPanelContributionId) => void
  onToggleFiles: () => void
  onNewSideConversation: () => void
}

export type WorkbenchRightPanelProps = {
  visible: boolean
  width: number
  route: string
  rightPanelMode: RightPanelMode | null
  graphEnabled?: boolean
  onBeginResize: PointerEventHandler<HTMLDivElement>
  design: DesignRightPanelContentProps
  writeAssistantOpen: boolean
  write: WriteRightPanelContentProps['write']
  sdd: Omit<SddAssistantPanelProps, 'draft' | 'className'> & {
    draft: SddAssistantPanelProps['draft'] | null
  }
  changes: Omit<ChangeInspectorProps, 'className'>
  browser: Omit<DevBrowserPanelProps, 'className'>
  planPanel: ReactElement
  canvas: Omit<CodeCanvasPanelProps, 'className'>
  file: Omit<WorkspaceFilePreviewPanelProps, 'className'>
  mcpSkills: {
    onOpenSettings: () => void
  }
  extensionView?: RegisteredContribution<'views.rightSidebar'>
  code?: WorkbenchCodeRightWorkspaceProps
  workspaceRoot?: string
  onCollapse: () => void
}

export function WorkbenchRightPanel({
  visible,
  width,
  route,
  rightPanelMode,
  graphEnabled = false,
  onBeginResize,
  design,
  writeAssistantOpen,
  write,
  sdd,
  changes,
  browser,
  planPanel,
  canvas,
  file,
  mcpSkills,
  extensionView,
  code,
  workspaceRoot,
  onCollapse
}: WorkbenchRightPanelProps): ReactElement | null {
  const { t } = useTranslation('common')
  const remoteMobile = useRemoteMobileLayout()
  if ((route === 'chat' || route === 'ade') && rightPanelMode !== BUILTIN_RIGHT_PANEL_IDS.sddAi && code) {
    const visibleCodeState = codeRightTabsForGraphVisibility(code.state, graphEnabled)
    if (
      (!visible && visibleCodeState.tabs.length === 0) ||
      (code.state.tabs.length > 0 && visibleCodeState.tabs.length === 0)
    ) return null
    return (
      <CodeRightPanelWorkspace
        visible={visible}
        width={width}
        onBeginResize={onBeginResize}
        code={{ ...code, state: visibleCodeState }}
        changes={changes}
        browser={browser}
        planPanel={planPanel}
        canvas={canvas}
        file={file}
        mcpSkills={mcpSkills}
        workspaceRoot={workspaceRoot}
        onCollapse={onCollapse}
      />
    )
  }
  if (!visible) return null
  if (!graphEnabled && rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.graph) return null
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        className={workbenchDividerClassName(route)}
        onPointerDown={onBeginResize}
      />
      <div data-workbench-right-panel className="ds-sidebar-surface h-full min-h-0 shrink-0" style={{ width }}>
        {remoteMobile ? (
          <button
            type="button"
            onClick={onCollapse}
            className="ds-no-drag absolute right-3 top-3 z-50 flex h-10 w-10 items-center justify-center rounded-full border border-ds-border-muted bg-ds-card text-ds-muted shadow-md"
            aria-label={t('close')}
          >
            <X className="h-5 w-5" strokeWidth={1.8} />
          </button>
        ) : null}
        <WorkbenchSurfaceErrorBoundary
          surface="workbench-right-panel"
          resetKey={`${route}:${design.panelMode}:${rightPanelMode ?? ''}`}
          onClose={onCollapse}
        >
        <Suspense fallback={<div className="h-full w-full bg-ds-sidebar" />}>
          {design.panelMode !== 'hidden' ? (
            <DesignRightPanelContent {...design} />
          ) : route === 'write' && writeAssistantOpen ? (
            <WriteRightPanelContent write={write} onOpenAgentSettings={mcpSkills.onOpenSettings} onCollapse={onCollapse} />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.sddAi && sdd.draft ? (
            <SddAssistantPanel {...sdd} draft={sdd.draft} className="h-full max-h-full w-full" />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.subagents ? (
            <SubagentDetailPanel className="h-full max-h-full w-full" onCollapse={onCollapse} />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.changes ? (
            <ChangeInspector {...changes} className="h-full max-h-full w-full flex-col" />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.browser ? (
            <WorkbenchBrowserPanel {...browser} className="h-full max-h-full w-full flex-col" />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.plan ? (
            planPanel
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.canvas ? (
            <CodeCanvasPanel {...canvas} className="h-full max-h-full w-full" />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.file ? (
            <WorkspaceFilePreviewPanel {...file} className="h-full max-h-full w-full" />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.orca ? (
            <OrcaSidePanel active={visible} />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.mcpSkills ? (
            <McpSkillsPanel workspaceRoot={workspaceRoot} onOpenSettings={mcpSkills.onOpenSettings} />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.colab ? (
            <ColabPanel workspaceRoot={workspaceRoot} />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.board ? (
            <ConversationBoardPanel active={visible} className="h-full max-h-full w-full" />
          ) : rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.graph ? (
            <GraphModePanel
              className="h-full max-h-full w-full"
              onCollapse={onCollapse}
              active={visible}
            />
          ) : rightPanelMode && isExtensionContributionId(rightPanelMode) && extensionView?.id === rightPanelMode ? (
            <ExtensionViewOutlet contribution={extensionView} workspaceRoot={workspaceRoot} onClose={onCollapse} />
          ) : (
            <div role="alert" className="flex h-full items-center justify-center bg-ds-sidebar px-6 text-center text-[12px] text-ds-muted">
              This workbench contribution is unavailable.
            </div>
          )}
        </Suspense>
        </WorkbenchSurfaceErrorBoundary>
      </div>
    </>
  )
}

function CodeRightPanelWorkspace({
  visible,
  width,
  onBeginResize,
  code,
  changes,
  browser,
  planPanel,
  canvas,
  file,
  mcpSkills,
  workspaceRoot,
  onCollapse
}: Pick<
  WorkbenchRightPanelProps,
  | 'visible'
  | 'width'
  | 'onBeginResize'
  | 'changes'
  | 'browser'
  | 'planPanel'
  | 'canvas'
  | 'file'
  | 'mcpSkills'
  | 'workspaceRoot'
  | 'onCollapse'
> & { code: WorkbenchCodeRightWorkspaceProps }): ReactElement {
  const { t } = useTranslation('common')
  const reactId = useId()
  const domIdPrefix = `code-right-${reactId}`
  const [visited, setVisited] = useState<Set<RightPanelContributionId>>(() =>
    new Set(code.state.activeId ? [code.state.activeId] : []))
  const [dynamicTitles, setDynamicTitles] = useState<Record<string, string>>({})
  const [fileTabs, setFileTabs] = useState<FilePreviewHostTabs | null>(null)
  const fileTabActionsRef = useRef<FilePreviewHostTabActions | null>(null)
  const fileTabsBridge = useMemo<FilePreviewHostTabsBridge>(
    () => ({ publish: setFileTabs, actionsRef: fileTabActionsRef }),
    []
  )

  useEffect(() => {
    setDynamicTitles({})
  }, [workspaceRoot])

  useEffect(() => {
    const activeId = code.state.activeId
    setVisited((current) => {
      const next = new Set([...current].filter((id) => code.state.tabs.includes(id)))
      if (activeId) next.add(activeId)
      if (next.size === current.size && [...next].every((id) => current.has(id))) return current
      return next
    })
  }, [code.state.activeId, code.state.tabs])

  const updateTitle = useCallback((id: RightPanelContributionId, title: string): void => {
    const bounded = title.trim().slice(0, 128)
    if (!bounded) return
    setDynamicTitles((current) => current[id] === bounded ? current : { ...current, [id]: bounded })
  }, [])

  const fileTitle = file.target?.path?.replaceAll('\\', '/').split('/').at(-1)
  const titles = fileTitle
    ? { ...dynamicTitles, [BUILTIN_RIGHT_PANEL_IDS.file]: fileTitle }
    : dynamicTitles

  const renderPanel = (id: RightPanelContributionId): ReactElement => {
    if (id === BUILTIN_RIGHT_PANEL_IDS.subagents) {
      return <SubagentDetailPanel className="h-full max-h-full w-full" onCollapse={onCollapse} />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.changes || id === BUILTIN_RIGHT_PANEL_IDS.review) {
      return <CodeChangesPanel active={visible && code.state.activeId === id} changes={changes} className="h-full max-h-full w-full" />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.workers) {
      return <WorkersPanel active={visible && code.state.activeId === id} className="h-full max-h-full w-full" />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.board) {
      return <ConversationBoardPanel active={visible && code.state.activeId === id} className="h-full max-h-full w-full" />
    }
    const workerId = workerIdFromSessionTab(id)
    if (workerId) {
      return <WorkerSessionPanel workerId={workerId} active={visible && code.state.activeId === id} className="h-full max-h-full w-full" />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.simulator) {
      return (
        <LocalSimulatorPanel
          threadId={code.activeThreadId}
          key={JSON.stringify([workspaceRoot, code.activeThreadId])}
          active={visible && code.state.expanded && code.state.activeId === id}
          onAttachImage={code.onAttachSimulatorImage}
        />
      )
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.browser) {
      return (
        <WorkbenchBrowserPanel
          key={workspaceRoot || '__global__'}
          {...browser}
          active={visible && code.state.activeId === id}
          embedded
          className="h-full max-h-full w-full flex-col"
          onTitleChange={(title) => updateTitle(id, title)}
        />
      )
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.plan) return planPanel
    if (id === BUILTIN_RIGHT_PANEL_IDS.canvas) {
      return <CodeCanvasPanel {...canvas} className="h-full max-h-full w-full" />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.files) {
      return <WorkbenchFileTreeSidePanel {...code.files} open embedded />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.file) {
      return (
        <div className="ds-file-preview-workspace h-full min-h-0 min-w-0">
          {code.files.open ? (
            <>
              <button
                type="button"
                className="ds-file-preview-explorer-backdrop"
                onClick={code.onToggleFiles}
                aria-label={t('fileTreeClose')}
              />
              <div className="ds-file-preview-explorer">
                <WorkbenchFileTreeSidePanel {...code.files} open embedded />
              </div>
            </>
          ) : null}
          <WorkspaceFilePreviewPanel
            {...file}
            hostTabs={fileTabsBridge}
            fileTreeOpen={code.files.open}
            onToggleFileTree={code.onToggleFiles}
            className="h-full max-h-full min-w-0 flex-1 border-l-0"
          />
        </div>
      )
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.sideConversations) {
      return (
        <SideConversationPanel
          variant="docked"
          attachmentStoreAvailable={code.sideAttachmentStoreAvailable}
          defaultModelSupportsImageInput={code.sideDefaultModelSupportsImageInput}
          onRequestClose={() => code.onClose(id)}
          onTitleChange={(title) => updateTitle(id, title)}
        />
      )
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.orca) {
      return <OrcaSidePanel active={visible && code.state.activeId === id} />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.mcpSkills) {
      return <McpSkillsPanel workspaceRoot={workspaceRoot} onOpenSettings={mcpSkills.onOpenSettings} />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.providerQuotas) {
      return (
        <UsageQuotaPanel
          activeThreadId={code.activeThreadId}
          active={visible && code.state.activeId === id}
        />
      )
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.appSurface) {
      return <AppSurfacePanelContent onTitleChange={(title) => updateTitle(id, title)} />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.wardrobe) {
      return <RoomWardrobePanel active={visible && code.state.activeId === id} />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.graph) {
      return (
        <GraphModePanel
          className="h-full max-h-full w-full"
          onCollapse={onCollapse}
          active={visible && code.state.activeId === id}
        />
      )
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.remote) {
      return <RemoteAccessPanel className="h-full max-h-full w-full" />
    }
    if (id === BUILTIN_RIGHT_PANEL_IDS.colab) {
      return <ColabPanel workspaceRoot={workspaceRoot} />
    }
    if (isExtensionContributionId(id)) {
      const contribution = code.extensionViews.find((view) => view.id === id)
      if (contribution) {
        return <ExtensionViewOutlet contribution={contribution} workspaceRoot={workspaceRoot} />
      }
    }
    return (
      <div role="alert" className="flex h-full items-center justify-center bg-ds-sidebar px-6 text-center text-[12px] text-ds-muted">
        This workbench contribution is unavailable.
      </div>
    )
  }

  return (
    <WorkbenchRightSidebar visible={visible} width={width}
      dividerProps={{ onPointerDown: onBeginResize }}
      header={<CodeRightPanelTabs
        state={code.state}
        domIdPrefix={domIdPrefix}
        titles={titles}
        sideConversationCount={code.sideConversationCount}
        sideConversationRunningCount={code.sideConversationRunningCount}
        extensionItems={code.extensionItems}
        onActivate={code.onActivate}
        onClose={code.onClose}
        onNewSideConversation={code.onNewSideConversation}
        onCollapse={onCollapse}
        fileTabs={code.state.tabs.includes(BUILTIN_RIGHT_PANEL_IDS.file) ? fileTabs : null}
        fileTabActions={fileTabActionsRef}
      />}>
      <Suspense fallback={<div className="h-full w-full bg-ds-sidebar" />}>
        {code.state.tabs.map((id) => {
          const active = code.state.activeId === id
          if (!visited.has(id) && !active) return null
          const { tabId, panelId } = codeRightTabDomIds(domIdPrefix, id)
          return (
            <div
              key={id}
              id={panelId}
              role="tabpanel"
              aria-labelledby={tabId}
              hidden={!active}
              className="absolute inset-0 min-h-0 overflow-hidden"
            >
              <WorkbenchSurfaceErrorBoundary
                surface={`workbench-right-tab:${id}`}
                resetKey={`${workspaceRoot}:${id}`}
                onClose={() => code.onClose(id)}
              >
                {renderPanel(id)}
              </WorkbenchSurfaceErrorBoundary>
            </div>
          )
        })}
      </Suspense>
    </WorkbenchRightSidebar>
  )
}
