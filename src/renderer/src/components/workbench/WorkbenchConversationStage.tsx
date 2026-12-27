import { lazy, Suspense, useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { WorkbenchSideRail } from '../chat/WorkbenchTopBar'
import { WorkbenchChatStage, type WorkbenchChatStageProps } from './WorkbenchChatStage'
import { useTranslation } from 'react-i18next'
import { useRemoteMobileLayout } from '../../lib/remote-mobile'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../extensions/contribution-ids'
import type { ToolPresentation } from './responsive-layout'
import { RailPortal } from './rail-slot'

const SddDraftEditorView = lazy(() =>
  import('../sdd/SddDraftEditorView').then((module) => ({ default: module.SddDraftEditorView }))
)

type SddDraftEditorViewProps = ComponentProps<typeof SddDraftEditorView>

export type WorkbenchConversationStageProps = {
  route: string
  presentation?: ToolPresentation
  sheetRail?: boolean
  mainWidth?: number
  /** ADE reuses the Code conversation surface; the mode marker keeps ADE-only
   * affordances (agent picker, manager panels) gated to ADE turns. */
  mode?: 'code' | 'ade'
  runtimeBanner: ReactNode
  activeSddDraft: boolean
  sdd: Pick<
    SddDraftEditorViewProps,
    | 'leftSidebarCollapsed'
    | 'assistantOpen'
    | 'onToggleLeftSidebar'
    | 'onToggleAssistant'
    | 'onAssistantQuote'
    | 'onPrototypeTurn'
    | 'onExploreInDesign'
    | 'onNext'
    | 'onClose'
    | 'nextDisabled'
  >
  chat: WorkbenchChatStageProps
  rightPanel: ReactNode
  sideRail: ComponentProps<typeof WorkbenchSideRail>
}

function WorkbenchPaneFallback(): ReactElement {
  return <div className="h-full min-h-0 w-full bg-ds-main" aria-hidden />
}

export function WorkbenchConversationStage({
  route,
  presentation = 'side',
  sheetRail,
  mainWidth,
  mode = 'code',
  runtimeBanner,
  activeSddDraft,
  sdd,
  chat,
  rightPanel,
  sideRail
}: WorkbenchConversationStageProps): ReactElement {
  const { t } = useTranslation('common')
  const remoteMobile = useRemoteMobileLayout()
  const useSheet = sheetRail || remoteMobile
  const compactOpen = presentation !== 'side' && Boolean(sideRail.rightPanelMode)
  const changes = sideRail.rightPanelMode === BUILTIN_RIGHT_PANEL_IDS.changes
  const tabs = presentation === 'tabs' && !activeSddDraft ? (
    <div className="ds-workspace-switch ds-no-drag" role="group" aria-label={t('rightPanelTabs')}>
      <button type="button" aria-pressed={!compactOpen} onClick={() => compactOpen && chat.onToggleRightWorkspace()}>
        {t('workspaceModeChatsLabel')}
      </button>
      <button type="button" aria-pressed={changes} onClick={chat.onOpenChanges}>{t('rightPanelChanges')}</button>
    </div>
  ) : null
  const [mobileRailOpen, setMobileRailOpen] = useState(false)
  useEffect(() => {
    if (!useSheet) setMobileRailOpen(false)
  }, [useSheet])
  const showRail = (route === 'chat' || mode === 'ade') && !activeSddDraft
  return (
    <>
      {runtimeBanner}
      <div className="ds-conversation-layout relative flex min-h-0 min-w-0 flex-1"
        data-tool-layout={presentation} data-tool-open={compactOpen || undefined}>
        <div className="flex min-h-0 min-w-0 flex-1">
          {activeSddDraft ? (
            <Suspense fallback={<WorkbenchPaneFallback />}>
              <SddDraftEditorView {...sdd} />
            </Suspense>
          ) : (
            <WorkbenchChatStage
              {...chat}
              mainWidth={mainWidth}
              workspaceSwitch={tabs}
              compactToolOpen={compactOpen}
              onOpenMobileRail={useSheet && showRail ? () => setMobileRailOpen(true) : undefined}
            />
          )}
        </div>

        {/* Keep the same host and its editor/browser instances across all breakpoints. */}
        <div className="ds-conversation-tools" onKeyDown={(event) => {
          if (compactOpen && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            chat.onToggleRightWorkspace()
          }
        }}>
          {rightPanel}
        </div>
        {showRail ? (
          useSheet ? (
            <WorkbenchSideRail
              {...sideRail}
              presentation="sheet"
              sheetOpen={mobileRailOpen}
              onCloseSheet={() => setMobileRailOpen(false)}
            />
          ) : (
            <RailPortal>
              <WorkbenchSideRail {...sideRail} presentation="rail" />
            </RailPortal>
          )
        ) : null}
      </div>
    </>
  )
}
