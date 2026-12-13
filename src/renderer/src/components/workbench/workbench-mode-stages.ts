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

export function preloadWorkbenchMode(mode: 'write' | 'chats'): void {
  if (mode === 'chats') {
    AgentChatStage.preload()
    return
  }
  WorkPaperHost.preload()
  WriteWorkspaceView.preload()
}
