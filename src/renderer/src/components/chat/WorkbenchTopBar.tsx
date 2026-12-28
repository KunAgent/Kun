import { SubagentIcon } from '../subagents/SubagentIcon'
import { orcaAvailable } from '../../extensions/orca-available'
import type { ReactElement } from 'react'
import { TerminalAttentionBadge, useTerminalButtonTooltip } from '../terminal/TerminalAttentionBadge'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { EditorInfo } from '@shared/editor'
import { RailCollapseButton, RailReopenButton, useRailCollapseStore } from '../workbench/rail-collapse'
import { WorkbenchSideRailDivider, WorkbenchSideRailSurface, WorkbenchSideRailTop, sideRailButtonClass } from '../workbench/WorkbenchSideRail'
import { SystemResourcesButton } from '../workbench/SystemResourcesButton'
import {
  Check,
  Ellipsis,
  type LucideIcon
} from 'lucide-react'
import {
  KubaiBlocks as Blocks,
  KubaiClipboardList as ClipboardList,
  KubaiCode as Code2,
  KubaiColumns as Columns3,
  KubaiFileDiff as FileEdit,
  KubaiFolderOpen as FolderOpen,
  KubaiFolders as Folders,
  KubaiGauge as Gauge,
  KubaiGitBranch as GitBranch,
  KubaiGlobe as Globe2,
  KubaiLockKeyhole as LockKeyhole,
  KubaiMessageCircle as MessageCircleMore,
  KubaiPanelRight as PanelRight,
  KubaiPuzzle as Puzzle,
  KubaiRadio as Radio,
  KubaiSearch as Search,
  KubaiShapes as Shapes,
  KubaiShirt as Shirt,
  KubaiSmartphone as Smartphone,
  KubaiTerminal as Terminal
} from '../icons/kubai-main-icons'
import { useTranslation } from 'react-i18next'
import { readPreferredEditorId, writePreferredEditorId } from '../../lib/editor-preferences'
import {
  extensionHostIconUrl,
  type ExtensionRightRailViewEntry
} from '../../extensions/contribution-registry'
import {
  type ExtensionRightContainerTarget
} from '../../extensions/ExtensionWorkbenchSurfaces'
import {
  BUILTIN_RIGHT_PANEL_IDS,
  type RightPanelMode
} from '../../extensions/contribution-ids'
import { boundedPlainText } from '../../extensions/safe-text'
import { useRemoteMobileLayout } from '../../lib/remote-mobile'
import { useMobilePairings } from '../remote/mobile-pairing-store'
import { switchRemoteSurface } from '../../mobile/use-remote-surface'
import { TopbarMoreMenu } from './TopbarMoreMenu'
import { CollaborationIcon } from '../workers/CollaborationIcon'
import { useDialogFocus } from '../use-dialog-focus'
import { contextMenuPoint, contextMenuPointBelow, KunContextMenu, type KunContextMenuEntry, type KunContextMenuPoint } from '../context-menu/KunContextMenu'

export type { RightPanelMode } from '../../extensions/contribution-ids'

type Props = {
  rightPanelMode: RightPanelMode
  onToggleRightPanelMode: (mode: Exclude<RightPanelMode, null>) => void
  /** 'rail' renders the desktop icon column; 'sheet' renders a mobile bottom sheet. */
  presentation?: 'rail' | 'sheet'
  sheetOpen?: boolean
  onCloseSheet?: () => void
  planPanelEnabled?: boolean
  canvasEnabled?: boolean
  graphEnabled?: boolean
  /** Thread binds a task workspace → offer the review tab. */
  reviewEnabled?: boolean
  /** Collaboration is available by default, independently of live worker activity. */
  workersEnabled?: boolean
  /** Background children are executing right now. */
  workersRunning?: boolean
  /** Background children that still need runtime or user action. */
  workersUnfinished?: number
  sideChatRunningCount?: number
  sideChatOpen?: boolean
  sideChatEnabled?: boolean
  /** @deprecated Agent Perspective moved to the center trajectory view. */
  agentPerspectiveEnabled?: boolean
  fileTreeOpen?: boolean
  fileTreeEnabled?: boolean
  onToggleFileTree?: () => void
  onOpenSideChat?: () => void
  extensionItems?: readonly ExtensionRightRailViewEntry[]
  extensionContainers?: readonly ExtensionRightContainerTarget[]
  onSelectExtension?: (entry: ExtensionRightRailViewEntry) => void
}

type RailEntry = {
  key: string
  label: string
  icon: LucideIcon
  active: boolean
  disabled?: boolean
  running?: boolean
  /** Optional rail counter shown as a small pill; never used for unread mail. */
  badge?: number
  /** Neutral in-progress count, e.g. unfinished background tasks. */
  count?: number
  onClick: () => void
}

type WorkbenchTopActionsProps = {
  availableWidth?: number
  terminalOpen?: boolean
  onToggleTerminal?: () => void
  rightWorkspaceExpanded?: boolean
  onToggleRightWorkspace?: () => void
  onOpenCommandPalette?: () => void
  /** Remote-mobile only: opens the right rail as a bottom sheet. */
  onOpenMobileRail?: () => void
}

const TOPBAR_ICON_CLASS = 'h-4 w-4'
const SIDE_RAIL_BUTTON_ACTIVE = 'border-transparent bg-ds-hover text-ds-ink'
const SIDE_RAIL_BUTTON_IDLE = 'border-transparent bg-transparent text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
const TOPBAR_ACTION_BUTTON_BASE =
  'ds-topbar-action-button inline-flex h-8 w-8 items-center justify-center rounded-[var(--ds-radius-control)] border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30'

function topbarActionButtonClass(active: boolean, extra?: string): string {
  return `${TOPBAR_ACTION_BUTTON_BASE} ${active ? SIDE_RAIL_BUTTON_ACTIVE : SIDE_RAIL_BUTTON_IDLE}${extra ? ` ${extra}` : ''}`
}

export function WorkbenchTopActions({
  availableWidth = Infinity,
  terminalOpen = false,
  onToggleTerminal,
  rightWorkspaceExpanded = false,
  onToggleRightWorkspace,
  onOpenCommandPalette,
  onOpenMobileRail
}: WorkbenchTopActionsProps): ReactElement {
  const { t } = useTranslation(['common', 'settings'])
  const terminalTooltip = useTerminalButtonTooltip(t('rightPanelTerminal'), terminalOpen)
  const remoteMobile = useRemoteMobileLayout()
  const compact = availableWidth < 640
  const narrow = availableWidth < 480
  const [editors, setEditors] = useState<EditorInfo[]>([])
  const [selectedEditorId, setSelectedEditorId] = useState(() => readPreferredEditorId() ?? '')
  const [editorMenuOpen, setEditorMenuOpen] = useState(false)
  const [editorPoint, setEditorPoint] = useState<KunContextMenuPoint | null>(null)
  const [failedIconIds, setFailedIconIds] = useState<Set<string>>(() => new Set())
  const [restartingKunServe, setRestartingKunServe] = useState(false)
  const [restartKunServeError, setRestartKunServeError] = useState('')
  const restartKunServeAvailable =
    typeof window !== 'undefined' && typeof window.kunGui?.restartKunServe === 'function'
  const editorMenuRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const selectedEditor = useMemo(
    () => editors.find((editor) => editor.id === selectedEditorId) ?? editors[0],
    [editors, selectedEditorId]
  )
  const editorButtonTitle = selectedEditor
    ? t('editorPickerTitleWithEditor', { editor: selectedEditor.label })
    : t('editorPickerTitle')

  useEffect(() => {
    let cancelled = false
    if (typeof window.kunGui?.listEditors !== 'function') return

    void window.kunGui.listEditors()
      .then((result) => {
        if (cancelled) return
        const available = result.editors.filter((editor) => editor.available)
        const stored = readPreferredEditorId()
        const nextId =
          stored && available.some((editor) => editor.id === stored)
            ? stored
            : result.defaultEditorId
        setEditors(available)
        setSelectedEditorId(nextId)
        writePreferredEditorId(nextId)
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!editorMenuOpen) return
    if (compact) {
      setEditorMenuOpen(false)
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && editorMenuRef.current?.contains(target)) return
      setEditorMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [editorMenuOpen, compact])

  const chooseEditor = (editor: EditorInfo): void => {
    setSelectedEditorId(editor.id)
    writePreferredEditorId(editor.id)
    setEditorMenuOpen(false)
  }

  const markEditorIconFailed = (editorId: string): void => {
    setFailedIconIds((prev) => {
      if (prev.has(editorId)) return prev
      const next = new Set(prev)
      next.add(editorId)
      return next
    })
  }

  const renderEditorIcon = (editor: EditorInfo | null | undefined, className: string): ReactElement => {
    const Icon =
      editor?.kind === 'terminal' ? Terminal : editor?.kind === 'viewer' ? FolderOpen : Code2

    if (editor?.iconDataUrl && !failedIconIds.has(editor.id)) {
      return (
        <img
          src={editor.iconDataUrl}
          alt=""
          aria-hidden="true"
          className={`${className} shrink-0 rounded-[4px] object-contain`}
          onError={() => markEditorIconFailed(editor.id)}
        />
      )
    }

    return <Icon className={`${className} shrink-0`} strokeWidth={1.8} />
  }

  const restartKunServe = async (): Promise<void> => {
    if (restartingKunServe || !restartKunServeAvailable) return
    setRestartKunServeError('')
    setRestartingKunServe(true)
    try {
      const result = await window.kunGui.restartKunServe()
      if (result.error) setRestartKunServeError(result.error)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setRestartKunServeError(message)
      if (typeof window.kunGui?.logError === 'function') {
        await window.kunGui.logError('runtime-restart-serve', 'Top bar Kun service restart failed', { message })
      }
    } finally {
      setRestartingKunServe(false)
    }
  }

  const overflow: KunContextMenuEntry[] = []
  if (compact && onOpenCommandPalette) {
    overflow.push({ id: 'palette', label: t('paletteOpenTooltip'), icon: <Search />, onSelect: onOpenCommandPalette })
  }
  if (compact && !remoteMobile) {
    overflow.push({
      id: 'editor', label: editorButtonTitle, icon: <Code2 />, disabled: !editors.length,
      onSelect: () => {
        if (actionsRef.current) setEditorPoint(contextMenuPointBelow(actionsRef.current))
      }
    })
  }
  if (narrow && onToggleTerminal) {
    overflow.push({ id: 'terminal', label: t('rightPanelTerminal'), icon: <Terminal />, current: terminalOpen, onSelect: onToggleTerminal })
  }

  return (
    <div ref={actionsRef} className="ds-workbench-top-actions ds-no-drag relative flex shrink-0 items-center gap-1.5">
      {onOpenCommandPalette && !compact ? (
        <button
          type="button"
          onClick={onOpenCommandPalette}
          className={topbarActionButtonClass(false)}
          data-tooltip={t('paletteOpenTooltip')}
          aria-label={t('paletteOpenTooltip')}
        >
          <Search className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
        </button>
      ) : null}

      {/* Host-side affordances (editor picker, runtime restart) are dropped on
          Remote mobile — they operate on the desktop host and crowd the bar. */}
      {!remoteMobile && !compact ? (
      <div ref={editorMenuRef} className="relative">
        <button
          type="button"
          onClick={() => setEditorMenuOpen((value) => !value)}
          className={topbarActionButtonClass(false)}
          data-tooltip={editorButtonTitle}
          aria-label={t('editorPickerTitle')}
          aria-expanded={editorMenuOpen}
        >
          {renderEditorIcon(selectedEditor, 'h-4 w-4')}
        </button>

        {editorMenuOpen ? (
          <div className="ds-card-strong absolute right-0 top-full z-50 mt-2 w-64 overflow-hidden rounded-[var(--ds-radius-card)] border border-ds-border py-1.5 shadow-[var(--ds-shadow-overlay)]">
            <div className="border-b border-ds-border-muted px-3 pb-2 pt-1.5 text-[11px] font-semibold text-ds-faint">
              {t('editorPickerMenuTitle')}
            </div>
            {editors.map((editor) => {
              const active = editor.id === selectedEditor?.id
              return (
                <button
                  key={editor.id}
                  type="button"
                  onClick={() => chooseEditor(editor)}
                  className={`flex w-full items-center gap-3 px-3 py-2.5 text-left text-[14px] transition ${
                    active
                      ? 'bg-ds-hover text-ds-ink'
                      : 'text-ds-muted hover:bg-ds-hover/70 hover:text-ds-ink'
                  }`}
                >
                  {renderEditorIcon(editor, 'h-4 w-4')}
                  <span className="min-w-0 flex-1 truncate">{editor.label}</span>
                  {editor.supportsLine ? (
                    <span className="shrink-0 rounded-md bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                      {t('editorLineBadge')}
                    </span>
                  ) : null}
                  {active ? <Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} /> : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
      ) : null}

      {compact && editorPoint && (
        <KunContextMenu
          point={editorPoint}
          label={t('editorPickerMenuTitle')}
          onDismiss={() => setEditorPoint(null)}
          entries={editors.map((editor) => ({
            id: editor.id, label: editor.label, current: editor.id === selectedEditor?.id,
            icon: renderEditorIcon(editor, 'h-4 w-4'), onSelect: () => chooseEditor(editor)
          }))}
        />
      )}
      {onToggleTerminal && !narrow ? (
        <button
          type="button"
          onClick={onToggleTerminal}
          className={topbarActionButtonClass(terminalOpen, 'relative')}
          data-tooltip={terminalTooltip}
          aria-label={t('rightPanelTerminal')}
          aria-pressed={terminalOpen}
        >
          <Terminal className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
          <TerminalAttentionBadge dockOpen={terminalOpen} />
        </button>
      ) : null}

      {/* A single tool picker replaces both the side rail and its toggle on phones. */}
      {onToggleRightWorkspace && !onOpenMobileRail ? (
        <button
          type="button"
          onClick={onToggleRightWorkspace}
          className={topbarActionButtonClass(rightWorkspaceExpanded)}
          data-tooltip={t('rightPanelWorkspaceToggle')}
          aria-label={t('rightPanelWorkspaceToggle')}
          aria-pressed={rightWorkspaceExpanded}
        >
          <PanelRight className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
        </button>
      ) : null}

      <TopbarMoreMenu
        vertical={Boolean(onOpenMobileRail)}
        overflow={overflow}
        restart={remoteMobile ? undefined : {
          available: restartKunServeAvailable,
          restarting: restartingKunServe,
          error: restartKunServeError,
          onRestart: () => void restartKunServe()
        }}
      />

      {onOpenMobileRail ? (
        <button
          type="button"
          onClick={onOpenMobileRail}
          className={topbarActionButtonClass(false)}
          data-tooltip={t('rightPanelMore')}
          aria-label={t('rightPanelMore')}
          aria-haspopup="dialog"
        >
          <PanelRight className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
        </button>
      ) : null}
      {!onOpenMobileRail && !remoteMobile ? <RailReopenButton /> : null}
    </div>
  )
}

const MORE_RAIL_PANELS = new Set<string>([
  BUILTIN_RIGHT_PANEL_IDS.simulator,
  BUILTIN_RIGHT_PANEL_IDS.subagents,
  BUILTIN_RIGHT_PANEL_IDS.board,
  BUILTIN_RIGHT_PANEL_IDS.graph,
  BUILTIN_RIGHT_PANEL_IDS.canvas
])
const MORE_MENU_WIDTH = 192

function RailMoreMenu({ entries }: { entries: RailEntry[] }): ReactElement {
  const { t } = useTranslation('common')
  const [point, setPoint] = useState<KunContextMenuPoint | null>(null)
  const label = t('rightPanelMore')
  const active = entries.find((entry) => entry.active)

  return (
    <>
      <button
        type="button"
        className={sideRailButtonClass(Boolean(active || point), point ? 'before:hidden after:hidden' : '')}
        data-rail-entry="more"
        data-tooltip={active ? `${label} · ${active.label}` : label}
        aria-label={label}
        aria-description={active?.label}
        aria-haspopup="menu"
        aria-expanded={point !== null}
        onPointerDown={(event) => {
          // Let the click toggle the menu instead of dismissing it on pointerdown and reopening it.
          if (point) event.stopPropagation()
        }}
        onClick={(event) => {
          if (point) return setPoint(null)
          const button = event.currentTarget
          button.focus({ preventScroll: true })
          const rect = button.getBoundingClientRect()
          const { x, y } = contextMenuPoint({ clientX: rect.left, clientY: rect.top })
          setPoint({ x: x - MORE_MENU_WIDTH - 8, y })
        }}
      >
        <Ellipsis className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
      </button>
      {point ? (
        <KunContextMenu
          point={point}
          width={MORE_MENU_WIDTH}
          label={label}
          onDismiss={() => setPoint(null)}
          entries={entries.map(({ key, label, icon: Icon, active, disabled, onClick }) => ({
            id: key, label, icon: <Icon strokeWidth={1.75} />, current: active, disabled, onSelect: onClick
          }))}
        />
      ) : null}
    </>
  )
}

export function WorkbenchSideRail({
  rightPanelMode,
  onToggleRightPanelMode,
  presentation = 'rail',
  sheetOpen = false,
  onCloseSheet,
  planPanelEnabled = false,
  canvasEnabled = false,
  graphEnabled = false,
  workersEnabled = true,
  workersRunning = false,
  workersUnfinished = 0,
  sideChatRunningCount = 0,
  sideChatOpen = false,
  sideChatEnabled = true,
  fileTreeOpen = false,
  fileTreeEnabled = true,
  onToggleFileTree,
  onOpenSideChat,
  extensionItems = [],
  extensionContainers = [],
  onSelectExtension
}: Props): ReactElement | null {
  const { t } = useTranslation(['common', 'settings'])
  const railCollapsed = useRailCollapseStore((state) => state.collapsed)
  // The Remote panel configures this host; hide the entry inside Remote clients.
  const isRemoteWeb = typeof window !== 'undefined' && window.kunGui?.isRemoteWeb === true
  const pairings = useMobilePairings().length
  const panel = (mode: Exclude<RightPanelMode, null>, label: string, icon: LucideIcon): RailEntry => ({
    key: mode, label, icon, active: rightPanelMode === mode, onClick: () => onToggleRightPanelMode(mode)
  })
  // Workspace tools first, collaboration next, tools and status pinned to the bottom.
  const groups: RailEntry[][] = [[
    ...(onToggleFileTree ? [{ key: 'files', label: t('rightPanelFiles'), icon: Folders, active: fileTreeOpen,
      disabled: !fileTreeEnabled, onClick: onToggleFileTree }] : []),
    panel(BUILTIN_RIGHT_PANEL_IDS.changes, t('rightPanelChanges'), FileEdit),
    ...(planPanelEnabled ? [panel(BUILTIN_RIGHT_PANEL_IDS.plan, t('rightPanelPlan'), ClipboardList)] : []),
    panel(BUILTIN_RIGHT_PANEL_IDS.browser, t('rightPanelBrowser'), Globe2),
    ...(!isRemoteWeb && typeof window !== 'undefined' && window.kunGui?.localSimulator
      ? [panel(BUILTIN_RIGHT_PANEL_IDS.simulator, t('rightPanelSimulator'), Smartphone)] : [])
  ], [
    ...(onOpenSideChat ? [{ key: 'side-chat', label: t('sidePanelOpen'), icon: MessageCircleMore, active: sideChatOpen,
      disabled: !sideChatEnabled, onClick: onOpenSideChat, running: sideChatRunningCount > 0 }] : []),
    panel(BUILTIN_RIGHT_PANEL_IDS.subagents, t('rightPanelSubagents'), SubagentIcon),
    ...(workersEnabled ? [{
      ...panel(
        BUILTIN_RIGHT_PANEL_IDS.workers,
        workersUnfinished > 0
          ? t('backgroundTaskWorkersRailLabel', { value: workersUnfinished })
          : t('rightPanelWorkers', { defaultValue: 'Workers' }),
        CollaborationIcon
      ),
      running: workersRunning,
      ...(workersUnfinished > 0 ? { count: workersUnfinished } : {})
    }] : []),
    panel(BUILTIN_RIGHT_PANEL_IDS.board, t('rightPanelBoard', { defaultValue: 'Tasks' }), Columns3),
    ...(graphEnabled ? [panel(BUILTIN_RIGHT_PANEL_IDS.graph, t('rightPanelGraph', { defaultValue: 'Graph' }), GitBranch)] : []),
    ...(canvasEnabled ? [panel(BUILTIN_RIGHT_PANEL_IDS.canvas, t('rightPanelWhiteboard'), Shapes)] : [])
  ], [
    panel(BUILTIN_RIGHT_PANEL_IDS.mcpSkills, t('rightPanelMcpSkills'), Blocks),
    ...(orcaAvailable() ? [panel(BUILTIN_RIGHT_PANEL_IDS.orca, t('plugins'), Puzzle)] : []),
    panel(BUILTIN_RIGHT_PANEL_IDS.providerQuotas, t('rightPanelProviderQuotas'), Gauge),
    ...(isRemoteWeb ? [panel(BUILTIN_RIGHT_PANEL_IDS.wardrobe, t('rightPanelWardrobe'), Shirt)] : []),
    ...(isRemoteWeb ? [] : [{ ...panel(BUILTIN_RIGHT_PANEL_IDS.remote, t('rightPanelRemote'), Radio), badge: pairings }])
  ]]

  const sheetDialog = useDialogFocus(onCloseSheet, presentation === 'sheet' && sheetOpen)
  if (presentation === 'sheet') {
    if (!sheetOpen) return null
    const pick = (action: () => void): void => {
      action()
      onCloseSheet?.()
    }
    const rowClass =
      'flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-45'
    const rowIconClass = 'h-5 w-5 shrink-0 text-ds-muted'
    const extensionEntries = [
      ...extensionContainers.map(({ container, target }) => ({ kind: 'container' as const, container, target })),
      ...extensionItems
        .filter((item) => !extensionContainers.some(({ target }) => target.id === item.id))
        .map((item) => ({ kind: 'item' as const, item }))
    ]
    return (
      <div {...sheetDialog} className="ds-no-drag fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label={t('sidebarTools')}>
        <button
          type="button"
          className="absolute inset-0 bg-black/45"
          onClick={() => onCloseSheet?.()}
          aria-label={t('close')}
        />
        <div className="ds-sidebar-surface absolute inset-x-0 bottom-0 max-h-[70vh] overflow-y-auto rounded-t-2xl border-t border-ds-border-muted px-3 pb-[calc(12px+env(safe-area-inset-bottom,0px))] pt-2 shadow-2xl">
          <div className="mx-auto mb-1 h-1 w-9 rounded-full bg-ds-border-strong" aria-hidden />
          {groups.map((group, index) => (
            <div key={index} className={index > 0 ? 'mt-1 border-t border-ds-border-muted pt-1' : undefined}>
              {group.map((entry) => {
                const Icon = entry.icon
                return (
                  <button
                    key={entry.key}
                    type="button"
                    onClick={() => pick(entry.onClick)}
                    disabled={entry.disabled}
                    className={rowClass}
                    aria-pressed={entry.active}
                  >
                    <Icon className={rowIconClass} strokeWidth={1.75} />
                    <span className="flex-1">{entry.label}</span>
                    {entry.running ? <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden /> : null}
                    {entry.active ? <Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} /> : null}
                  </button>
                )
              })}
            </div>
          ))}
          {isRemoteWeb ? (
            <button
              type="button"
              onClick={() => pick(() => switchRemoteSurface('mobile'))}
              className={rowClass}
            >
              <Smartphone className={rowIconClass} strokeWidth={1.75} />
              <span className="flex-1">{t('mobileUseMobileLayout')}</span>
            </button>
          ) : null}
          {extensionEntries.length > 0 ? (
            <div className="mt-1 border-t border-ds-border-muted pt-1">
              {extensionEntries.map((entry) => {
                const target = entry.kind === 'container' ? entry.target : entry.item
                const owner = entry.kind === 'container' ? entry.container.owner : entry.item.owner
                const ownerId = owner.kind === 'extension' ? owner.extensionId : null
                const icon = entry.kind === 'container' ? entry.container.payload.icon : entry.item.payload.icon
                const title = boundedPlainText(
                  entry.kind === 'container' ? entry.container.payload.title : entry.item.payload.title,
                  128
                )
                const label = target.workspaceTrusted ? title : t('extensionRailAuthorize', { title })
                const active = rightPanelMode === target.id
                return (
                  <button
                    key={target.id}
                    type="button"
                    onClick={() => pick(() => onSelectExtension
                      ? onSelectExtension(target)
                      : onToggleRightPanelMode(target.id as Exclude<RightPanelMode, null>))}
                    className={rowClass}
                    aria-pressed={active}
                  >
                    {icon && ownerId ? (
                      <img src={extensionHostIconUrl(ownerId, icon)} alt="" aria-hidden className={rowIconClass} />
                    ) : (
                      <Puzzle className={rowIconClass} strokeWidth={1.75} />
                    )}
                    <span className="flex-1">{label}</span>
                    {!target.workspaceTrusted ? (
                      <LockKeyhole className="h-3.5 w-3.5 shrink-0 text-amber-500" strokeWidth={2} />
                    ) : null}
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  if (railCollapsed) return null

  // Only condense the desktop rail. The mobile sheet already lists every available panel by name.
  const moreEntries = groups.flat().filter((entry) => MORE_RAIL_PANELS.has(entry.key))
  return (
    <WorkbenchSideRailSurface className="code-side-rail">
      <WorkbenchSideRailTop>
        <RailCollapseButton />
      </WorkbenchSideRailTop>
      <WorkbenchSideRailDivider />
      {groups.map((group, index) => (
        <Fragment key={index}>
          {index === 2 ? <span className="flex-1" aria-hidden="true" /> : null}
          {index > 0 && group.length > 0 ? <WorkbenchSideRailDivider /> : null}
          {group.filter((entry) => !MORE_RAIL_PANELS.has(entry.key)).map((entry) => {
            const Icon = entry.icon
            return (
              <button
                key={entry.key}
                type="button"
                onClick={entry.onClick}
                disabled={entry.disabled}
                className={sideRailButtonClass(entry.active, 'relative disabled:cursor-not-allowed disabled:opacity-45')}
                data-tooltip={entry.label}
                data-rail-entry={entry.key}
                aria-label={entry.label}
                aria-pressed={entry.active}
              >
                <Icon className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
                {entry.running ? (
                  <span className="absolute bottom-1 left-1 h-[7px] w-[7px] animate-pulse rounded-full bg-emerald-500 shadow-[0_0_0_2px_var(--ds-sidebar-surface-bg,#fff)] motion-reduce:animate-none" />
                ) : null}
                {entry.count ? <span className="ds-rail-count absolute bottom-0 right-0 grid h-[14px] min-w-[14px] place-items-center rounded-full bg-accent px-[3px] text-[9.5px] font-bold leading-none text-white shadow-[0_0_0_2px_var(--ds-sidebar-surface-bg,#fff)]" data-rail-count={entry.count}>{entry.count > 9 ? '9+' : entry.count}</span> : null}
                {entry.badge ? <span className="ds-rail-badge absolute right-0.5 top-0.5 grid h-[14px] min-w-[14px] place-items-center rounded-full bg-[var(--ds-danger,#d14343)] px-[3px] text-[9.5px] font-bold leading-none text-white shadow-[0_0_0_2px_var(--ds-sidebar-surface-bg,#fff)]" data-rail-badge={entry.badge}>{entry.badge > 9 ? '9+' : entry.badge}</span> : null}
              </button>
            )
          })}
          {index === 1 && moreEntries.length > 0 ? <RailMoreMenu entries={moreEntries} /> : null}
          {index === 2 ? <SystemResourcesButton /> : null}
        </Fragment>
      ))}

      {extensionContainers.length > 0 || extensionItems.length > 0 ? (
        <div className="ds-extension-side-rail-group flex shrink-0 flex-col items-center gap-1">
          {extensionContainers.map(({ container, target }) => {
            if (container.owner.kind !== 'extension') return null
            const active = rightPanelMode === target.id
            const icon = container.payload.icon
            const title = boundedPlainText(container.payload.title, 128)
            const label = target.workspaceTrusted
              ? title
              : t('extensionRailAuthorize', { title })
            return (
              <button
                key={container.id}
                type="button"
                onClick={() => onSelectExtension
                  ? onSelectExtension(target)
                  : onToggleRightPanelMode(target.id as Exclude<RightPanelMode, null>)}
                className={sideRailButtonClass(active, 'relative')}
                data-tooltip={label}
                aria-label={label}
                aria-pressed={active}
                data-contribution-id={container.id}
                data-extension-trusted={String(target.workspaceTrusted)}
              >
                {icon ? (
                  <img
                    src={extensionHostIconUrl(container.owner.extensionId, icon)}
                    alt=""
                    aria-hidden="true"
                    className={TOPBAR_ICON_CLASS}
                  />
                ) : (
                  <Puzzle className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
                )}
                {!target.workspaceTrusted ? (
                  <span className="absolute -bottom-1 -left-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm" aria-hidden>
                    <LockKeyhole className="h-2.5 w-2.5" strokeWidth={2.25} />
                  </span>
                ) : null}
              </button>
            )
          })}

          {extensionItems.map((item) => {
            if (item.owner.kind !== 'extension') return null
            if (extensionContainers.some(({ target }) => target.id === item.id)) return null
            const active = rightPanelMode === item.id
            const icon = item.payload.icon
            const title = boundedPlainText(item.payload.title, 128)
            const label = item.workspaceTrusted
              ? title
              : t('extensionRailAuthorize', { title })
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectExtension
                  ? onSelectExtension(item)
                  : onToggleRightPanelMode(item.id as Exclude<RightPanelMode, null>)}
                className={sideRailButtonClass(active, 'relative')}
                data-tooltip={label}
                aria-label={label}
                aria-pressed={active}
                data-contribution-id={item.id}
                data-extension-trusted={String(item.workspaceTrusted)}
              >
                {icon ? (
                  <img
                    src={extensionHostIconUrl(item.owner.extensionId, icon)}
                    alt=""
                    aria-hidden="true"
                    className={TOPBAR_ICON_CLASS}
                  />
                ) : (
                  <Puzzle className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
                )}
                {!item.workspaceTrusted ? (
                  <span className="absolute -bottom-1 -left-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm" aria-hidden>
                    <LockKeyhole className="h-2.5 w-2.5" strokeWidth={2.25} />
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}

      {isRemoteWeb ? (
        <button
          type="button"
          onClick={() => switchRemoteSurface('mobile')}
          className={sideRailButtonClass(false)}
          data-tooltip={t('mobileUseMobileLayout')}
          aria-label={t('mobileUseMobileLayout')}
        >
          <Smartphone className={TOPBAR_ICON_CLASS} strokeWidth={1.75} />
        </button>
      ) : null}
    </WorkbenchSideRailSurface>
  )
}
