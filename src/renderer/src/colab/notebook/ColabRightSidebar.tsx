import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Braces,
  ExternalLink,
  Folder,
  Gauge,
  History,
  Network,
  PanelRightClose,
  RefreshCw,
  Sparkles,
  SquarePen
} from 'lucide-react'
import {
  WorkbenchSideRailDivider,
  WorkbenchSideRailSurface,
  sideRailButtonClass
} from '../../components/workbench/WorkbenchSideRail'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { useChatStore } from '../../store/chat-store'
import { useColabDismiss } from '../use-colab-dismiss'
import { ColabKunPane, type ColabKunChatHost, type ColabKunSessionControl } from './ColabKunPane'
import { ColabPortsTab } from './ColabPortsTab'
import { ColabFilesTab, ColabResourcesTab, ColabVariablesTab } from './ColabRuntimePane'
import { readColabKunThreadIds, rememberColabKunThread } from './colab-kun-threads'
import { useColabNotebookStore, type NotebookSidePanelTab } from './colab-notebook-store'
import { useColabPortForwardStore } from './colab-port-forward-store'
import type { ColabNotebookRuntime } from './use-colab-notebook-runtime'

const MIN_WIDTH = 296
const MAX_WIDTH = 520
const DEFAULT_WIDTH = 352
const RAIL_WIDTH = 56
const SIDEBAR_ID = 'colab-kun-sidebar'

const headerIconButton =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-40 disabled:hover:bg-transparent'

export function ColabRightSidebar({
  runtime,
  chat
}: {
  runtime: ColabNotebookRuntime
  chat?: ColabKunChatHost
}): ReactElement {
  const { t } = useTranslation('common')
  const open = useColabNotebookStore((s) => s.sidePanelOpen)
  const tab = useColabNotebookStore((s) => s.sidePanelTab)
  const variablesCount = useColabNotebookStore((s) => s.variables.length)
  const variablesLoading = useColabNotebookStore((s) => s.variablesLoading)
  const loadVariables = useColabNotebookStore((s) => s.loadVariables)
  const threads = useChatStore((s) => s.threads)
  const forwardsCount = useColabPortForwardStore(
    (s) =>
      s.forwards.filter(
        (item) => item.sessionId === runtime.session?.id && item.state !== 'failed'
      ).length
  )
  const setOpen = useColabNotebookStore((s) => s.setSidePanelOpen)
  const setTab = useColabNotebookStore((s) => s.setSidePanelTab)
  const [width, setWidth] = useState(DEFAULT_WIDTH)

  const [draftFresh, setDraftFresh] = useState(false)
  const [colabThreadIds, setColabThreadIds] = useState<string[]>(() => readColabKunThreadIds())
  const [historyOpen, setHistoryOpen] = useState(false)
  const historyRef = useRef<HTMLDivElement>(null)
  const closeHistory = useCallback(() => setHistoryOpen(false), [])
  const railButtons = useRef<Partial<Record<NotebookSidePanelTab, HTMLButtonElement>>>({})

  const workspaceThreads = useMemo(() => {
    const root = normalizeWorkspaceRoot(runtime.wsKey)
    const colabSet = new Set(colabThreadIds)
    const inWorkspace = threads.filter(
      (th) => !th.archived && (!root || normalizeWorkspaceRoot(th.workspace ?? '') === root)
    )
    return [
      ...inWorkspace.filter((th) => colabSet.has(th.id)),
      ...inWorkspace.filter((th) => !colabSet.has(th.id))
    ].slice(0, 20)
  }, [colabThreadIds, runtime.wsKey, threads])

  const activeThread = useMemo(() => {
    if (draftFresh || !chat?.activeThreadId || !colabThreadIds.includes(chat.activeThreadId)) return null
    const thread = threads.find((th) => th.id === chat.activeThreadId)
    if (!thread) return null
    const root = normalizeWorkspaceRoot(runtime.wsKey)
    return !root || normalizeWorkspaceRoot(thread.workspace ?? '') === root ? thread : null
  }, [chat?.activeThreadId, colabThreadIds, draftFresh, runtime.wsKey, threads])
  const effectiveThreadId = activeThread?.id ?? null

  const sessionControl = useMemo<ColabKunSessionControl>(
    () => ({
      draftFresh,
      setDraftFresh,
      colabThreadIds,
      setColabThreadIds,
      effectiveThreadId
    }),
    [colabThreadIds, draftFresh, effectiveThreadId]
  )

  function beginResize(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    event.preventDefault()
    const handle = event.currentTarget
    const { clientX: startX, pointerId } = event
    const startWidth = handle.parentElement?.getBoundingClientRect().width ?? width
    const stageWidth = handle.parentElement?.parentElement?.clientWidth
    // In a narrow stage, keep at least half the space next to the rail for the editor.
    const maxWidth = stageWidth === undefined
      ? MAX_WIDTH
      : Math.min(MAX_WIDTH, (stageWidth - RAIL_WIDTH) / 2)
    if (maxWidth <= MIN_WIDTH) return
    const move = (e: globalThis.PointerEvent): void => {
      if (e.pointerId === pointerId) {
        setWidth(Math.max(MIN_WIDTH, Math.min(maxWidth, startWidth + startX - e.clientX)))
      }
    }
    handle.setPointerCapture(pointerId)
    handle.addEventListener('pointermove', move)
    handle.addEventListener(
      'lostpointercapture',
      () => handle.removeEventListener('pointermove', move),
      { once: true }
    )
  }

  const openInCode = (): void => {
    const store = useChatStore.getState()
    store.setRoute('chat')
    if (effectiveThreadId) void store.selectThread(effectiveThreadId)
  }

  const usingJupyter = Boolean(
    runtime.activeSessionId &&
      runtime.jupyterSession &&
      runtime.activeSessionId === runtime.jupyterSession.id
  )
  const showPortsTab = !usingJupyter && Boolean(runtime.session || runtime.pending)
  const effectiveTab: NotebookSidePanelTab = tab === 'ports' && !showPortsTab ? 'resources' : tab

  const tools = {
    kun: { label: t('colabNb.kunToolLabel'), icon: Sparkles },
    variables: { label: t('colabNb.variablesTitle'), icon: Braces },
    files: { label: t('colabNb.tabFiles'), icon: Folder },
    resources: { label: t('colabNb.tabResources'), icon: Gauge },
    ports: { label: t('colabNb.tabPorts'), icon: Network }
  }
  const visibleTools: NotebookSidePanelTab[] = ['kun', 'variables', 'files', 'resources']
  if (showPortsTab) visibleTools.push('ports')
  const currentTool = tools[effectiveTab]
  const sessionId = runtime.activeSessionId
  const counts = { ports: forwardsCount, variables: sessionId ? variablesCount : 0 }
  const count = effectiveTab === 'ports' || effectiveTab === 'variables' ? counts[effectiveTab] : 0
  const CurrentIcon = currentTool.icon
  const historyVisible = open && effectiveTab === 'kun' && historyOpen
  useColabDismiss(historyVisible, closeHistory, historyRef)
  useEffect(() => {
    if (!open || effectiveTab !== 'kun') closeHistory()
  }, [open, effectiveTab, closeHistory])

  const collapse = (): void => {
    setOpen(false)
    railButtons.current[effectiveTab]?.focus({ preventScroll: true })
  }

  const details = (
    <aside
      id={SIDEBAR_ID}
      aria-labelledby={`${SIDEBAR_ID}-title`}
      hidden={!open}
      style={{ width, maxWidth: `calc((100% - ${RAIL_WIDTH}px) / 2)` }}
      data-colab-right-sidebar={effectiveTab}
      className={`ds-no-drag relative h-full min-h-0 min-w-0 shrink-0 flex-col border-l border-ds-border-muted bg-ds-card ${
        open ? 'flex' : 'hidden'
      }`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={beginResize}
        className="absolute -left-1 top-0 z-20 flex h-full w-2 touch-none cursor-col-resize items-center justify-center hover:bg-accent-tint/20 after:h-8 after:w-[3px] after:rounded-full after:bg-ds-border-strong"
      />
      <header
        data-colab-right-header
        className="flex h-12 shrink-0 items-center gap-2 border-b border-ds-border-muted pl-3.5 pr-2.5"
      >
        <CurrentIcon className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <h2 id={`${SIDEBAR_ID}-title`} className="min-w-0 truncate text-sm font-semibold text-ds-ink">
          {currentTool.label}
        </h2>
        {count > 0 ? (
          <span className="shrink-0 rounded-md bg-ds-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-muted">
            {count}
          </span>
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {effectiveTab === 'variables' && sessionId ? (
            <button
              type="button"
              disabled={variablesLoading}
              onClick={() => void loadVariables(sessionId)}
              title={t('colabNb.refresh')}
              aria-label={t('colabNb.refresh')}
              className={headerIconButton}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${variablesLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          ) : null}
          {effectiveTab === 'kun' ? (
            <>
              <div ref={historyRef} className="relative">
                <button
                  type="button"
                  data-colab-kun-history-trigger
                  disabled={workspaceThreads.length === 0}
                  aria-expanded={historyVisible}
                  onClick={() => setHistoryOpen((v) => !v)}
                  title={t('colabNb.kunHistory')}
                  aria-label={t('colabNb.kunHistory')}
                  className={headerIconButton}
                >
                  <History className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {historyVisible ? (
                  <div className="absolute right-0 top-full z-30 mt-1.5 max-h-64 w-56 max-w-[calc(100vw-5rem)] overflow-y-auto rounded-[10px] border border-ds-border bg-ds-card p-1 shadow-xl">
                    {workspaceThreads.map((th) => {
                      const isCurrent = !draftFresh && th.id === effectiveThreadId
                      return (
                        <button
                          key={th.id}
                          type="button"
                          onClick={() => {
                            setDraftFresh(false)
                            setHistoryOpen(false)
                            setColabThreadIds(rememberColabKunThread(th.id))
                            void useChatStore.getState().selectThread(th.id)
                          }}
                          className={`flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] ${
                            isCurrent
                              ? 'bg-accent-tint/10 font-semibold text-accent'
                              : 'text-ds-ink hover:bg-ds-hover'
                          }`}
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {th.title?.trim() || t('colabNb.kunNewSession')}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                data-colab-kun-new-session
                onClick={() => setDraftFresh(true)}
                title={t('colabNb.kunNewSession')}
                aria-label={t('colabNb.kunNewSession')}
                className={headerIconButton}
              >
                <SquarePen className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {effectiveThreadId ? (
                <button
                  type="button"
                  onClick={openInCode}
                  title={t('colabNb.kunOpenInCode')}
                  aria-label={t('colabNb.kunOpenInCode')}
                  className={headerIconButton}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </>
          ) : null}

          <button
            type="button"
            onClick={collapse}
            title={t('colabNb.hideSidePanel')}
            aria-label={t('colabNb.hideSidePanel')}
            aria-controls={SIDEBAR_ID}
            className={headerIconButton}
          >
            <PanelRightClose className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Keep the Kun session and composer mounted across tab switches and collapse. */}
      <div
        hidden={effectiveTab !== 'kun'}
        className={effectiveTab === 'kun' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
      >
        <ColabKunPane chat={chat} runtime={runtime} sessionControl={sessionControl} />
      </div>
      {open && effectiveTab === 'variables' ? <ColabVariablesTab runtime={runtime} /> : null}
      {open && effectiveTab === 'files' ? <ColabFilesTab runtime={runtime} /> : null}
      {open && effectiveTab === 'ports' && showPortsTab ? <ColabPortsTab runtime={runtime} /> : null}
      {open && effectiveTab === 'resources' ? <ColabResourcesTab runtime={runtime} /> : null}
    </aside>
  )

  return (
    <>
      <WorkbenchSideRailSurface
        role="group"
        aria-label={t('colabNb.notebookTools')}
        className="order-last"
        data-colab-tool-rail
      >
        {visibleTools.map((id) => {
          const { label, icon: Icon } = tools[id]
          const active = open && effectiveTab === id
          return (
            <div key={id} className="flex flex-col items-center">
              {id === 'ports' ? <WorkbenchSideRailDivider /> : null}
              <button
                ref={(button) => {
                  if (button) railButtons.current[id] = button
                  else delete railButtons.current[id]
                }}
                type="button"
                aria-label={label}
                aria-pressed={active}
                aria-controls={SIDEBAR_ID}
                data-tooltip={label}
                data-colab-rail-tool={id}
                className={sideRailButtonClass(active)}
                onClick={() => (active ? collapse() : setTab(id))}
              >
                <Icon aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </WorkbenchSideRailSurface>
      {details}
    </>
  )
}
