import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Maximize2, Minimize2, PanelRightClose, Shapes } from 'lucide-react'
import {
  useCanvasImageGenerationProgress,
  failedImageGenerationEntries,
  useImageGenerationProgressStore
} from '../../../design/canvas/canvas-image-generation-progress'
import { requestCodeCanvasPanelFocus } from '../../../lib/code-canvas-panel-event'
import {
  DesignDocumentCanvasSurface,
  type DesignDocumentCanvasSurfaceProps
} from './DesignDocumentCanvasSurface'
import { useChatStore } from '../../../store/chat-store'
import { resolveThreadWhiteboard } from '../../../design/thread-whiteboard'
import { activateThreadWhiteboard } from '../../../design/thread-whiteboard-runtime'
import { CANVAS_CHROME_PILL, canvasChromeButtonClass, useCanvasChromeCompact } from './chrome/canvas-chrome-primitives'
import { canvasDocumentKey } from '../../../design/canvas/canvas-persistence'
import { useCodeCanvasDesignSurface } from '../../../design/code-canvas-design-surface'
import { useDesignWorkspaceStore } from '../../../design/design-workspace-store'
import { normalizeDesignWorkspaceRoot } from '../../../design/design-workspace-lifecycle'
import { displayDrawingTitle } from '../../../design/design-drawing-title'
import {
  findDesignBoardArtifact,
  findDesignBoardArtifactById
} from '../../../design/design-board'
import {
  cloneDesignDocumentForFork,
  type PreparedDesignDocumentFork
} from '../../../design/design-document-fork'

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

type Props = Pick<
  DesignDocumentCanvasSurfaceProps,
  | 'busy'
  | 'onOpenAgentSettings'
  | 'onImplementDesign'
  | 'onScreenCreated'
  | 'onSvgCreated'
  | 'onUseElementAsContext'
> & {
  workspaceRoot: string
  activeThreadId: string | null
  /** Authoritative document binding, when the conversation has a locked target. */
  designDocumentId?: string
  /** Board within a multi-board Design document; completes the whiteboard host target. */
  boardArtifactId?: string
  /** Re-drive a failed image placeholder's original brief through the design sender. */
  onRequestImageRegenerate?: (prompt: string) => void
  /** Keeps a classified Design task on the full Design surface while its target hydrates. */
  designTaskActive?: boolean
  /** `docked` is the ordinary right-rail shell; `focused` is the stage-covering presentation. */
  presentation?: 'docked' | 'focused'
  onExitFocus?: () => void
  onCollapse: () => void
  /** Left-sidebar toggle shown in the focused titlebar so it stays reachable. */
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  className?: string
}

export function codeCanvasPanelShellClass(className?: string, presentation: 'docked' | 'focused' = 'docked'): string {
  return cx(
    'ds-no-drag relative flex min-h-0 flex-col overflow-hidden bg-[#f4f4f2] dark:bg-[#121315]',
    presentation === 'docked' ? 'border-l border-ds-border-muted' : '',
    className
  )
}

export function codeCanvasPanelTitlebarClass(): string {
  return 'pointer-events-auto inline-flex h-10 max-w-[calc(100%-72px)] min-w-0 items-center gap-1.5 rounded-full border border-ds-border bg-white/82 px-1.5 shadow-[0_16px_42px_rgba(20,47,95,0.13)] backdrop-blur-2xl dark:bg-ds-card/84 dark:shadow-none'
}

export function codeCanvasPanelDesignHostClass(): string {
  return 'relative flex min-h-0 flex-1 overflow-hidden'
}

export const resolveCodeCanvasDesignSurface = resolveThreadWhiteboard

/** One host and one document per conversation, regardless of the originating tool. */
export function CodeCanvasPanel({
  workspaceRoot,
  activeThreadId,
  designDocumentId,
  boardArtifactId,
  onRequestImageRegenerate,
  designTaskActive = false,
  presentation = 'docked',
  onExitFocus,
  onCollapse,
  leftSidebarCollapsed = false,
  onToggleLeftSidebar,
  className,
  busy,
  onOpenAgentSettings,
  onImplementDesign,
  onScreenCreated,
  onSvgCreated,
  onUseElementAsContext,
}: Props) {
  const { t } = useTranslation('common')
  const surface = useCodeCanvasDesignSurface((s) => s.surface)
  const designDocuments = useDesignWorkspaceStore((s) => s.documents)
  const [continuingHistorical, setContinuingHistorical] = useState(false)
  const chromeCompact = useCanvasChromeCompact()
  const storeRoot = useDesignWorkspaceStore((s) => s.workspaceRoot)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const activeThreadIdRef = useRef(activeThreadId)
  activeThreadIdRef.current = activeThreadId
  const activeDesignSurface = useMemo(() => resolveCodeCanvasDesignSurface({
    surface,
    workspaceRoot,
    activeThreadId,
    designTaskActive,
    designDocumentId,
    boardArtifactId
  }), [activeThreadId, boardArtifactId, designDocumentId, designTaskActive, surface, workspaceRoot])
  const ready = Boolean(workspaceRoot && activeThreadId)
  const targetId = activeDesignSurface?.documentId
  const targetBoardId = activeDesignSurface?.boardArtifactId
  const loadingThread = useChatStore((s) => s.threadLoadingId === activeThreadId)
  const preview = activeDesignSurface?.readOnly === true
  useEffect(() => {
    setLoadError(null)
    if (!activeThreadId || !targetId || loadingThread) return
    let cancelled = false
    const isCurrent = () => !cancelled && activeThreadIdRef.current === activeThreadId &&
      useChatStore.getState().activeThreadId === activeThreadId
    void activateThreadWhiteboard({
      threadId: activeThreadId, workspaceRoot, documentId: targetId,
      boardArtifactId: targetBoardId, readOnly: preview
    }, isCurrent).then((activated) => {
      if (!activated && isCurrent()) setLoadError(t('generatedDocumentOpenFailed'))
    }).catch((error) => {
      if (isCurrent()) setLoadError(error instanceof Error ? error.message : String(error))
    })
    return () => { cancelled = true }
    // Message selection, an updated card title and identical cache writes do not remount the board.
  }, [activeThreadId, targetId, targetBoardId, preview, workspaceRoot, loadingThread, loadAttempt, t])

  const designDoc = targetId && normalizeDesignWorkspaceRoot(storeRoot) === normalizeDesignWorkspaceRoot(workspaceRoot)
    ? designDocuments.find((document) => document.id === targetId) ?? null
    : null
  const designBoardArtifact = activeDesignSurface && designDoc
    ? activeDesignSurface.boardArtifactId
      ? findDesignBoardArtifactById(designDoc.artifacts, activeDesignSurface.boardArtifactId)
      : findDesignBoardArtifact(designDoc.artifacts)
    : null
  const expectedDesignCanvasDocumentKey = designDoc && designBoardArtifact
    ? canvasDocumentKey(
        workspaceRoot,
        designBoardArtifact.id,
        `.kun-design/${designDoc.id}`
      )
    : undefined
  useCanvasImageGenerationProgress(Boolean(!preview && !loadingThread && !loadError && expectedDesignCanvasDocumentKey), {
    threadId: activeThreadId ?? undefined,
    expectedCanvasDocumentKey: expectedDesignCanvasDocumentKey,
    onRetry: (prompt) => {
      if (prompt.trim()) onRequestImageRegenerate?.(prompt.trim())
    }
  })
  const failedGenerations = failedImageGenerationEntries()

  const designDocTitle = designDoc ? displayDrawingTitle(designDoc, t('designUntitledDrawing')) : ''
  const returnToCanonicalDocument = useCallback(() => {
    if (!activeDesignSurface?.canonicalDocumentId || !activeThreadId) return
    useCodeCanvasDesignSurface.getState().showDesignDocument(
      activeThreadId,
      workspaceRoot,
      activeDesignSurface.canonicalDocumentId,
      { canonicalDocumentId: activeDesignSurface.canonicalDocumentId }
    )
  }, [activeDesignSurface, activeThreadId, workspaceRoot])
  const continueHistoricalDocument = useCallback(() => {
    if (
      continuingHistorical || !activeDesignSurface?.readOnly ||
      activeDesignSurface.canonicalDocumentId ||
      !activeThreadId || !designDoc
    ) return
    const board = findDesignBoardArtifact(designDoc.artifacts)
    if (!board) {
      useDesignWorkspaceStore.getState().setFileError('The preview does not have a whiteboard to continue.')
      return
    }
    setContinuingHistorical(true)
    void (async () => {
      let prepared: PreparedDesignDocumentFork | null = null
      try {
        prepared = await cloneDesignDocumentForFork({
          workspaceRoot,
          sourceTarget: { documentId: designDoc.id, boardArtifactId: board.id },
          operation: { kind: 'bind', sourceId: activeThreadId, relation: 'bind' }
        })
        if (activeThreadIdRef.current !== activeThreadId) return
        await useDesignWorkspaceStore.getState().rehydrateArtifacts()
        if (activeThreadIdRef.current !== activeThreadId) return
        const target = prepared.designDocumentTarget
        const state = useDesignWorkspaceStore.getState()
        const cloned = state.documents.find((document) => document.id === target.documentId)
        if (!cloned || !cloned.artifacts.some(
          (artifact) => artifact.kind === 'canvas' && artifact.id === target.boardArtifactId
        )) throw new Error('The cloned whiteboard could not be loaded.')
        state.switchActiveDocument(target.documentId)
        useCodeCanvasDesignSurface.getState().showDesignDocument(
          activeThreadId,
          workspaceRoot,
          target.documentId,
          {
            canonicalDocumentId: target.documentId,
            boardArtifactId: target.boardArtifactId,
            ...(prepared.operationId
              ? { continuationOperationId: prepared.operationId }
              : {})
          }
        )
      } catch (error) {
        if (prepared) await prepared.cleanup().catch(() => undefined)
        useDesignWorkspaceStore.getState().setFileError(
          error instanceof Error ? error.message : String(error)
        )
      } finally {
        setContinuingHistorical(false)
      }
    })()
  }, [activeDesignSurface, activeThreadId, continuingHistorical, designDoc, workspaceRoot])

  if (ready) {
    const focusedPresentation = presentation === 'focused'
    const onToggleFocus = focusedPresentation && onExitFocus ? onExitFocus : requestCodeCanvasPanelFocus
    const focusLabel = t(focusedPresentation ? 'designWhiteboardExitFocus' : 'designWhiteboardFocus', {
      defaultValue: focusedPresentation ? 'Exit focused whiteboard' : 'Focus whiteboard'
    })
    const title = designDocTitle || t('rightPanelWhiteboard')
    // The docked panel's tab strip already owns collapse; the canvas only adds focus.
    const hostActions = (
      <button
        type="button"
        onClick={onToggleFocus}
        className={canvasChromeButtonClass(false, chromeCompact)}
        aria-label={focusLabel}
        title={focusLabel}
      >
        {focusedPresentation
          ? <Minimize2 className="h-4 w-4" strokeWidth={1.85} />
          : <Maximize2 className="h-4 w-4" strokeWidth={1.85} />}
      </button>
    )
    const titlePill = (
      <div className={`${CANVAS_CHROME_PILL} min-w-0 max-w-full pl-2.5`} data-code-canvas-titlebar="true">
        <Shapes className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.8} />
        <span className="min-w-0 truncate px-1 text-[12.5px] font-medium text-ds-ink">{title}</span>
        {activeDesignSurface?.readOnly ? (
          <span className="shrink-0 rounded-full bg-ds-hover px-2 py-0.5 text-[10.5px] text-ds-muted">
            {t('designViewPreview')}
          </span>
        ) : null}
        {activeDesignSurface?.readOnly && activeDesignSurface.canonicalDocumentId ? (
          <button
            type="button"
            onClick={returnToCanonicalDocument}
            className="shrink-0 rounded-[8px] px-2 py-1.5 text-[11.5px] font-medium text-accent hover:bg-ds-hover"
          >
            {t('designReturnToTaskWhiteboard', { defaultValue: 'Return to task whiteboard' })}
          </button>
        ) : activeDesignSurface?.readOnly ? (
          <button
            type="button"
            disabled={continuingHistorical}
            onClick={continueHistoricalDocument}
            className="inline-flex shrink-0 items-center gap-1 rounded-[8px] px-2 py-1.5 text-[11.5px] font-medium text-accent hover:bg-ds-hover disabled:opacity-50"
          >
            {continuingHistorical ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            {t('designContinueInTask', { defaultValue: 'Continue in this task' })}
          </button>
        ) : null}
      </div>
    )
    return (
      <aside className={codeCanvasPanelShellClass(className, presentation)}>
        {!designDoc ? (
          <div className="pointer-events-none absolute inset-x-3 top-3 z-50 flex items-start justify-between gap-2">
            <div className="pointer-events-auto min-w-0">{titlePill}</div>
            <div className={`pointer-events-auto ${CANVAS_CHROME_PILL}`}>
              {hostActions}
              {!focusedPresentation ? (
                <button
                  type="button"
                  onClick={onCollapse}
                  className={canvasChromeButtonClass(false)}
                  aria-label={t('rightPanelCollapse')}
                  title={t('rightPanelCollapse')}
                >
                  <PanelRightClose className="h-4 w-4" strokeWidth={1.85} />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className={codeCanvasPanelDesignHostClass()}>
          {designDoc && !loadError ? (
            <DesignDocumentCanvasSurface
              key={`${storeRoot}:${designDoc.id}:${activeThreadId}`}
              conversation
              workspaceRoot={storeRoot}
              documentId={designDoc.id}
              activeThreadId={activeThreadId}
              boardArtifactId={activeDesignSurface?.boardArtifactId}
              readOnly={activeDesignSurface?.readOnly === true}
              busy={busy}
              onOpenAgentSettings={onOpenAgentSettings}
              onImplementDesign={onImplementDesign}
              onScreenCreated={onScreenCreated}
              onSvgCreated={onSvgCreated}
              onUseElementAsContext={onUseElementAsContext}
              leftSidebarCollapsed={focusedPresentation ? leftSidebarCollapsed : undefined}
              onToggleLeftSidebar={focusedPresentation ? onToggleLeftSidebar : undefined}
              chrome={{ title, notice: titlePill, actions: hostActions }}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="rounded-full bg-ds-surface-subtle p-3 text-ds-faint dark:bg-white/6">
                <Shapes className="h-6 w-6" strokeWidth={1.65} />
              </div>
              <div className="max-w-64 text-[12px] leading-5 text-ds-muted">
                {loadError || t('designCanvasLoading')}
              </div>
              {loadError && (
                <button type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-accent hover:bg-ds-hover">
                  {t('workbenchRetryLoad')}
                </button>
              )}
            </div>
          )}
          {failedGenerations.length > 0 ? (
            <div className="pointer-events-none absolute bottom-3 left-3 z-40 flex max-w-[calc(100%-24px)] flex-col gap-1.5">
              {failedGenerations.map((entry) => (
                <div
                  key={entry.toolCallId}
                  className="pointer-events-auto flex max-w-full items-center gap-2 rounded-xl border border-red-500/30 bg-white/95 px-3 py-2 text-[12px] text-ds-ink shadow-lg backdrop-blur dark:bg-[#1b1d24]/95"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {t('designImageGenerationFailed', {
                      defaultValue: 'Image generation failed',
                      seconds: Math.max(1, Math.round((entry.elapsedMs ?? 0) / 1000))
                    })}
                  </span>
                  {entry.prompt ? (
                    <button
                      type="button"
                      onClick={() => {
                        useImageGenerationProgressStore.getState().replaceEntries(
                          Object.fromEntries(
                            Object.entries(useImageGenerationProgressStore.getState().entries)
                              .filter(([id]) => id !== entry.toolCallId)
                          )
                        )
                        onRequestImageRegenerate?.(entry.prompt ?? '')
                      }}
                      className="shrink-0 rounded-full bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
                      title={entry.prompt}
                    >
                      {t('designImageGenerationRetry', { defaultValue: 'Retry' })}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </aside>
    )
  }

  const collapseButton = (
    <button
      type="button"
      onClick={onCollapse}
      className={canvasChromeButtonClass(false)}
      aria-label={t('rightPanelCollapse')}
      title={t('rightPanelCollapse')}
    >
      <PanelRightClose className="h-4 w-4" strokeWidth={1.85} />
    </button>
  )
  return (
    <aside className={codeCanvasPanelShellClass(className, presentation)}>
      <div className="pointer-events-none absolute left-3 right-3 top-3 z-50 flex min-w-0 items-start">
        <div className={codeCanvasPanelTitlebarClass()} data-code-canvas-titlebar="true">
          {collapseButton}
          <Shapes className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.8} />
          <span className="truncate pr-2 text-[12.5px] font-medium text-ds-ink">{t('rightPanelWhiteboard')}</span>
        </div>
      </div>
      <div className="flex h-full items-center justify-center px-6 text-center text-[12px] text-ds-muted">
        {t('codeCanvasPanelNeedsThread')}
      </div>
    </aside>
  )
}
