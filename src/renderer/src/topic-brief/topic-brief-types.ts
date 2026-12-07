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

export type OpenProjectBoardPanelDetail = {
  /** When set, filters the split board to this topic thread (`null` clears the topic filter). */
  filterThreadId?: string | null
  /** Optional `#seq` task number to highlight/reveal on the board. */
  highlightSeq?: number
  /** Optional board card id to highlight/reveal on the board. */
  highlightCardId?: string
  /** Toggle behavior when clicking the capsule's board segment. */
  toggleTopicFilter?: boolean
}

export function requestOpenProjectBoardPanel(detail: OpenProjectBoardPanelDetail = {}): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<OpenProjectBoardPanelDetail>(OPEN_PROJECT_BOARD_PANEL_EVENT, { detail }))
}
