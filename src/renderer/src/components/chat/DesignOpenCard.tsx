import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, ArrowUpRight, Loader2, Palette } from 'lucide-react'
import { DesignBoardThumbnails } from './DesignBoardThumbnails'
import type { ToolBlock } from '../../agent/types'
import {
  mergeDesignOpenRequests,
  readDesignOpenRequest,
  type DesignOpenRequestMetadata
} from '../../agent/design-open-request'
import { useChatStore } from '../../store/chat-store'
import { openAgentDesignCanvas } from '../../design/agent-design-ingest'
import { useCodeCanvasDesignSurface } from '../../design/code-canvas-design-surface'
import { requestCodeCanvasPanelOpen } from '../../lib/code-canvas-panel-event'

export type DesignOpenCardState = 'designing' | 'ready' | 'failed' | 'legacy' | 'interrupted'

/**
 * A call that stopped streaming without a result (stopped reply) no longer
 * spins; boards written by earlier calls of the same design stay openable.
 */
export function designOpenCardState(
  request: DesignOpenRequestMetadata,
  requestTurnLive: boolean
): DesignOpenCardState {
  if (request.status === 'pending') {
    if (requestTurnLive) return 'designing'
    return request.screens.length > 0 ? 'ready' : 'interrupted'
  }
  return request.status
}

/**
 * Transcript card for a Code agent's design: the `design_open` calls that
 * updated the same document share one card. The design lives on the canvas, and
 * the card is the way back to it — one click opens it beside the conversation.
 */
export function DesignOpenCard({ blocks, threadId, requestTurnLive, featured = false }: {
  featured?: boolean
  blocks: readonly ToolBlock[]
  threadId?: string
  requestTurnLive: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')
  const request = useMemo(() => mergeDesignOpenRequests(
    blocks.flatMap((block) => {
      const parsed = readDesignOpenRequest(block)
      return parsed ? [parsed] : []
    })
  ), [blocks])
  const thread = useChatStore((state) => threadId
    ? state.threads.find((candidate) => candidate.id === threadId)
    : undefined)
  const surfaceWorkspace = useCodeCanvasDesignSurface((state) => state.surface?.threadId === threadId ? state.surface?.workspaceRoot ?? '' : '')
  const [opening, setOpening] = useState(false)
  if (!request) return null

  const state = designOpenCardState(request, requestTurnLive)
  const workspaceRoot = thread?.workspace?.trim() || surfaceWorkspace
  const legacyDocument = thread?.designProfile?.documentTarget
  const canOpen = Boolean(threadId && workspaceRoot) && (
    state === 'ready' || (state === 'legacy' && Boolean(legacyDocument))
  )

  const open = (): void => {
    if (!canOpen || !threadId || opening || useChatStore.getState().activeThreadId !== threadId) return
    if (state === 'legacy' && legacyDocument) {
      useCodeCanvasDesignSurface.getState().showDesignDocument(threadId, workspaceRoot, legacyDocument.documentId, {
        ...(legacyDocument.boardArtifactId ? { boardArtifactId: legacyDocument.boardArtifactId } : {})
      })
      requestCodeCanvasPanelOpen({ threadId })
      return
    }
    setOpening(true)
    void openAgentDesignCanvas({ threadId, workspaceRoot, request: { ...request, status: 'ready' } })
      .catch((error) => console.warn('Unable to open the thread whiteboard', error))
      .finally(() => setOpening(false))
  }

  const targetLabel = request.target === 'app'
    ? t('designAgentCardTargetApp')
    : request.target === 'web' ? t('designAgentCardTargetWeb') : ''
  // While designing, count the boards still streaming; afterwards only the written ones.
  const boardCount = state === 'designing' ? request.screenCount : request.screens.length || request.screenCount
  const screens = boardCount > 0 ? t('turnArtifactBoards', { count: boardCount }) : ''
  const meta = state === 'designing'
    ? [t('designAgentCardDesigning'), screens].filter(Boolean).join(' · ')
    : state === 'failed'
      ? t('designAgentCardFailedDetail', { error: request.error ?? '' })
      : state === 'interrupted'
        ? t('designAgentCardNotStarted')
        : state === 'legacy'
          ? t(legacyDocument ? 'designAgentCardReady' : 'designAgentCardNotStarted')
          : [t('artifactsKindDesign'), screens, targetLabel].filter(Boolean).join(' · ')
  const busy = state === 'designing' || opening

  return (
    <button
      type="button"
      onClick={open}
      disabled={!canOpen}
      title={request.title}
      aria-label={t('designAgentCardOpenAria', { title: request.title })}
      data-design-open-card
      data-design-open-open
      data-design-open-state={state}
      className="ds-no-drag group block w-full min-w-0 rounded-xl px-3 text-left transition-colors enabled:hover:bg-ds-hover/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-tint/40 disabled:cursor-default"
    >
      <span className="flex min-h-[63px] items-center gap-[11px] px-[3px] py-2">
        <span className="grid size-[35px] shrink-0 place-items-center rounded-[10px] bg-accent-soft text-accent">
          {busy
            ? <Loader2 className="size-4 animate-spin" aria-hidden />
            : state === 'failed'
              ? <AlertCircle className="size-4 text-ds-danger" aria-hidden />
              : <Palette className="size-5" strokeWidth={1.75} aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-ds-ink">{request.title}</span>
          {meta ? <span className="mt-0.5 block truncate text-[12px] text-ds-muted" title={meta}>{meta}</span> : null}
        </span>
        {canOpen ? (
          <span className={`turn-design-action inline-flex shrink-0 items-center gap-1 rounded-lg text-[12.5px] font-medium ${featured ? 'bg-accent-soft px-2.5 py-1 text-accent' : 'text-ds-muted group-hover:text-accent'}`}>
            <span>{t('artifactsOpenCanvas')}</span>
            <ArrowUpRight className="size-3.5" aria-hidden />
          </span>
        ) : null}
      </span>
      {featured && state === 'ready' && request.screens.length > 0 ? (
        <span className="block pb-3"><DesignBoardThumbnails workspaceRoot={workspaceRoot} screens={request.screens} /></span>
      ) : null}
    </button>
  )
}
