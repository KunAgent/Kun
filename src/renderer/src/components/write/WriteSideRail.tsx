import { useMemo, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { useWriteEditorBridge } from '../../write/write-editor-bridge'
import { sideRailButtonClass, WorkbenchSideRailDivider, WorkbenchSideRailSurface, WorkbenchSideRailTop } from '../workbench/WorkbenchSideRail'
import { SystemResourcesButton } from '../workbench/SystemResourcesButton'
import { RailPortal } from '../workbench/rail-slot'
import { RailCollapseButton, useRailCollapseStore } from '../workbench/rail-collapse'
import { buildResearchPool } from '../../paper/paper-research-pool'
import { formatWriteRailBadge, resolveWriteRailItems, type WriteRailItem } from './write-side-rail-items'
import { WriteRightPanelIcon, writeRightPanelLabelKey } from './write-right-panel-meta'
import { useWorkTodoCount } from './WorkDailyPanel'
import { useWriteRightPanel } from './use-write-right-panel'
import './work-stage.css'

const BADGE_LABELS: Partial<Record<WriteRailItem['id'], string>> = {
  review: 'workRailReviewCount',
  references: 'workRailReferencesCount',
  papers: 'workRailPapersCount',
  todos: 'workRailTodosCount'
}

/** Papers the open session's searches surfaced (0 when nothing was searched). */
function useSessionPaperCount(): number {
  const blocks = useChatStore((state) => state.blocks)
  return useMemo(() => buildResearchPool(blocks).entries.length, [blocks])
}

/**
 * Work right rail: the work card's own right column, exactly like the Code
 * rail — it starts at the tab-strip row with the fold button, then the Work
 * tools, then the shared MCP/usage tools at the bottom. Clicking the visible
 * tool collapses the panel; folding hides the whole rail until the tab strip's
 * reopen button brings it back.
 */
export function WriteSideRail(): ReactElement | null {
  const { t } = useTranslation('common')
  const { stage, documentTools, tool, expanded } = useWriteRightPanel()
  const referenceCount = useWriteWorkspaceStore((state) => state.quotedSelections.length)
  const todoCount = useWorkTodoCount()
  const reviewCount = useWriteEditorBridge((state) => state.reviewChunks.length)
  const assistantRunning = useChatStore((state) => state.busy)
  const paperCount = useSessionPaperCount()
  const railCollapsed = useRailCollapseStore((state) => state.collapsed)
  if (railCollapsed) return null
  const items = resolveWriteRailItems({ reviewCount, referenceCount, assistantRunning, paperCount, todoCount, documentTools })

  const renderItem = (item: WriteRailItem): ReactElement => {
    const active = (stage || expanded) && tool === item.id
    const badgeLabel = BADGE_LABELS[item.id]
    const description = item.badge && badgeLabel
      ? t(badgeLabel, { count: item.badge.count })
      : t(writeRightPanelLabelKey(item.id))
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => {
          const store = useWriteWorkspaceStore.getState()
          if (!active) store.openWriteRightPanel(item.id)
          else if (!stage) store.setAssistantOpen(false)
          else if (item.id !== 'assistant') store.openWriteRightPanel('assistant')
        }}
        className={sideRailButtonClass(active, 'relative')}
        data-tooltip={description}
        data-write-rail-item={item.id}
        aria-label={description}
        aria-pressed={active}
      >
        <WriteRightPanelIcon id={item.id} />
        {item.badge ? (
          <span
            aria-hidden="true"
            className={`write-rail-badge ${item.badge.tone === 'accent' ? 'is-accent' : 'is-neutral'}`}
          >
            {formatWriteRailBadge(item.badge.count)}
          </span>
        ) : null}
        {item.running ? <span aria-hidden="true" className="write-rail-running-dot" /> : null}
      </button>
    )
  }

  return (
    <RailPortal>
      <WorkbenchSideRailSurface role="toolbar" aria-orientation="vertical" aria-label={t('workRailLabel')}
        className="write-side-rail">
        <WorkbenchSideRailTop>
          <RailCollapseButton />
        </WorkbenchSideRailTop>
        <WorkbenchSideRailDivider />
        {items.filter((item) => item.group === 'primary').map(renderItem)}
        {documentTools ? <WorkbenchSideRailDivider /> : null}
        {items.filter((item) => item.group === 'document').map(renderItem)}
        <span className="flex-1" aria-hidden="true" />
        <WorkbenchSideRailDivider />
        {items.filter((item) => item.group === 'secondary').map(renderItem)}
        <SystemResourcesButton />
      </WorkbenchSideRailSurface>
    </RailPortal>
  )
}
