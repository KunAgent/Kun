import { lazy, Suspense, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Ellipsis, EllipsisVertical, Loader2, SquareTerminal } from 'lucide-react'
import {
  KubaiBot as Bot,
  KubaiDownload as Download,
  KubaiEye as Eye,
  KubaiRefresh as RefreshCw,
  KubaiSliders as Sliders
} from '../icons/kubai-main-icons'
import { useChatStore } from '../../store/chat-store'
import { useCodexReferenceEnabled } from '../../history-reference/use-codex-reference-enabled'
import { contextMenuPoint, KunContextMenu, type KunContextMenuEntry, type KunContextMenuPoint } from '../context-menu/KunContextMenu'
import { SessionExportMenu } from '../SessionExportMenu'
import { openSessionWatch, watchAvailable } from '../rooms/session-watch'
import { sendThreadToBot, watchThreadWithBot } from '../rooms/workbench-bridge-actions'
import { HEADER_ICON_BUTTON_CLASS, HEADER_ICON_CLASS, HEADER_ICON_STROKE } from '../workbench/header-action-button'

const TaskSettingsDrawer = lazy(() => import('../workbench/TaskSettingsDrawer').then((module) => ({ default: module.TaskSettingsDrawer })))
const AgentHistoryDialog = lazy(() => import('../../history-reference/AgentHistoryDialog').then(module => ({ default: module.AgentHistoryDialog })))
const CodexReferenceDialog = lazy(() => import('../../history-reference/CodexReferenceDialog').then(module => ({ default: module.CodexReferenceDialog })))
const MENU_WIDTH = 232

export type TopbarRestartAction = {
  available: boolean
  restarting: boolean
  error: string
  onRestart: () => void
}

/** Occasional top-bar actions, by name, behind one button. */
export function TopbarMoreMenu({ restart, vertical = false, overflow = [] }: {
  overflow?: KunContextMenuEntry[]
  /** Omitted on Remote clients, which cannot restart the desktop host. */
  restart?: TopbarRestartAction
  /** Tells this menu apart from the mobile rail's own horizontal "…" button. */
  vertical?: boolean
}): ReactElement | null {
  const { t } = useTranslation(['common', 'settings'])
  const thread = useChatStore((state) => state.threads.find((item) => item.id === state.activeThreadId))
  const route = useChatStore((state) => state.route)
  const busy = useChatStore((state) => state.busy)
  const blocks = useChatStore((state) => state.blocks)
  const currentTurnId = useChatStore((state) => state.currentTurnId)
  const currentTurnUserId = useChatStore((state) => state.currentTurnUserId)
  const [point, setPoint] = useState<KunContextMenuPoint | null>(null)
  const [settingsThreadId, setSettingsThreadId] = useState<string | null>(null)
  const [exportRequest, setExportRequest] = useState(0)
  const [history, setHistory] = useState<'handoff' | 'references' | null>(null)
  const referencesEnabled = useCodexReferenceEnabled()
  const workspace = useChatStore(state => state.workspaceRoot)
  const localChat = route === 'chat' && typeof window !== 'undefined' && window.kunGui?.isRemoteWeb !== true &&
    typeof window.kunGui?.runtimeRequest === 'function'
  if (!thread && !restart && !overflow.length) return null
  const openCreated = (id: string): void => {
    setHistory(null)
    const chat = useChatStore.getState()
    if (chat.workspaceRoot === workspace && chat.activeThreadId !== id) void chat.selectThread(id)
  }

  const icon = (Icon: typeof Bot): ReactElement => <Icon strokeWidth={HEADER_ICON_STROKE} />
  const entries: KunContextMenuEntry[] = [...overflow]
  if (overflow.length && (thread || localChat)) entries.push('separator')
  if (thread) {
    if (busy) {
      entries.push({ id: 'watch', label: t('roomsWorkbenchWatchSession'), icon: icon(Eye), onSelect: () => void watchThreadWithBot(thread) })
    }
    if (watchAvailable() && route === 'chat') {
      entries.push({ id: 'session-watch', label: t('watch.delegate'), icon: icon(Bot), onSelect: () => openSessionWatch({ threadId: thread.id }) })
    }
    entries.push({ id: 'send-to-bot', label: t('roomsWorkbenchSendToBot'), icon: icon(Bot), onSelect: () => void sendThreadToBot(thread) })
    if (route === 'chat' || route === 'ade') {
      entries.push({ id: 'task-settings', label: t('taskSettings.title'), icon: icon(Sliders), onSelect: () => setSettingsThreadId(thread.id) })
    }
  }
  if (localChat) entries.push({ id: 'cli-handoff', label: t('agentHistoryMenu'), icon: <SquareTerminal strokeWidth={HEADER_ICON_STROKE} />,
    onSelect: () => setHistory('handoff') })
  if (thread) entries.push({ id: 'export', label: t('conversationExport'), icon: icon(Download), onSelect: () => setExportRequest((value) => value + 1) })
  if (restart) {
    entries.push('separator', {
      id: 'restart-runtime',
      label: t(restart.restarting ? 'restartKunServeRestarting' : 'restartKunServe'),
      title: restart.error || t('restartKunServeTooltip'),
      icon: icon(RefreshCw),
      disabled: restart.restarting || !restart.available,
      onSelect: restart.onRestart
    })
  }

  const label = restart?.restarting ? t('restartKunServeRestarting') : t('topbarMore')
  const Glyph = restart?.restarting ? Loader2 : vertical ? EllipsisVertical : Ellipsis
  return (
    <div className="relative flex shrink-0 items-center">
      {thread ? (
        <SessionExportMenu
          openRequest={exportRequest}
          title={thread.title}
          blocks={blocks}
          busy={busy}
          currentTurnId={currentTurnId}
          currentTurnUserId={currentTurnUserId}
        />
      ) : null}
      <button
        type="button"
        className={`ds-no-drag relative ${HEADER_ICON_BUTTON_CLASS}`}
        data-tooltip={restart?.error || label}
        data-tooltip-wrap={restart?.error ? 'true' : undefined}
        aria-label={label}
        aria-description={restart?.error || undefined}
        aria-haspopup="menu"
        aria-expanded={point !== null}
        onPointerDown={(event) => {
          // Let the click toggle the menu instead of dismissing and reopening it.
          if (point) event.stopPropagation()
        }}
        onClick={(event) => {
          if (point) return setPoint(null)
          const button = event.currentTarget
          button.focus({ preventScroll: true })
          const rect = button.getBoundingClientRect()
          const { x, y } = contextMenuPoint({ clientX: rect.right, clientY: rect.bottom })
          setPoint({ x: x - MENU_WIDTH, y: y + 6 })
        }}
      >
        <Glyph className={`${HEADER_ICON_CLASS}${restart?.restarting ? ' animate-spin' : ''}`} strokeWidth={HEADER_ICON_STROKE} />
        {restart?.error ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden="true" /> : null}
      </button>
      {point ? <KunContextMenu point={point} width={MENU_WIDTH} label={label} entries={entries} onDismiss={() => setPoint(null)} /> : null}
      {localChat && history && <Suspense fallback={null}>
        {history === 'handoff' ? (
          <AgentHistoryDialog workspace={workspace} threadId={thread?.id ?? null} startCurrent
            onClose={() => setHistory(null)} onCreated={openCreated}
            onReferences={referencesEnabled ? () => setHistory('references') : undefined} />
        ) : (
          <CodexReferenceDialog key={workspace} workspaceRoot={workspace}
            onClose={() => setHistory(null)} onCreated={openCreated} />
        )}
      </Suspense>}
      {thread && settingsThreadId === thread.id ? (
        <Suspense fallback={null}><TaskSettingsDrawer thread={thread} onClose={() => setSettingsThreadId(null)} /></Suspense>
      ) : null}
    </div>
  )
}
