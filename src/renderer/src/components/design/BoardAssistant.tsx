import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MessageCircleMore, PanelRightClose, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCanvasInspectorStore } from '../../design/canvas/canvas-inspector-store'
import { useCanvasShapeStore } from '../../design/canvas/canvas-shape-store'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { mountingPlateParameters } from '../../design/sculta-parameters'
import { readComposerDraft } from '../../store/composer-draft-store'
import { useChatStore } from '../../store/chat-store'
import { BoardModelCheck } from './BoardModelCheck'
import { DesignConversationContent } from './DesignConversationContent'
import type { DesignCanvasConversationOverlayConversationProps } from './DesignCanvasConversationOverlay'
import type { SendDesignPromptOptions } from './useDesignPromptController'

export type BoardAssistantHost = {
  conversation: DesignCanvasConversationOverlayConversationProps
  send: (text: string, options: SendDesignPromptOptions) => Promise<boolean>
  width: number
}

// Only a focused workspace provides the primary conversation. Passive thumbnails,
// library viewers and inspector previews must never mount a second composer.
export const BoardAssistantContext = createContext<BoardAssistantHost | null>(null)

type Board = {
  shapeId: string | null
  title: string
  version: string
  path: string
  source?: string
  editable: boolean
  pending: boolean
  ready: boolean
}

export function useBoardAssistant(board: Board) {
  const host = useContext(BoardAssistantContext)
  const { t } = useTranslation('common')
  const [expanded, setExpanded] = useState<boolean>()
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState('')
  const panel = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef(false)
  const wide = (host?.width ?? 0) >= 1080
  const open = Boolean(host && board.shapeId && (expanded ?? (wide && board.source)))
  const blocked = !board.ready ? t('designCanvasLoading') : !board.editable ? t('designAskLocked')
    : board.pending ? t('designAskUnsaved') : ''
  // A path alone is not an identity: switching V1 → V2 → V1 must not revive
  // a queued V1 request. Collapsing the dock, however, keeps the same view.
  const current = useRef<symbol | null>(null)
  const threadId = host?.conversation.activeThreadId
  useLayoutEffect(() => {
    current.current = blocked ? null : Symbol()
    setFailure('')
    return () => { current.current = null }
  }, [board.shapeId, board.path, board.source, threadId, blocked])
  useEffect(() => { if (!board.shapeId) setExpanded(undefined) }, [board.shapeId])
  useEffect(() => {
    if (!open || !expanded) return
    panel.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
  }, [open, expanded])

  const close = useCallback(() => { setExpanded(false); trigger.current?.focus() }, [])
  if (!host || !board.shapeId) return { open: false }
  const { conversation, send, width } = host
  const shapeId = board.shapeId
  const submit = async () => {
    if (pending.current || blocked || !threadId) return
    const token = current.current
    const isCurrent = () => token !== null && current.current === token &&
      useChatStore.getState().activeThreadId === threadId &&
      useCanvasInspectorStore.getState().focusedShapeId === shapeId
    const documentId = useDesignWorkspaceStore.getState().activeDocumentId
    const documentKey = useCanvasShapeStore.getState().documentKey
    if (!documentId || !documentKey || !isCurrent()) { setFailure(t('designAskChanged')); return }
    pending.current = true
    setSending(true)
    setFailure('')
    try {
      const ok = await send(readComposerDraft(), {
        screenShapeId: shapeId,
        focusedBoard: {
          path: board.path, documentId, documentKey, sculta: Boolean(board.source),
          current: isCurrent
        }
      })
      if (!ok && threadId === useChatStore.getState().activeThreadId) {
        const reason = isCurrent() && (useDesignWorkspaceStore.getState().fileError || useChatStore.getState().error)
        setFailure(reason || t('designAskChanged'))
      }
    } catch (error) {
      if (isCurrent()) setFailure(error instanceof Error ? error.message : t('designAskChanged'))
    } finally {
      pending.current = false
      setSending(false)
    }
  }
  const label = t(open ? 'designCanvasConversationCollapse' : 'designCanvasConversationOpen')
  const plate = board.source && mountingPlateParameters(board.source)
  return {
    open, close,
    toggle: <button type="button" ref={trigger} aria-expanded={open} title={label} aria-label={label}
      className={`relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium ${open ? 'bg-accent-soft text-accent' : 'text-ds-muted hover:bg-ds-hover'}`}
      onClick={() => open ? close() : setExpanded(true)}>
      <MessageCircleMore size={16} />{width >= 640 && t('designRailTitle')}
      {conversation.busy && <span role="status" aria-label={t('designCanvasConversationRunning')} className="h-2 w-2 rounded-full bg-emerald-500" />}
    </button>,
    dock: open && <aside ref={panel} aria-label={t('designRailTitle')} data-board-assistant={wide ? 'dock' : 'sheet'}
      className={`flex min-h-0 min-w-0 shrink-0 flex-col border-l border-ds-border bg-ds-card text-ds-ink ${wide ? 'w-[clamp(360px,29%,456px)]' : 'absolute inset-y-0 right-0 z-30 w-full max-w-[420px] shadow-2xl'}`}>
      <header className="flex shrink-0 items-center gap-2 border-b border-ds-border-muted px-4 py-2.5">
        <Sparkles size={16} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-semibold">{t('designRailTitle')}</h3>
          <div className="flex gap-1.5 text-xs text-ds-muted" title={board.title}>
            <span className="truncate">{board.title}</span><span className="shrink-0">{board.version}</span>
            {plate && <span className="truncate tabular-nums">· {plate.width} × {plate.depth} × {plate.thickness} mm</span>}
          </div>
        </div>
        <button type="button" className="rounded-lg p-2 text-ds-muted hover:bg-ds-hover" onClick={close} aria-label={t('designCanvasConversationCollapse')}><PanelRightClose size={16} /></button>
      </header>
      {board.source && !blocked && <BoardModelCheck key={JSON.stringify([threadId, shapeId, board.path, board.source])} source={board.source} />}
      {failure && <p role="alert" className="max-h-20 overflow-auto break-words px-4 pt-2 text-xs text-ds-muted">{failure}</p>}
      <DesignConversationContent {...conversation} showActiveThreadConversation
        assistantSubject={plate ? 'plate' : board.source ? 'part' : 'board'}
        assistantBlock={blocked || (sending ? t('designDrawingPreparing') : '')}
        onSend={() => void submit()} />
    </aside>
  }
}
