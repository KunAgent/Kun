import { useEffect, useMemo } from 'react'
import { useDevPreviewRequestStore } from '../../lib/dev-preview-request'
import type { ChatBlock } from '../../agent/types'
import type { ChatState } from '../../store/chat-store-types'
import { isCodeSidebarThread } from '../../store/chat-store-runtime'
import {
  extractLatestTurnAutoOpenDevPreviewSignal,
  extractLatestTurnDevPreviewUrls
} from '../../lib/dev-preview-detection'
import { resolveCodeCanvasWorkspaceRoot } from '../../design/canvas/code-canvas'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { readDesignThreadRegistry } from '../../design/design-thread-registry'

type WorkbenchDerivedStateOptions = Pick<
  ChatState,
  | 'activeClawChannelId'
  | 'activeThreadId'
  | 'blocks'
  | 'clawChannels'
  | 'sideConversations'
  | 'threads'
  | 'workspaceRoot'
>

export function useWorkbenchDerivedState({
  activeClawChannelId,
  activeThreadId,
  blocks,
  clawChannels,
  sideConversations,
  threads,
  workspaceRoot
}: WorkbenchDerivedStateOptions) {
  const timelineBlocks = blocks
  const latestTurnBaseBlocks = useMemo<ChatBlock[]>(() => {
    for (let index = timelineBlocks.length - 1; index >= 0; index -= 1) {
      if (timelineBlocks[index]?.kind === 'user') {
        return timelineBlocks.slice(index)
      }
    }
    return []
  }, [timelineBlocks])
  // Committed blocks only: this state feeds the shell (panel URL, auto-open
  // signal), so it must not subscribe to the per-token streaming text. The
  // mid-stream dev-preview card is detected by the chat timeline, which owns
  // the narrow live-text subscription.
  const devPreviewBlocks = latestTurnBaseBlocks
  const detectedDevPreviewUrls = useMemo(
    () => extractLatestTurnDevPreviewUrls(devPreviewBlocks),
    [devPreviewBlocks]
  )
  const latestAutoOpenDevPreviewSignal = useMemo(
    () => extractLatestTurnAutoOpenDevPreviewSignal(devPreviewBlocks),
    [devPreviewBlocks]
  )
  const requestedDevPreviewUrl = useDevPreviewRequestStore((state) => state.url)
  const latestDevPreviewUrl = requestedDevPreviewUrl ?? detectedDevPreviewUrls[0] ?? null
  const activeClawChannel = useMemo(
    () => clawChannels.find((channel) => channel.id === activeClawChannelId) ?? null,
    [activeClawChannelId, clawChannels]
  )
  const activeSkillWorkspace = useMemo(
    () => threads.find((thread) => thread.id === activeThreadId)?.workspace || workspaceRoot || '',
    [activeThreadId, threads, workspaceRoot]
  )
  const activeCodeCanvasWorkspace = useMemo(
    () =>
      resolveCodeCanvasWorkspaceRoot(
        threads.find((thread) => thread.id === activeThreadId)?.workspace,
        workspaceRoot
      ),
    [activeThreadId, threads, workspaceRoot]
  )
  const currentSideConversations = useMemo(
    () =>
      Object.values(sideConversations)
        .filter((side) => side.parentThreadId === activeThreadId)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
    [activeThreadId, sideConversations]
  )
  const currentSideRunningCount = currentSideConversations.reduce(
    (count, side) => count + (side.busy ? 1 : 0),
    0
  )
  const codeThreads = useMemo(() => {
    const designRegistry = readDesignThreadRegistry()
    return threads
      .filter((thread) => isCodeSidebarThread(
        thread,
        clawChannels,
        undefined,
        designRegistry
      ))
  }, [clawChannels, threads])

  useEffect(() => {
    useDesignWorkspaceStore.getState().setDevPreviewUrl(latestDevPreviewUrl ?? '')
  }, [latestDevPreviewUrl])

  return {
    activeClawChannel,
    activeCodeCanvasWorkspace,
    activeSkillWorkspace,
    codeThreads,
    currentSideConversations,
    currentSideRunningCount,
    devPreviewBlocks,
    latestAutoOpenDevPreviewSignal,
    latestDevPreviewUrl,
    timelineBlocks
  }
}
