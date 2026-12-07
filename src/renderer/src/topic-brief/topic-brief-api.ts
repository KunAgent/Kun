import { kunThreadTopicBriefPath } from '@shared/kun-endpoints'
import { rendererRuntimeClient } from '../agent/runtime-client'
import type {
  TopicBriefAnswerInput,
  TopicBriefDocument,
  TopicBriefResponse
} from './topic-brief-types'

export class TopicBriefApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'TopicBriefApiError'
  }
}

export type TopicBriefPatchInput = {
  expectedRevision?: number
  autopilot?: boolean
  goal?: string
  progress?: string
  next?: string
  resolveWaitingIds?: string[]
}

async function requestTopicBrief(
  threadId: string,
  method: 'GET' | 'PATCH' | 'POST',
  body?: unknown
): Promise<TopicBriefResponse> {
  const response = await rendererRuntimeClient.runtimeRequest(
    kunThreadTopicBriefPath(threadId),
    method,
    body === undefined ? undefined : JSON.stringify(body)
  )
  let parsed: unknown = null
  try {
    parsed = response.body ? JSON.parse(response.body) : null
  } catch {
    parsed = null
  }
  if (!response.ok) {
    const message = parsed && typeof parsed === 'object' && 'message' in parsed && typeof (parsed as { message: unknown }).message === 'string'
      ? (parsed as { message: string }).message
      : `Topic brief request failed (${response.status})`
    throw new TopicBriefApiError(message, response.status)
  }
  if (!parsed || typeof parsed !== 'object' || !('brief' in parsed)) {
    throw new TopicBriefApiError('Invalid topic brief response from runtime', response.status)
  }
  return parsed as TopicBriefResponse
}

export const topicBriefApi = {
  get(threadId: string): Promise<TopicBriefDocument> {
    return requestTopicBrief(threadId, 'GET').then((res) => res.brief)
  },
  patch(threadId: string, input: TopicBriefPatchInput): Promise<TopicBriefDocument> {
    return requestTopicBrief(threadId, 'PATCH', input).then((res) => res.brief)
  },
  answer(
    threadId: string,
    answers: TopicBriefAnswerInput[],
    wakeAgent = true
  ): Promise<TopicBriefResponse> {
    return requestTopicBrief(threadId, 'POST', { answers, wakeAgent })
  }
}
