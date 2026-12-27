import { lazy, Suspense, useEffect, useId, useState, type ComponentProps, type ReactElement } from 'react'
import { useRemoteMobileLayout } from '../../lib/remote-mobile'
import { useChatStore } from '../../store/chat-store'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import type { WriteRightPanelId } from '../../write/write-right-panel-state'
import { DailyNotesAction, WritePanelTabbed, WriteRightPanelHeader } from './WriteRightPanelHeader'
import { WriteRightPanelTabs } from './WriteRightPanelTabs'
import { useWriteRightTabs } from './use-write-right-tabs'
import { WorkDailyPanel } from './WorkDailyPanel'
import { useWriteRightPanel } from './use-write-right-panel'
import { UsageQuotaPanel } from '../workbench/UsageQuotaPanel'

const WriteAssistantPanel = lazy(() =>
  import('./WriteAssistantPanel').then((module) => ({ default: module.WriteAssistantPanel }))
)
const WriteOutlinePanel = lazy(() =>
  import('./WriteOutlinePanel').then((module) => ({ default: module.WriteOutlinePanel }))
)
const WriteReviewPanel = lazy(() =>
  import('./WriteReviewPanel').then((module) => ({ default: module.WriteReviewPanel }))
)
const WriteReferencesPanel = lazy(() =>
  import('./WriteReferencesPanel').then((module) => ({ default: module.WriteReferencesPanel }))
)
const WorkResourcePanel = lazy(() =>
  import('./WorkResourcePanel').then((module) => ({ default: module.WorkResourcePanel }))
)
const OrcaSidePanel = lazy(() => import('../../extensions/OrcaSidePanel'))
const McpSkillsPanel = lazy(() =>
  import('../workbench/McpSkillsPanel').then((module) => ({ default: module.McpSkillsPanel }))
)

type WriteAssistantPanelProps = Omit<ComponentProps<typeof WriteAssistantPanel>, 'className'>

export type WriteRightPanelContentProps = {
  write: WriteAssistantPanelProps
  onOpenAgentSettings: () => void
  onCollapse: () => void
}

function escapeBelongsToPopup(event: KeyboardEvent): boolean {
  const popup = 'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .fixed.inset-0 > form'
  if (event.target instanceof Element) {
    if (event.target.closest(popup)) return true
    // Quick-open and inline rename consume Escape without preventing its default.
    if (event.target.closest('input, textarea, [contenteditable="true"]') && !event.target.closest('[data-write-right-panel]')) return true
  }
  return Array.from(document.querySelectorAll(popup)).some((node) =>
    !node.closest('[hidden], .hidden, [inert], [aria-hidden="true"], dialog:not([open])'))
}

function showConversation(): void {
  useWriteWorkspaceStore.getState().openWriteRightPanel('assistant')
}

/** Keep each visited tool in one keyed slot, even when moving beside the conversation. */
export function WriteRightPanelContent({
  write,
  onOpenAgentSettings,
  onCollapse
}: WriteRightPanelContentProps): ReactElement {
  const panel = useWriteRightPanel()
  const { stage, tool } = panel
  const mobile = useRemoteMobileLayout()
  const idPrefix = useId()
  const workspaceRoot = useWriteWorkspaceStore((state) => state.workspaceRoot)
  const activeThreadId = useChatStore((state) => state.activeThreadId)
  const activeId = stage ? 'assistant' : tool
  const collapse = stage ? showConversation : onCollapse
  const beside = stage && tool !== 'assistant'
  const showTabs = !mobile && (!stage || beside)
  const { tabs, onActivate, onClose } = useWriteRightTabs({
    ...panel, expanded: !mobile && panel.expanded, onCollapse: collapse
  })
  const [visited, setVisited] = useState<Set<WriteRightPanelId>>(() => new Set([activeId, tool]))
  useEffect(() => {
    setVisited((current) => current.has(activeId) && current.has(tool) ? current : new Set([...current, activeId, tool]))
  }, [activeId, tool])

  useEffect(() => {
    if (stage && tool === 'assistant') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat || escapeBelongsToPopup(event)) return
      event.preventDefault()
      collapse()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [stage, tool, collapse])

  const renderPanel = (id: WriteRightPanelId): ReactElement | null => {
    switch (id) {
      case 'assistant':
        return <WriteAssistantPanel {...write} predictionVisible={activeId === 'assistant'} className="h-full max-h-full w-full" />
      case 'outline':
        return <WriteOutlinePanel onCollapse={collapse} />
      case 'review':
        return <WriteReviewPanel onCollapse={collapse} />
      case 'references':
        return <WriteReferencesPanel onCollapse={collapse} />
      case 'papers':
      case 'artifacts':
      case 'todos':
      case 'notes':
        return (
          <div className="flex h-full min-h-0 flex-col bg-ds-main">
            <WriteRightPanelHeader id={id} onCollapse={collapse} />
            <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {id === 'papers' || id === 'artifacts'
                ? <WorkResourcePanel kind={id} active={id === tool} />
                : <WorkDailyPanel kind={id} active={id === tool} />}
            </div>
          </div>
        )
      case 'subagents':
        return null // Legacy selections resolve to the assistant.
      case 'orca':
        return (
          <div className="flex h-full min-h-0 flex-col">
            <WriteRightPanelHeader id="orca" onCollapse={collapse} />
            <div className="min-h-0 flex-1">
              <OrcaSidePanel active={tool === 'orca'} />
            </div>
          </div>
        )
      case 'mcpSkills':
        return (
          <div className="flex h-full min-h-0 flex-col">
            <WriteRightPanelHeader id="mcpSkills" onCollapse={collapse} />
            <div className="relative min-h-0 flex-1">
              <McpSkillsPanel workspaceRoot={workspaceRoot} onOpenSettings={onOpenAgentSettings} />
            </div>
          </div>
        )
      case 'usage':
        return (
          <div className="flex h-full min-h-0 flex-col">
            <WriteRightPanelHeader id="usage" onCollapse={collapse} />
            <div className="relative flex min-h-0 flex-1 flex-col">
              <UsageQuotaPanel activeThreadId={activeThreadId} active={tool === 'usage'} />
            </div>
          </div>
        )
    }
  }

  const slot = (id: WriteRightPanelId): ReactElement => {
    const visible = id === activeId || id === tool
    const tab = showTabs && tabs.includes(id)
    return (
      <div key={id} hidden={!visible} data-write-right-panel={id}
        role={tab ? 'tabpanel' : undefined} id={tab ? `${idPrefix}-panel-${id}` : undefined}
        aria-labelledby={tab ? `${idPrefix}-tab-${id}` : undefined}
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {(visible || visited.has(id)) && (
          <Suspense fallback={<div className="h-full w-full bg-ds-sidebar" />}>
            {renderPanel(id)}
          </Suspense>
        )}
      </div>
    )
  }

  // Keep the assistant and the tools in stable slots when a document opens.
  // In document mode the strip and current panel share the full column.
  const slots = new Set([...visited, ...tabs, activeId, tool])
  return (
    <WritePanelTabbed.Provider value={!mobile}>
      <div className={`write-right-panel relative flex h-full min-h-0 w-full${stage ? '' : ' flex-col'}`}>
        <div data-write-right-panel-beside={beside ? tool : undefined}
          className={stage ? (beside ? 'flex min-h-0 min-w-0 flex-col' : 'hidden') : 'contents'}>
          {showTabs && (
            <WriteRightPanelTabs tabs={tabs} activeId={tool} idPrefix={idPrefix}
              onActivate={onActivate} onClose={onClose} onCollapse={collapse}
              actions={tool === 'todos' || tool === 'notes' ? <DailyNotesAction /> : null} />
          )}
          {[...slots].filter((id) => id !== 'assistant').map(slot)}
        </div>
        {slots.has('assistant') && slot('assistant')}
      </div>
    </WritePanelTabbed.Provider>
  )
}
