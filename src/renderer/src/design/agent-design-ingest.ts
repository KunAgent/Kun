import type { DesignOpenRequestMetadata } from '../agent/design-open-request'
import { useChatStore } from '../store/chat-store'
import { useCodeCanvasDesignSurface } from './code-canvas-design-surface'
import { requestCodeCanvasPanelOpen } from '../lib/code-canvas-panel-event'
import { activateThreadWhiteboard, writableThreadBoard } from './thread-whiteboard-runtime'

export { AgentBoardLayout, agentDesignArtifacts } from './agent-design-artifacts'

type AgentDesignOptions = {
  threadId: string
  workspaceRoot: string
  request: DesignOpenRequestMetadata
  isCurrent?: () => boolean
  /** Only a newly completed tool may refresh an existing screen, never a card click. */
  live?: boolean
}

export async function ingestAgentDesign(options: AgentDesignOptions): Promise<string | null> {
  const { workspaceRoot, threadId, request } = options
  if (!threadId || !workspaceRoot.trim() || request.status !== 'ready' || !request.documentId || !request.screens.length) return null
  const isCurrent = options.isCurrent ?? (() => useChatStore.getState().activeThreadId === threadId)
  if (!isCurrent()) return null
  const target = writableThreadBoard(workspaceRoot, threadId)
  const active = await activateThreadWhiteboard(target, isCurrent, request, options.live)
  return active && isCurrent() ? target.documentId : null
}

/** A card points into the conversation; its payload is not a new navigation target. */
export async function openAgentDesignCanvas(options: AgentDesignOptions): Promise<boolean> {
  const documentId = await ingestAgentDesign(options)
  const { threadId, workspaceRoot } = options
  if (!documentId || options.isCurrent?.() === false || useChatStore.getState().activeThreadId !== threadId) return false
  const target = writableThreadBoard(workspaceRoot, threadId)
  if (target.documentId !== documentId) return false
  useCodeCanvasDesignSurface.getState().showDesignDocument(threadId, workspaceRoot, documentId, {
    boardArtifactId: target.boardArtifactId,
    continuationOperationId: target.continuationOperationId
  })
  requestCodeCanvasPanelOpen({ threadId })
  return true
}
