import { createHash } from 'node:crypto'
import {
  AnswerTopicBriefRequestSchema,
  PatchTopicBriefRequestSchema,
  TopicBriefResponseSchema,
  type TopicBriefWaitingItem
} from '../../contracts/topic-brief.js'
import { TopicBriefRevisionConflictError } from '../../adapters/file/file-topic-brief-store.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import { readJsonBody } from '../read-json-body.js'
import { ERRORS, errorResponse } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import { loadThreadMetadata } from './thread-projection.js'

export async function getThreadTopicBrief(
  runtime: ServerRuntime,
  threadId: string
): Promise<JsonResponse> {
  if (!runtime.topicBriefService) {
    return ERRORS.unavailable('topic brief service is unavailable')
  }
  const thread = await loadThreadMetadata(runtime.threadService, threadId)
  if (!thread) return ERRORS.notFound(`thread not found: ${threadId}`)
  const brief = await runtime.topicBriefService.get(threadId)
  return jsonResponse(TopicBriefResponseSchema.parse({ brief }))
}

export async function patchThreadTopicBrief(
  runtime: ServerRuntime,
  threadId: string,
  request: Request
): Promise<JsonResponse> {
  if (!runtime.topicBriefService) {
    return ERRORS.unavailable('topic brief service is unavailable')
  }
  const thread = await loadThreadMetadata(runtime.threadService, threadId)
  if (!thread) return ERRORS.notFound(`thread not found: ${threadId}`)
  const body = await readJsonBody(request)
  if (!body.ok) return body.response
  const parsed = PatchTopicBriefRequestSchema.safeParse(body.value)
  if (!parsed.success) {
    return ERRORS.validation('invalid topic brief patch', parsed.error.issues)
  }
  try {
    const brief = await runtime.topicBriefService.patch(threadId, parsed.data)
    return jsonResponse(TopicBriefResponseSchema.parse({ brief }))
  } catch (error) {
    if (error instanceof TopicBriefRevisionConflictError) {
      return errorResponse({
        code: 'conflict',
        message: error.message,
        details: { expectedRevision: error.expectedRevision, actualRevision: error.actualRevision }
      }, 409)
    }
    throw error
  }
}

export async function answerThreadTopicBrief(
  runtime: ServerRuntime,
  threadId: string,
  request: Request
): Promise<JsonResponse> {
  if (!runtime.topicBriefService) {
    return ERRORS.unavailable('topic brief service is unavailable')
  }
  const thread = await loadThreadMetadata(runtime.threadService, threadId)
  if (!thread) return ERRORS.notFound(`thread not found: ${threadId}`)
  const body = await readJsonBody(request)
  if (!body.ok) return body.response
  const parsed = AnswerTopicBriefRequestSchema.safeParse(body.value)
  if (!parsed.success) {
    return ERRORS.validation('invalid topic brief answer payload', parsed.error.issues)
  }

  const { brief, resolvedItems } = await runtime.topicBriefService.answerWaiting(
    threadId,
    parsed.data.answers
  )

  // Forward answers to matching open worker questions when linked. Items
  // delivered directly to a live waiting worker resume that worker immediately,
  // so Chief only needs a fresh wake-up turn for Chief-level items (or worker
  // questions whose live waiter already expired).
  const deliveredToLiveWorker = new Set<string>()
  if (runtime.ade?.workerCallbacks) {
    for (const item of resolvedItems) {
      if (item.questionId && item.answer?.trim()) {
        const answered = await runtime.ade.workerCallbacks.answerQuestion({
          teamId: threadId,
          questionId: item.questionId,
          answer: item.answer.trim(),
          answeredBy: 'user'
        }).catch(() => null)
        if (answered) {
          deliveredToLiveWorker.add(item.id)
        }
      }
    }
  }

  const itemsRequiringChiefWake = resolvedItems.filter((item) => !deliveredToLiveWorker.has(item.id))
  const wokeTurnId = parsed.data.wakeAgent === false
    ? undefined
    : await wakeChiefAfterTopicBriefAnswers(runtime, threadId, brief, itemsRequiringChiefWake)

  return jsonResponse(TopicBriefResponseSchema.parse({
    brief,
    ...(wokeTurnId ? { wokeTurnId } : {})
  }))
}

export async function wakeChiefAfterTopicBriefAnswers(
  runtime: ServerRuntime,
  threadId: string,
  brief: { revision: number; autopilot: boolean },
  items: readonly TopicBriefWaitingItem[]
): Promise<string | undefined> {
  if (items.length === 0 || !runtime.runTurn || !runtime.topicBriefService) return undefined
  const message = formatBriefAnswerPrompt(items)
  const clientRequestId = `tba_${createHash('sha256')
    .update(`${threadId}:${brief.revision}:${items.map((i) => i.id).join(',')}`)
    .digest('hex')
    .slice(0, 24)}`
  try {
    if (brief.autopilot) {
      await runtime.topicBriefService.ensureCollaborationEnabledWhenIdle(threadId)
    }
    const started = await runtime.turnService.startTurn({
      threadId,
      request: {
        prompt: message,
        clientRequestId,
        clientSurface: 'gui'
      }
    }, {
      onAdmitted: ({ threadId: admittedThreadId, turnId }) => {
        runtime.runTurn?.(admittedThreadId, turnId)
      }
    })
    return started.turnId
  } catch (error) {
    console.warn(`[kun] topic-brief answer wake skipped for ${threadId}:`, error)
    return undefined
  }
}

function formatBriefAnswerPrompt(items: readonly TopicBriefWaitingItem[]): string {
  const lines = items.map((item, idx) => {
    const seq = item.taskSeq ? `#${item.taskSeq} ` : ''
    const reply = item.answer?.trim()
      ? item.answer.trim()
      : item.selectedOptionIds?.length
        ? item.selectedOptionIds.join(', ')
        : '(Handled directly by user)'
    return `${idx + 1}. ${seq}${item.title}\n   Decision: ${reply}`
  })
  return [
    'I confirmed the pending decisions in the Topic Brief:',
    ...lines,
    '',
    'Please update the Topic Brief and proceed with the confirmed plan (dispatching the implementation worker if ready).'
  ].join('\n')
}
