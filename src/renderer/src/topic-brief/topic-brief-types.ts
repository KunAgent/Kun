export type TopicBriefInputKind = 'text' | 'single_select' | 'multi_select'

export type TopicBriefOption = {
  id: string
  label: string
  description?: string
  recommended?: boolean
}

export type TopicBriefWaitingItem = {
  id: string
  title: string
  detail: string
  groupId?: string
  sourceTurnId?: string
  inputKind?: TopicBriefInputKind
  options?: TopicBriefOption[]
  allowOther?: boolean
  selectedOptionIds?: string[]
  taskSeq?: number
  dispatchIntentId?: string
  workerId?: string
  questionId?: string
  workspaceId?: string
  createdAt: string
  answeredAt?: string
  answer?: string
}

export type TopicBriefCompletedItem = {
  id: string
  title: string
  summary: string
  taskSeq?: number
  dispatchIntentId?: string
  integrated: boolean
  completedAt: string
}

export type TopicBriefDocument = {
  version: 1
  threadId: string
  revision: number
  autopilot: boolean
  goal: string
  progress: string
  next: string
  waitingOnYou: TopicBriefWaitingItem[]
  recentCompleted: TopicBriefCompletedItem[]
  compactionCount: number
  lastAutoCompactedTurnId?: string
  createdAt: string
  updatedAt: string
}

export type TopicBriefResponse = {
  brief: TopicBriefDocument
  wokeTurnId?: string
}

export type TopicBriefAnswerInput = {
  id: string
  answer?: string
  selectedOptionIds?: string[]
  handled?: boolean
}

export const OPEN_PROJECT_BOARD_PANEL_EVENT = 'kun:open-project-board-panel'

export type ConversationBoardTarget = { threadId: string; cardId?: string | null; seq?: number | null }

export type OpenProjectBoardPanelDetail = {
  /** Origin only: never a request to navigate to, or filter by, another thread. */
  threadId?: string
  /** Optional `#seq` task number to highlight/reveal on the board. */
  highlightSeq?: number
  /** Optional board card id to highlight/reveal on the board. */
  highlightCardId?: string
  /** If the conversation's Tasks panel is already open, collapse it instead. */
  toggle?: boolean
}

export const OPEN_TASK_WORKSPACE_REVIEW_EVENT = 'kun:open-task-workspace-review'

export type OpenTaskWorkspaceReviewDetail = {
  threadId?: string
  workspaceId?: string
}

export function requestOpenTaskWorkspaceReview(detail: OpenTaskWorkspaceReviewDetail = {}): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<OpenTaskWorkspaceReviewDetail>(OPEN_TASK_WORKSPACE_REVIEW_EVENT, {
    detail
  }))
}

export function requestOpenProjectBoardPanel({ filterThreadId, ...detail }: OpenProjectBoardPanelDetail & {
  /** Older inline decision cards supply their originating thread under this name. */
  filterThreadId?: string
} = {}): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<OpenProjectBoardPanelDetail>(OPEN_PROJECT_BOARD_PANEL_EVENT, {
    detail: { ...detail, threadId: detail.threadId ?? filterThreadId }
  }))
}
