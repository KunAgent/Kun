import { lazySection } from '../settings-lazy-section'

export const AgentChatStage = lazySection(() =>
  import('../rooms/AgentChatStage').then((module) => ({ default: module.AgentChatStage }))
)
export const WriteWorkspaceView = lazySection(() =>
  import('../write/WriteWorkspaceView').then((module) => ({ default: module.WriteWorkspaceView }))
)
export const WorkPaperHost = lazySection(() =>
  import('../write/WorkPaperHost').then((module) => ({ default: module.WorkPaperHost }))
)

export const InfiniteCanvas = lazySection(() =>
  import('../infinite-canvas/InfiniteCanvas').then((module) => ({ default: module.InfiniteCanvas }))
)

export function preloadWorkbenchMode(mode: 'write' | 'chats' | 'canvas'): void {
  if (mode === 'canvas') {
    InfiniteCanvas.preload()
    return
  }
  if (mode === 'chats') {
    AgentChatStage.preload()
    return
  }
  WorkPaperHost.preload()
  WriteWorkspaceView.preload()
}
