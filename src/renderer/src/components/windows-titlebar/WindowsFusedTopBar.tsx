import { SessionWatchButton } from '../rooms/SessionWatchButton'
import type { ReactElement } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import {
  KubaiActivity as Activity,
  KubaiCircleHelp as CircleHelp,
  KubaiFolder as Folder,
  KubaiGitBranch as GitBranch,
  KubaiGitFork as GitFork,
  KubaiPanelLeft as PanelLeft,
  KubaiPanelRight as PanelRight,
  KubaiTerminal as Terminal
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { JsonValue } from '@kun/extension-api'
import { resolveKeyboardShortcutBindings } from '@shared/keyboard-shortcuts'
import type { RegisteredContribution } from '../../extensions/contribution-registry'
import { useWorkspaceGitBranch } from '../../hooks/use-workspace-git-branch'
import { useKeyboardShortcutSettings } from '../../lib/keyboard-shortcut-settings'
import { middleEllipsize } from '../../lib/middle-ellipsize'
import { readThreadWorktreeRegistry } from '../../lib/thread-worktree-registry'
import { workspaceLabelFromPath } from '../../lib/workspace-label'
import { resolveProjectWorkspacePath } from '../../lib/worktree-project-path'
import { useChatStore } from '../../store/chat-store'
import { canTargetWorkbenchThread, useProjectPreview } from '../../history-reference/project-preview-state'
import { hasLivePendingUserInput } from '../../store/chat-store-runtime-helpers'
import { trajectoryUiState, useTrajectoryUiStore } from '../../store/trajectory-ui-store'
import { WorkspaceModeTabs } from '../chat/WorkspaceModeTabs'
import { TerminalAttentionBadge, useTerminalButtonTooltip } from '../terminal/TerminalAttentionBadge'
import { RailReopenButton } from '../workbench/rail-collapse'
import { isActiveThreadRefreshing } from '../workbench/workbench-chat-layout'
import { MiniPaneIcon, useWindowsTitleBarMenus } from '../WindowsTitleBar'
import { useEditorPicker } from './use-editor-picker'
import { useWindowsOverlayInset } from './use-windows-overlay-inset'
import { WindowsAppMenu } from './WindowsAppMenu'
import { renderEditorGlyph, WindowsMoreActionsMenu } from './WindowsMoreActionsMenu'

/** Threshold right of the left sidebar where Editor & Mini Pane fold into menus. */
export const WINDOWS_TOPBAR_COMPACT_CONTENT_WIDTH = 760
/** Ultra-narrow threshold where Right Workspace also folds into More and mode tabs collapse. */
export const WINDOWS_TOPBAR_ULTRA_NARROW_CONTENT_WIDTH = 540
const COMPACT_BRANCH_LABEL_MAX_LENGTH = 28

export type WindowsFusedTopBarProps = {
  leftSidebarCollapsed: boolean
  leftSidebarWidth: number
  onToggleLeftSidebar: () => void
  activeView: 'chat' | 'write' | 'rooms' | 'design' | 'claw' | 'board' | 'schedule' | 'workflow' | 'subagents' | 'ade'
  onCodeOpen: () => void
  onWriteOpen: () => void
  isChatSurface: boolean
  busy: boolean
  terminalOpen: boolean
  onToggleTerminal: () => void
  rightWorkspaceExpanded: boolean
  onToggleRightWorkspace: () => void
  onOpenCommandPalette?: () => void
  onOpenRequirementDraft?: () => void
  extensionTopBarActions?: readonly RegisteredContribution<'actions.topBar'>[]
  onExtensionCommand?: (commandId: string, context: JsonValue) => void | Promise<unknown>
  /** Optional override for deterministic responsive testing. */
  measuredContentWidthOverride?: number
}

function focusPendingUserInputPrompt(): void {
  if (typeof document === 'undefined') return
  const focus = (): void => {
    const target =
      document.querySelector<HTMLElement>('[data-composer-stack-item="user-input"]') ??
      document.querySelector<HTMLElement>('[data-user-input-variant]') ??
      document.querySelector<HTMLElement>('[data-primary-floating-composer]')
    if (!target) return
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    const focusable = target.querySelector<HTMLElement>(
      'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex="0"]'
    )
    ;(focusable ?? target).focus?.()
  }
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => window.requestAnimationFrame(focus))
  } else {
    focus()
  }
}

export function WindowsFusedTopBar({
  leftSidebarCollapsed,
  leftSidebarWidth,
  onToggleLeftSidebar,
  activeView,
  onCodeOpen,
  onWriteOpen,
  isChatSurface,
  busy,
  terminalOpen,
  onToggleTerminal,
  rightWorkspaceExpanded,
  onToggleRightWorkspace,
  onOpenCommandPalette,
  onOpenRequirementDraft,
  extensionTopBarActions = [],
  onExtensionCommand,
  measuredContentWidthOverride
}: WindowsFusedTopBarProps): ReactElement {
  const { t } = useTranslation('common')
  useWindowsOverlayInset(true)
  const { menus, resolvedActions } = useWindowsTitleBarMenus('win32')
  const keyboardShortcuts = useKeyboardShortcutSettings()
  const shortcutBindings = useMemo(
    () => resolveKeyboardShortcutBindings(keyboardShortcuts, 'win32'),
    [keyboardShortcuts]
  )

  const threads = useChatStore((s) => s.threads)
  const preview = useProjectPreview()
  const activeThreadId = useChatStore((s) => preview ? null : s.activeThreadId)
  const blocks = useChatStore((s) => s.blocks)
  const currentTurnId = useChatStore((s) => s.currentTurnId)
  const currentTurnUserId = useChatStore((s) => s.currentTurnUserId)
  const threadRefreshingId = useChatStore((s) => s.threadRefreshingId)
  const workspaceLabel = useChatStore((s) => s.workspaceLabel)
  const workspaceRoot = useChatStore((s) => s.workspaceRoot)

  const trajectoryByThread = useTrajectoryUiStore((s) => s.byThread)
  const updateTrajectoryUi = useTrajectoryUiStore((s) => s.update)
  const trajectoryUi = trajectoryUiState(trajectoryByThread, activeThreadId)
  const trajectoryOpen = trajectoryUi.view === 'trajectory' && Boolean(activeThreadId)

  const activeThread = useMemo(
    () => threads.find((item) => item.id === activeThreadId),
    [activeThreadId, threads]
  )
  const activeWorkspaceRoot = activeThread?.workspace?.trim() || workspaceRoot.trim()
  const activeWorkspaceLabel = useMemo(() => (
    activeThread?.workspace
      ? workspaceLabelFromPath(resolveProjectWorkspacePath(activeThread.workspace, {
          threadWorktrees: readThreadWorktreeRegistry().worktrees
        }))
      : workspaceLabel
  ), [activeThread, workspaceLabel])
  const { branch, isRepository } = useWorkspaceGitBranch(isChatSurface ? activeWorkspaceRoot : '')

  const editorPicker = useEditorPicker()
  const [editorMenuOpen, setEditorMenuOpen] = useState(false)
  const editorMenuRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [measuredContentWidth, setMeasuredContentWidth] = useState<number>(
    measuredContentWidthOverride ?? 976
  )

  useEffect(() => {
    if (typeof measuredContentWidthOverride === 'number') {
      setMeasuredContentWidth(measuredContentWidthOverride)
      return
    }
    const element = contentRef.current
    if (!element) return
    const sync = (): void => {
      const next = Math.round(element.getBoundingClientRect().width || element.clientWidth)
      if (next > 0) setMeasuredContentWidth(next)
    }
    sync()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync)
      return () => window.removeEventListener('resize', sync)
    }
    const observer = new ResizeObserver(sync)
    observer.observe(element)
    return () => observer.disconnect()
  }, [measuredContentWidthOverride])

  useEffect(() => {
    if (!editorMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && editorMenuRef.current?.contains(event.target)) return
      setEditorMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setEditorMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [editorMenuOpen])

  const isCompact = measuredContentWidth < WINDOWS_TOPBAR_COMPACT_CONTENT_WIDTH
  const isUltraNarrow = measuredContentWidth < WINDOWS_TOPBAR_ULTRA_NARROW_CONTENT_WIDTH
  const modeCompactDropdown = isUltraNarrow || (!leftSidebarCollapsed && leftSidebarWidth < 268)
  const waitingForInput = busy && hasLivePendingUserInput(blocks)
  const terminalTooltip = useTerminalButtonTooltip(t('rightPanelTerminal'), terminalOpen)
  const terminalShortcut = shortcutBindings['toggle-terminal']?.[0]
  const commandPaletteShortcut = shortcutBindings['command-palette']?.[0]
  const terminalFullTooltip = terminalShortcut && !terminalTooltip.includes(terminalShortcut)
    ? `${terminalTooltip} · ${terminalShortcut}`
    : terminalTooltip

  const toggleTrajectory = (): void => {
    if (!activeThreadId || !canTargetWorkbenchThread(activeThreadId)) return
    updateTrajectoryUi(
      activeThreadId,
      trajectoryOpen
        ? { view: 'chat' }
        : {
            view: 'trajectory',
            selectedRecordId: null,
            selectedRequestId: null,
            timelineRange: null
          }
    )
  }

  const jumpToPendingQuestion = (): void => {
    if (!activeThreadId || !canTargetWorkbenchThread(activeThreadId)) return
    if (trajectoryOpen) {
      updateTrajectoryUi(activeThreadId, { view: 'chat' })
    }
    focusPendingUserInputPrompt()
  }

  const forkedFromTitle = activeThread?.forkedFromTitle?.trim() ?? ''
  const forkLabel = activeThread?.forkedFromThreadId
    ? forkedFromTitle
      ? t('sessionForkedFrom', { title: forkedFromTitle })
      : t('sessionForked')
    : ''
  const titleTooltip = activeThread
    ? activeThread.forkedFromThreadId
      ? `${activeThread.title} · ${forkLabel}`
      : activeThread.title
    : undefined
  const branchLabel = branch || t('gitDetached')
  const branchTooltip = `${t('gitBranch')}: ${branchLabel}`
  const selectedEditor = editorPicker.selectedEditor
  const editorTooltip = selectedEditor
    ? t('windowsTopBarOpenInEditor', { editor: selectedEditor.label })
    : t('editorPickerTitle')

  const sidebarToggleLabel = leftSidebarCollapsed ? t('sidebarExpand') : t('sidebarCollapse')

  return (
    <header
      data-windows-fused-topbar
      data-compact={isCompact ? 'true' : 'false'}
      data-ultra-narrow={isUltraNarrow ? 'true' : 'false'}
      data-sidebar-collapsed={leftSidebarCollapsed ? 'true' : 'false'}
      className="ds-windows-fused-topbar ds-windows-titlebar ds-drag -order-1"
    >
      <div
        data-win-fused-left
        className={`ds-win-fused-left ${leftSidebarCollapsed ? 'is-collapsed' : 'is-expanded'}`}
        style={leftSidebarCollapsed ? undefined : { width: `${leftSidebarWidth}px` }}
      >
        <WindowsAppMenu menus={menus} />
        <div className="ds-win-fused-modes ds-no-drag min-w-0">
          <WorkspaceModeTabs
            activeView={activeView}
            onCodeOpen={onCodeOpen}
            onWriteOpen={onWriteOpen}
            compactDropdown={modeCompactDropdown}
          />
        </div>
        <div className="ds-win-left-drag-fill" aria-hidden="true" />
        <button
          type="button"
          data-cursor-spotlight-target
          data-win-sidebar-toggle
          className="ds-win-topbar-btn ds-titlebar-sidebar-toggle ds-no-drag"
          title={sidebarToggleLabel}
          aria-label={sidebarToggleLabel}
          aria-pressed={!leftSidebarCollapsed}
          onClick={onToggleLeftSidebar}
        >
          <PanelLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div ref={contentRef} data-win-fused-content className="ds-win-fused-content">
        {isChatSurface ? (
          <>
            <div className="ds-win-session-identity" data-active-thread-id={activeThreadId ?? undefined}>
              {preview ? (
                <>
                  <div className="ds-win-session-title-row">
                    <span className="ds-win-session-title ds-no-drag" title={preview.row.session.title}>
                      {preview.row.session.title || preview.row.session.sessionId}
                    </span>
                  </div>
                  <div className="ds-win-session-meta">{preview.row.label} · {t('codexHistoryReadOnly')}</div>
                </>
              ) : activeThread ? (
                <>
                  <div className="ds-win-session-title-row">
                    <span
                      tabIndex={0}
                      className="ds-win-session-title ds-no-drag"
                      title={titleTooltip}
                      aria-label={titleTooltip}
                    >
                      {activeThread.title}
                    </span>
                    {activeThread.forkedFromThreadId ? (
                      <GitFork
                        className="h-3.5 w-3.5 shrink-0 text-ds-faint"
                        strokeWidth={1.8}
                        aria-label={forkLabel}
                      />
                    ) : null}
                  </div>
                  <div className="ds-win-session-meta">
                    <span className="ds-win-meta-project" title={activeWorkspaceRoot}>
                      <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
                      <span className="truncate">{activeWorkspaceLabel}</span>
                    </span>
                    {isRepository ? (
                      <>
                        <span aria-hidden="true" className="ds-win-meta-sep" />
                        <span className="ds-win-meta-branch" title={branchTooltip} aria-label={branchTooltip}>
                          <GitBranch className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                          <span className="truncate">
                            {middleEllipsize(branchLabel, COMPACT_BRANCH_LABEL_MAX_LENGTH)}
                          </span>
                        </span>
                      </>
                    ) : null}
                  </div>
                </>
              ) : (
                <div className="ds-win-session-meta ds-win-session-meta--empty">
                  <span className="ds-win-meta-project" title={workspaceRoot}>
                    <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
                    <span className="truncate">{workspaceLabel}</span>
                  </span>
                  {isRepository ? (
                    <>
                      <span aria-hidden="true" className="ds-win-meta-sep" />
                      <span className="ds-win-meta-branch" title={branchTooltip} aria-label={branchTooltip}>
                        <GitBranch className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                        <span className="truncate">
                          {middleEllipsize(branchLabel, COMPACT_BRANCH_LABEL_MAX_LENGTH)}
                        </span>
                      </span>
                    </>
                  ) : null}
                </div>
              )}
            </div>

            <div className="ds-win-drag-spacer" data-win-drag-spacer aria-hidden="true" />

            <div className="ds-win-task-controls ds-no-drag">
              {activeThreadId && <SessionWatchButton key={activeThreadId} threadId={activeThreadId} compact={isCompact} />}
              {isActiveThreadRefreshing(threadRefreshingId, activeThreadId) ? (
                <span
                  className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-ds-muted"
                  role="status"
                  aria-label={t('threadRefreshing')}
                >
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                </span>
              ) : null}

              {activeThreadId ? (
                waitingForInput ? (
                  <button
                    type="button"
                    data-cursor-spotlight-target
                    data-win-status-pill="waiting"
                    className="ds-win-status-pill ds-win-status-pill--waiting ds-topbar-action-button"
                    data-tooltip={t('windowsTopBarWaitingInputTooltip')}
                    aria-label={t('windowsTopBarWaitingInputTooltip')}
                    onClick={jumpToPendingQuestion}
                  >
                    <CircleHelp className="h-[15px] w-[15px] shrink-0" strokeWidth={2} aria-hidden="true" />
                    <span>{t('windowsTopBarWaitingInputLabel')}</span>
                  </button>
                ) : busy ? (
                  <button
                    type="button"
                    data-cursor-spotlight-target
                    data-win-status-pill="running"
                    className={`ds-win-status-pill ds-win-status-pill--running ds-topbar-action-button ${trajectoryOpen ? 'is-open' : ''}`}
                    data-tooltip={t('windowsTopBarRunningTooltip')}
                    aria-label={t('windowsTopBarRunningTooltip')}
                    aria-pressed={trajectoryOpen}
                    onClick={toggleTrajectory}
                  >
                    <Activity className="h-[15px] w-[15px] shrink-0" strokeWidth={1.9} aria-hidden="true" />
                    <span>{t('windowsTopBarRunningLabel')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-cursor-spotlight-target
                    data-win-status-pill="idle"
                    className={`ds-win-status-pill ds-win-status-pill--idle ds-topbar-action-button ${trajectoryOpen ? 'is-open' : ''}`}
                    data-tooltip={t('trajectoryButtonTooltip')}
                    aria-label={t('trajectoryButtonTooltip')}
                    aria-pressed={trajectoryOpen}
                    onClick={toggleTrajectory}
                  >
                    <Activity className="h-[15px] w-[15px] shrink-0" strokeWidth={1.8} aria-hidden="true" />
                    <span>{t('trajectoryButton')}</span>
                  </button>
                )
              ) : null}

              {!isCompact ? (
                <div ref={editorMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    data-cursor-spotlight-target
                    data-win-editor-btn
                    className={`ds-win-topbar-btn ds-topbar-action-button ${editorMenuOpen ? 'is-active' : ''}`}
                    data-tooltip={editorTooltip}
                    aria-label={editorTooltip}
                    aria-haspopup="menu"
                    aria-expanded={editorMenuOpen}
                    onClick={() => setEditorMenuOpen((prev) => !prev)}
                  >
                    {renderEditorGlyph(selectedEditor, editorPicker.failedIconIds, editorPicker.markIconFailed)}
                  </button>
                  {editorMenuOpen ? (
                    <div className="ds-win-flyout-sheet ds-win-editor-popover" role="menu" aria-label={t('editorPickerMenuTitle')}>
                      {activeWorkspaceRoot && selectedEditor ? (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            className="ds-win-flyout-row"
                            onClick={() => {
                              setEditorMenuOpen(false)
                              void editorPicker.openWorkspaceInSelectedEditor(activeWorkspaceRoot)
                            }}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              {renderEditorGlyph(selectedEditor, editorPicker.failedIconIds, editorPicker.markIconFailed)}
                              <span className="truncate font-medium">
                                {t('windowsTopBarOpenInEditor', { editor: selectedEditor.label })}
                              </span>
                            </span>
                          </button>
                          <div className="ds-win-flyout-separator" role="separator" />
                        </>
                      ) : null}
                      <div className="px-2.5 pb-1.5 pt-1 text-[11px] font-semibold text-ds-faint">
                        {t('editorPickerMenuTitle')}
                      </div>
                      {editorPicker.editors.map((editor) => {
                        const active = editor.id === selectedEditor?.id
                        return (
                          <button
                            key={editor.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className={`ds-win-flyout-row ${active ? 'is-selected' : ''}`}
                            onClick={() => {
                              editorPicker.chooseEditor(editor)
                              setEditorMenuOpen(false)
                            }}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              {renderEditorGlyph(editor, editorPicker.failedIconIds, editorPicker.markIconFailed)}
                              <span className="truncate">{editor.label}</span>
                            </span>
                            {active ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} aria-hidden="true" /> : null}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <button
                type="button"
                data-cursor-spotlight-target
                data-win-terminal-btn
                className={`ds-win-topbar-btn ds-topbar-action-button relative ${terminalOpen ? 'is-active' : ''}`}
                data-tooltip={terminalFullTooltip}
                aria-label={t('rightPanelTerminal')}
                aria-pressed={terminalOpen}
                onClick={onToggleTerminal}
              >
                <Terminal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                <TerminalAttentionBadge dockOpen={terminalOpen} />
              </button>

              {!isUltraNarrow ? (
                <button
                  type="button"
                  data-cursor-spotlight-target
                  data-win-workspace-btn
                  className={`ds-win-topbar-btn ds-topbar-action-button ${rightWorkspaceExpanded ? 'is-active' : ''}`}
                  data-tooltip={t('rightPanelWorkspaceToggle')}
                  aria-label={t('rightPanelWorkspaceToggle')}
                  aria-pressed={rightWorkspaceExpanded}
                  onClick={onToggleRightWorkspace}
                >
                  <PanelRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </button>
              ) : null}

              <WindowsMoreActionsMenu
                activeThread={activeThread}
                activeWorkspaceRoot={activeWorkspaceRoot}
                blocks={blocks}
                busy={busy}
                currentTurnId={currentTurnId}
                currentTurnUserId={currentTurnUserId}
                trajectoryOpen={trajectoryOpen}
                onToggleTrajectory={activeThreadId ? toggleTrajectory : undefined}
                onOpenRequirementDraft={onOpenRequirementDraft}
                includeEditorInMenu={isCompact}
                editorPicker={editorPicker}
                includeRightWorkspaceInMenu={isUltraNarrow}
                rightWorkspaceExpanded={rightWorkspaceExpanded}
                onToggleRightWorkspace={onToggleRightWorkspace}
                onOpenCommandPalette={onOpenCommandPalette}
                commandPaletteShortcut={commandPaletteShortcut}
                extensionTopBarActions={preview ? [] : extensionTopBarActions}
                onExtensionCommand={onExtensionCommand}
              />

              <RailReopenButton />
            </div>
          </>
        ) : (
          <div className="ds-win-drag-spacer" data-win-drag-spacer aria-hidden="true" />
        )}

        {isChatSurface || !isCompact ? (
          <div className="ds-win-window-actions ds-no-drag">
            <span aria-hidden="true" className="ds-win-topbar-divider" />
            {!isCompact ? (
              <button
                type="button"
                data-cursor-spotlight-target
                data-win-mini-btn
                className="ds-win-topbar-btn ds-topbar-action-button"
                data-tooltip={t('windowsMenuToggleMini')}
                aria-label={t('windowsMenuToggleMini')}
                onClick={() => void resolvedActions.runDesktopCommand('toggleMini')}
              >
                <MiniPaneIcon />
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="ds-win-caption-spacer" data-win-caption-spacer aria-hidden="true" />
      </div>
    </header>
  )
}
