import { create } from 'zustand'
import { topicBriefApi, type TopicBriefPatchInput } from './topic-brief-api'
import type {
  ConversationBoardTarget,
  TopicBriefAnswerInput,
  TopicBriefDocument,
  TopicBriefResponse
} from './topic-brief-types'

type TopicBriefState = {
  briefByThreadId: Record<string, TopicBriefDocument>
  loadingByThreadId: Record<string, boolean>
  busyByThreadId: Record<string, boolean>
  errorByThreadId: Record<string, string | null>
  /** Draft Autopilot switch before a new conversation creates its threadId. */
  draftAutopilot: boolean
  boardTarget: ConversationBoardTarget | null

  setDraftAutopilot: (enabled: boolean) => void
  setBoardTarget: (target: ConversationBoardTarget | null) => void
  loadBrief: (threadId: string) => Promise<TopicBriefDocument | null>
  patchBrief: (threadId: string, patch: TopicBriefPatchInput) => Promise<TopicBriefDocument | null>
  toggleAutopilot: (threadId: string | null, busy?: boolean) => Promise<boolean>
  applyDraftAutopilotToCreatedThread: (threadId: string, initialPrompt?: string) => Promise<void>
  answerWaitingItems: (threadId: string, answers: TopicBriefAnswerInput[]) => Promise<TopicBriefResponse | null>
}

export const useTopicBriefStore = create<TopicBriefState>((set, get) => ({
  briefByThreadId: {},
  loadingByThreadId: {},
  busyByThreadId: {},
  errorByThreadId: {},
  draftAutopilot: false,
  boardTarget: null,

  setDraftAutopilot: (enabled) => set({ draftAutopilot: enabled }),

  setBoardTarget: (boardTarget) => set({ boardTarget }),

  async loadBrief(threadId: string) {
    if (!threadId) return null
    set((s) => ({ loadingByThreadId: { ...s.loadingByThreadId, [threadId]: true } }))
    try {
      const brief = await topicBriefApi.get(threadId)
      set((s) => ({
        briefByThreadId: { ...s.briefByThreadId, [threadId]: brief },
        loadingByThreadId: { ...s.loadingByThreadId, [threadId]: false },
        errorByThreadId: { ...s.errorByThreadId, [threadId]: null }
      }))
      return brief
    } catch (error) {
      set((s) => ({
        loadingByThreadId: { ...s.loadingByThreadId, [threadId]: false },
        errorByThreadId: {
          ...s.errorByThreadId,
          [threadId]: error instanceof Error ? error.message : String(error)
        }
      }))
      return null
    }
  },

  async patchBrief(threadId: string, patch: TopicBriefPatchInput) {
    if (!threadId) return null
    set((s) => ({ busyByThreadId: { ...s.busyByThreadId, [threadId]: true } }))
    try {
      const brief = await topicBriefApi.patch(threadId, patch)
      set((s) => ({
        briefByThreadId: { ...s.briefByThreadId, [threadId]: brief },
        busyByThreadId: { ...s.busyByThreadId, [threadId]: false },
        errorByThreadId: { ...s.errorByThreadId, [threadId]: null }
      }))
      return brief
    } catch (error) {
      set((s) => ({
        busyByThreadId: { ...s.busyByThreadId, [threadId]: false },
        errorByThreadId: {
          ...s.errorByThreadId,
          [threadId]: error instanceof Error ? error.message : String(error)
        }
      }))
      return null
    }
  },

  async toggleAutopilot(threadId: string | null) {
    if (!threadId) {
      const next = !get().draftAutopilot
      set({ draftAutopilot: next })
      return next
    }
    const current = get().briefByThreadId[threadId]?.autopilot === true
    const next = !current
    const updated = await get().patchBrief(threadId, { autopilot: next })
    return updated?.autopilot ?? current
  },

  async applyDraftAutopilotToCreatedThread(threadId: string, initialPrompt?: string) {
    if (!get().draftAutopilot || !threadId) return
    set({ draftAutopilot: false })
    const trimmedGoal = initialPrompt?.replace(/\s+/g, ' ').trim().slice(0, 400)
    await get().patchBrief(threadId, {
      autopilot: true,
      ...(trimmedGoal ? { goal: trimmedGoal } : {})
    })
  },

  async answerWaitingItems(threadId: string, answers: TopicBriefAnswerInput[]) {
    if (!threadId || answers.length === 0) return null
    set((s) => ({ busyByThreadId: { ...s.busyByThreadId, [threadId]: true } }))
    try {
      const response = await topicBriefApi.answer(threadId, answers, true)
      set((s) => ({
        briefByThreadId: { ...s.briefByThreadId, [threadId]: response.brief },
        busyByThreadId: { ...s.busyByThreadId, [threadId]: false },
        errorByThreadId: { ...s.errorByThreadId, [threadId]: null }
      }))
      return response
    } catch (error) {
      set((s) => ({
        busyByThreadId: { ...s.busyByThreadId, [threadId]: false },
        errorByThreadId: {
          ...s.errorByThreadId,
          [threadId]: error instanceof Error ? error.message : String(error)
        }
      }))
      return null
    }
  }
}))
