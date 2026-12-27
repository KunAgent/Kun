import type { ReactElement } from 'react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, Ellipsis, ListChecks, Loader2 } from 'lucide-react'
import {
  KubaiActivity as Activity,
  KubaiBot as Bot,
  KubaiCode as Code2,
  KubaiDownload as Download,
  KubaiEye as Eye,
  KubaiFileText as FileText,
  KubaiFolderOpen as FolderOpen,
  KubaiPanelRight as PanelRight,
  KubaiRefresh as RefreshCw,
  KubaiSearch as Search,
  KubaiSliders as Settings2,
  KubaiTerminal as Terminal
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import type { EditorInfo } from '@shared/editor'
import {
  CONVERSATION_EXPORT_MAX_MARKDOWN_CHARS,
  type ConversationExportFormat
} from '@shared/conversation-export'
import type { JsonValue } from '@kun/extension-api'
import type { ChatBlock, NormalizedThread } from '../../agent/types'
import type { RegisteredContribution } from '../../extensions/contribution-registry'
import { boundedPlainText } from '../../extensions/safe-text'
import { buildConversationExportDocument } from '../../lib/conversation-export'
import { ConversationExportDialog } from '../conversation-export/ConversationExportDialog'
import { useConversationExportLabels } from '../conversation-export/use-conversation-export-labels'
import { openWorkbenchOriginChat } from '../rooms/WorkbenchSessionBits'
import { openSessionWatch, watchAvailable } from '../rooms/session-watch'
import { sendThreadToBot, watchThreadWithBot } from '../rooms/workbench-bridge-actions'
import type { EditorPickerState } from './use-editor-picker'

const TaskSettingsDrawer = lazy(() =>
  import('../workbench/TaskSettingsDrawer').then((module) => ({ default: module.TaskSettingsDrawer }))
)

export type WindowsMoreActionsMenuProps = {
  activeThread: NormalizedThread | undefined
  activeWorkspaceRoot: string
  blocks: ChatBlock[]
  busy: boolean
  currentTurnId?: string | null
  currentTurnUserId?: string | null
  trajectoryOpen: boolean
  onToggleTrajectory?: () => void
  onOpenRequirementDraft?: () => void
  includeEditorInMenu: boolean
  editorPicker: EditorPickerState
  includeRightWorkspaceInMenu: boolean
  rightWorkspaceExpanded: boolean
  onToggleRightWorkspace?: () => void
  onOpenCommandPalette?: () => void
  commandPaletteShortcut?: string
  extensionTopBarActions?: readonly RegisteredContribution<'actions.topBar'>[]
  onExtensionCommand?: (commandId: string, context: JsonValue) => void | Promise<unknown>
}

export function renderEditorGlyph(
  editor: EditorInfo | undefined,
  failedIconIds: Set<string>,
  onIconFailed: (id: string) => void,
  className = 'h-4 w-4 shrink-0'
): ReactElement {
  const Icon =
    editor?.kind === 'terminal' ? Terminal : editor?.kind === 'viewer' ? FolderOpen : Code2
  if (editor?.iconDataUrl && !failedIconIds.has(editor.id)) {
    return (
      <img
        src={editor.iconDataUrl}
        alt=""
        aria-hidden="true"
        className={`${className} rounded-[4px] object-contain`}
        onError={() => onIconFailed(editor.id)}
      />
    )
  }
  return <Icon className={`${className} text-ds-muted`} strokeWidth={1.75} aria-hidden="true" />
}

/**
 * Grouped overflow menu ("更多操作") for the Windows 52px fused top bar:
 * Group 1: Session actions (trajectory, watch, send to Agent, task settings, export, draft/origin/extensions)
 * Group 2: Dev & workspace tools (folded editor, folded right workspace, command palette)
 * Group 3: Runtime control (restart desktop Runtime with warning subtitle & confirmation)
 */
export function WindowsMoreActionsMenu({
  activeThread,
  activeWorkspaceRoot,
  blocks,
  busy,
  currentTurnId,
  currentTurnUserId,
  trajectoryOpen,
  onToggleTrajectory,
  onOpenRequirementDraft,
  includeEditorInMenu,
  editorPicker,
  includeRightWorkspaceInMenu,
  rightWorkspaceExpanded,
  onToggleRightWorkspace,
  onOpenCommandPalette,
  commandPaletteShortcut,
  extensionTopBarActions = [],
  onExtensionCommand
}: WindowsMoreActionsMenuProps): ReactElement {
  const { t, i18n } = useTranslation('common')
  const [open, setOpen] = useState(false)
  const [exportExpanded, setExportExpanded] = useState(false)
  const [editorExpanded, setEditorExpanded] = useState(false)
  const [taskSettingsOpen, setTaskSettingsOpen] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportingFormat, setExportingFormat] = useState<ConversationExportFormat | null>(null)
  const [exportError, setExportError] = useState('')
  const [restartingKunServe, setRestartingKunServe] = useState(false)
  const [restartError, setRestartError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const restartAvailable =
    typeof window !== 'undefined' && typeof window.kunGui?.restartKunServe === 'function'
  const exportLabels = useConversationExportLabels()

  const exportPreview = useMemo(() => {
    if (!activeThread) return null
    return buildConversationExportDocument({
      title: activeThread.title,
      blocks,
      locale: i18n.language,
      exportedAt: new Date(),
      labels: exportLabels,
      busy,
      currentTurnId,
      currentTurnUserId
    })
  }, [activeThread, blocks, busy, currentTurnId, currentTurnUserId, exportLabels, i18n.language])

  useEffect(() => {
    setOpen(false)
    setExportExpanded(false)
    setEditorExpanded(false)
    setExportError('')
  }, [activeThread?.id])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return
      setOpen(false)
      setExportExpanded(false)
      setEditorExpanded(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (exportExpanded) {
        setExportExpanded(false)
      } else if (editorExpanded) {
        setEditorExpanded(false)
      } else {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [editorExpanded, exportExpanded, open])

  const closeAll = (): void => {
    setOpen(false)
    setExportExpanded(false)
    setEditorExpanded(false)
    setExportError('')
  }

  const runExportFormat = async (format: ConversationExportFormat): Promise<void> => {
    if (!activeThread) return
    if (typeof window.kunGui?.exportConversation !== 'function') {
      setExportError(t('conversationExportUnavailable'))
      return
    }
    const document = buildConversationExportDocument({
      title: activeThread.title,
      blocks,
      locale: i18n.language,
      exportedAt: new Date(),
      labels: exportLabels,
      busy,
      currentTurnId,
      currentTurnUserId
    })
    if (document.messageCount === 0) return
    if (document.markdown.length > CONVERSATION_EXPORT_MAX_MARKDOWN_CHARS) {
      setExportError(t('conversationExportTooLarge'))
      return
    }
    setExportError('')
    setExportingFormat(format)
    try {
      const result = await window.kunGui.exportConversation({
        title: activeThread.title,
        format,
        markdown: document.markdown,
        defaultFileName: document.defaultFileName
      })
      if (result.ok) {
        closeAll()
      } else if (!result.canceled) {
        setExportError(t('conversationExportFailed', { message: result.message }))
      }
    } catch (error) {
      setExportError(t('conversationExportFailed', {
        message: error instanceof Error ? error.message : String(error)
      }))
    } finally {
      setExportingFormat(null)
    }
  }

  const handleRestartRuntime = async (): Promise<void> => {
    if (restartingKunServe || !restartAvailable) return
    setRestartError('')
    setRestartingKunServe(true)
    closeAll()
    try {
      const result = await window.kunGui.restartKunServe()
      if (result.error) setRestartError(result.error)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setRestartError(message)
      if (typeof window.kunGui?.logError === 'function') {
        await window.kunGui.logError('runtime-restart-serve', 'Top bar Kun service restart failed', { message })
      }
    } finally {
      setRestartingKunServe(false)
    }
  }

  const selectedEditor = editorPicker.selectedEditor
  const editorRowLabel = selectedEditor
    ? t('windowsTopBarOpenInEditor', { editor: selectedEditor.label })
    : t('editorPickerTitle')
  const hasGroup1 = Boolean(activeThread) || extensionTopBarActions.length > 0
  const hasGroup2 =
    includeEditorInMenu ||
    (includeRightWorkspaceInMenu && Boolean(onToggleRightWorkspace)) ||
    Boolean(onOpenCommandPalette)

  return (
    <div ref={rootRef} className="ds-win-more-menu ds-no-drag relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-cursor-spotlight-target
        data-win-more-trigger
        className={`ds-win-topbar-btn ds-topbar-action-button ${open ? 'is-active' : ''}`}
        data-tooltip={t('windowsTopBarMoreActions')}
        aria-label={t('windowsTopBarMoreActions')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((prev) => !prev)
          setExportExpanded(false)
          setEditorExpanded(false)
        }}
      >
        <Ellipsis className="h-4 w-4" strokeWidth={2.1} aria-hidden="true" />
      </button>

      {open ? (
        <div
          className="ds-win-flyout-sheet ds-win-more-popover"
          role="menu"
          aria-label={t('windowsTopBarMoreActions')}
          data-win-more-popover
        >
          {hasGroup1 ? (
            <div className="ds-win-more-group" data-more-group="session">
              {activeThread && onToggleTrajectory ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="trajectory"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    onToggleTrajectory()
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Activity className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('windowsTopBarCallTrajectory')}</span>
                  </span>
                  {trajectoryOpen ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.2} aria-hidden="true" /> : null}
                </button>
              ) : null}

              {activeThread && busy ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="watch-session"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    void watchThreadWithBot(activeThread)
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Eye className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('roomsWorkbenchWatchSession')}</span>
                  </span>
                </button>
              ) : null}

              {activeThread && watchAvailable() ? (
                <button type="button" role="menuitem" data-more-item="session-watch" className="ds-win-flyout-row"
                  onClick={() => { closeAll(); openSessionWatch({ threadId: activeThread.id }) }}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <ListChecks className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('watch.delegate')}</span>
                  </span>
                </button>
              ) : null}

              {activeThread ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="send-to-bot"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    void sendThreadToBot(activeThread)
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Bot className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('roomsWorkbenchSendToBot')}</span>
                  </span>
                </button>
              ) : null}

              {activeThread?.workbenchOrigin ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="origin-chat"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    openWorkbenchOriginChat(activeThread.workbenchOrigin!)
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Bot className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">
                      {t('roomsWorkbenchFrom', { name: activeThread.workbenchOrigin.agentName || t('roomsLabel') })}
                    </span>
                  </span>
                </button>
              ) : null}

              {activeThread && onOpenRequirementDraft ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="requirement-draft"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    onOpenRequirementDraft()
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <FileText className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('sddDraftTitle')}</span>
                  </span>
                </button>
              ) : null}

              {activeThread ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="task-settings"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    setTaskSettingsOpen(true)
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Settings2 className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('taskSettings.title')}</span>
                  </span>
                </button>
              ) : null}

              {activeThread ? (
                <div className="relative">
                  <button
                    type="button"
                    role="menuitem"
                    aria-expanded={exportExpanded}
                    data-more-item="export-session"
                    className={`ds-win-flyout-row ${exportExpanded ? 'is-selected' : ''}`}
                    onClick={() => setExportExpanded((prev) => !prev)}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Download className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                      <span className="truncate">{`${t('conversationExport')}…`}</span>
                    </span>
                    <ChevronRight
                      className={`h-3.5 w-3.5 shrink-0 text-ds-faint transition-transform ${exportExpanded ? 'rotate-90' : ''}`}
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                  </button>
                  {exportExpanded ? (
                    <div className="ds-win-more-sublist" data-more-sublist="export">
                      {(['md', 'pdf'] as const).map((format) => {
                        const empty = (exportPreview?.messageCount ?? 0) === 0
                        return (
                          <button
                            key={format}
                            type="button"
                            role="menuitem"
                            disabled={exportingFormat !== null || empty}
                            className="ds-win-flyout-row ds-win-flyout-subitem"
                            onClick={() => void runExportFormat(format)}
                          >
                            <span className="truncate">
                              {format === 'md' ? 'Markdown' : 'PDF'}
                            </span>
                            <span className="ds-win-flyout-shortcut">
                              {exportingFormat === format ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : `.${format}`}
                            </span>
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        role="menuitem"
                        disabled={exportingFormat !== null}
                        className="ds-win-flyout-row ds-win-flyout-subitem"
                        onClick={() => {
                          closeAll()
                          setExportDialogOpen(true)
                        }}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ListChecks className="h-3.5 w-3.5 shrink-0 text-ds-muted" strokeWidth={1.8} aria-hidden="true" />
                          <span className="truncate">{t('exportDialogMenuMulti')}</span>
                        </span>
                      </button>
                      {exportError ? (
                        <p role="alert" className="px-2.5 py-1.5 text-[11px] leading-4 text-rose-500">
                          {exportError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {extensionTopBarActions.length > 0 && onExtensionCommand ? (
                extensionTopBarActions.map((contribution) => (
                  <button
                    key={contribution.id}
                    type="button"
                    role="menuitem"
                    data-more-item={`ext:${contribution.id}`}
                    className="ds-win-flyout-row"
                    onClick={() => {
                      closeAll()
                      void onExtensionCommand(contribution.payload.command, {
                        surface: 'topBar',
                        threadId: activeThread?.id ?? null
                      })
                    }}
                  >
                    <span className="truncate">{boundedPlainText(contribution.payload.title, 80)}</span>
                  </button>
                ))
              ) : null}
            </div>
          ) : null}

          {hasGroup1 && hasGroup2 ? <div className="ds-win-flyout-separator" role="separator" /> : null}

          {hasGroup2 ? (
            <div className="ds-win-more-group" data-more-group="tools">
              {includeEditorInMenu ? (
                <div className="relative">
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      role="menuitem"
                      data-more-item="open-in-editor"
                      className="ds-win-flyout-row min-w-0 flex-1"
                      onClick={() => {
                        if (activeWorkspaceRoot && selectedEditor) {
                          closeAll()
                          void editorPicker.openWorkspaceInSelectedEditor(activeWorkspaceRoot)
                        } else {
                          setEditorExpanded((prev) => !prev)
                        }
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        {renderEditorGlyph(selectedEditor, editorPicker.failedIconIds, editorPicker.markIconFailed)}
                        <span className="truncate">{editorRowLabel}</span>
                      </span>
                    </button>
                    {editorPicker.editors.length > 1 ? (
                      <button
                        type="button"
                        aria-label={t('editorPickerMenuTitle')}
                        aria-expanded={editorExpanded}
                        className="ds-win-more-expand-btn"
                        onClick={() => setEditorExpanded((prev) => !prev)}
                      >
                        <ChevronRight
                          className={`h-3.5 w-3.5 transition-transform ${editorExpanded ? 'rotate-90' : ''}`}
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                      </button>
                    ) : null}
                  </div>
                  {editorExpanded ? (
                    <div className="ds-win-more-sublist" data-more-sublist="editors">
                      {editorPicker.editors.map((editor) => {
                        const active = editor.id === selectedEditor?.id
                        return (
                          <button
                            key={editor.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            className="ds-win-flyout-row ds-win-flyout-subitem"
                            onClick={() => {
                              editorPicker.chooseEditor(editor)
                              setEditorExpanded(false)
                            }}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              {renderEditorGlyph(editor, editorPicker.failedIconIds, editorPicker.markIconFailed, 'h-3.5 w-3.5 shrink-0')}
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

              {includeRightWorkspaceInMenu && onToggleRightWorkspace ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="right-workspace"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    onToggleRightWorkspace()
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <PanelRight className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('rightPanelWorkspaceToggle')}</span>
                  </span>
                  {rightWorkspaceExpanded ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2} aria-hidden="true" /> : null}
                </button>
              ) : null}

              {onOpenCommandPalette ? (
                <button
                  type="button"
                  role="menuitem"
                  data-more-item="command-palette"
                  className="ds-win-flyout-row"
                  onClick={() => {
                    closeAll()
                    onOpenCommandPalette()
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Search className="h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{t('paletteOpenTooltip')}</span>
                  </span>
                  {commandPaletteShortcut ? (
                    <span className="ds-win-flyout-shortcut">{commandPaletteShortcut}</span>
                  ) : null}
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="ds-win-flyout-separator" role="separator" />

          <div className="ds-win-more-group" data-more-group="runtime">
            <button
              type="button"
              role="menuitem"
              data-more-item="restart-runtime"
              disabled={restartingKunServe || !restartAvailable}
              className="ds-win-flyout-row ds-win-flyout-row--danger-hint"
              onClick={() => void handleRestartRuntime()}
            >
              <span className="flex min-w-0 items-start gap-2.5">
                {restartingKunServe ? (
                  <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-ds-muted" strokeWidth={1.9} aria-hidden="true" />
                ) : (
                  <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 text-ds-muted" strokeWidth={1.8} aria-hidden="true" />
                )}
                <span className="flex min-w-0 flex-col text-left">
                  <span className="truncate">
                    {restartingKunServe ? t('restartKunServeRestarting') : `${t('restartKunServe')}…`}
                  </span>
                  <span className="ds-win-flyout-subtext">
                    {restartError || t('windowsTopBarRestartHint')}
                  </span>
                </span>
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {taskSettingsOpen && activeThread ? (
        <Suspense fallback={null}>
          <TaskSettingsDrawer thread={activeThread} onClose={() => setTaskSettingsOpen(false)} />
        </Suspense>
      ) : null}
      {exportDialogOpen ? <ConversationExportDialog onClose={() => setExportDialogOpen(false)} /> : null}
    </div>
  )
}
