import { z } from 'zod'

export const TOPIC_BRIEF_DOCUMENT_VERSION = 1
export const TOPIC_BRIEF_MAX_GOAL_CHARS = 2_000
export const TOPIC_BRIEF_MAX_PROGRESS_CHARS = 4_000
export const TOPIC_BRIEF_MAX_NEXT_CHARS = 2_000
export const TOPIC_BRIEF_MAX_WAITING_ITEMS = 32
export const TOPIC_BRIEF_MAX_COMPLETED_ITEMS = 24
export const TOPIC_BRIEF_MAX_TITLE_CHARS = 300
export const TOPIC_BRIEF_MAX_DETAIL_CHARS = 2_000
export const TOPIC_BRIEF_MAX_ANSWER_CHARS = 4_000
export const TOPIC_BRIEF_CONTEXT_MAX_CHARS = 1_800
export const TOPIC_BRIEF_MAX_OPTIONS = 8
export const TOPIC_BRIEF_MAX_OPTION_LABEL_CHARS = 200
export const TOPIC_BRIEF_MAX_OPTION_DESC_CHARS = 600

export const TopicBriefInputKindSchema = z.enum(['text', 'single_select', 'multi_select'])
export type TopicBriefInputKind = z.infer<typeof TopicBriefInputKindSchema>

export const TopicBriefOptionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(TOPIC_BRIEF_MAX_OPTION_LABEL_CHARS),
  description: z.string().max(TOPIC_BRIEF_MAX_OPTION_DESC_CHARS).optional(),
  recommended: z.boolean().optional()
}).strict()
export type TopicBriefOption = z.infer<typeof TopicBriefOptionSchema>

const TopicBriefOptionsSchema = z.array(TopicBriefOptionSchema)
  .max(TOPIC_BRIEF_MAX_OPTIONS)
  .refine((options) => new Set(options.map((opt) => opt.id)).size === options.length, {
    message: 'waiting option ids must be unique'
  })

export const TopicBriefWaitingItemSchema = z.object({
  id: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(TOPIC_BRIEF_MAX_TITLE_CHARS),
  detail: z.string().max(TOPIC_BRIEF_MAX_DETAIL_CHARS).default(''),
  groupId: z.string().trim().min(1).max(160).optional(),
  sourceTurnId: z.string().trim().min(1).max(256).optional(),
  inputKind: TopicBriefInputKindSchema.optional(),
  options: TopicBriefOptionsSchema.optional(),
  allowOther: z.boolean().optional(),
  selectedOptionIds: z.array(z.string().trim().min(1).max(64)).max(TOPIC_BRIEF_MAX_OPTIONS).optional(),
  taskSeq: z.number().int().positive().optional(),
  dispatchIntentId: z.string().min(1).max(256).optional(),
  workerId: z.string().min(1).max(256).optional(),
  questionId: z.string().min(1).max(256).optional(),
  workspaceId: z.string().trim().min(1).max(128).optional(),
  createdAt: z.string(),
  answeredAt: z.string().optional(),
  answer: z.string().max(TOPIC_BRIEF_MAX_ANSWER_CHARS).optional()
}).strict()
export type TopicBriefWaitingItem = z.infer<typeof TopicBriefWaitingItemSchema>

export const TopicBriefCompletedItemSchema = z.object({
  id: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(TOPIC_BRIEF_MAX_TITLE_CHARS),
  summary: z.string().max(TOPIC_BRIEF_MAX_DETAIL_CHARS).default(''),
  taskSeq: z.number().int().positive().optional(),
  dispatchIntentId: z.string().min(1).max(256).optional(),
  integrated: z.boolean().default(false),
  completedAt: z.string()
}).strict()
export type TopicBriefCompletedItem = z.infer<typeof TopicBriefCompletedItemSchema>

export const TopicBriefDocumentSchema = z.object({
  version: z.literal(TOPIC_BRIEF_DOCUMENT_VERSION),
  threadId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  autopilot: z.boolean().default(false),
  goal: z.string().max(TOPIC_BRIEF_MAX_GOAL_CHARS).default(''),
  progress: z.string().max(TOPIC_BRIEF_MAX_PROGRESS_CHARS).default(''),
  next: z.string().max(TOPIC_BRIEF_MAX_NEXT_CHARS).default(''),
  waitingOnYou: z.array(TopicBriefWaitingItemSchema).max(TOPIC_BRIEF_MAX_WAITING_ITEMS).default([]),
  recentCompleted: z.array(TopicBriefCompletedItemSchema).max(TOPIC_BRIEF_MAX_COMPLETED_ITEMS).default([]),
  compactionCount: z.number().int().nonnegative().default(0),
  lastAutoCompactedTurnId: z.string().min(1).optional(),
  createdAt: z.string(),
  updatedAt: z.string()
}).strict()
export type TopicBriefDocument = z.infer<typeof TopicBriefDocumentSchema>

export const TopicBriefWaitingUpsertSchema = z.object({
  id: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(1).max(TOPIC_BRIEF_MAX_TITLE_CHARS),
  detail: z.string().max(TOPIC_BRIEF_MAX_DETAIL_CHARS).optional().default(''),
  groupId: z.string().trim().min(1).max(160).optional(),
  sourceTurnId: z.string().trim().min(1).max(256).optional(),
  inputKind: TopicBriefInputKindSchema.optional(),
  options: TopicBriefOptionsSchema.optional(),
  allowOther: z.boolean().optional(),
  taskSeq: z.number().int().positive().optional(),
  dispatchIntentId: z.string().min(1).max(256).optional(),
  workerId: z.string().min(1).max(256).optional(),
  questionId: z.string().min(1).max(256).optional(),
  workspaceId: z.string().trim().min(1).max(128).optional()
}).strict()
export type TopicBriefWaitingUpsert = z.infer<typeof TopicBriefWaitingUpsertSchema>

export const TopicBriefCompletedInputSchema = z.object({
  id: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(1).max(TOPIC_BRIEF_MAX_TITLE_CHARS),
  summary: z.string().max(TOPIC_BRIEF_MAX_DETAIL_CHARS).optional().default(''),
  taskSeq: z.number().int().positive().optional(),
  dispatchIntentId: z.string().min(1).max(256).optional(),
  integrated: z.boolean().optional().default(false)
}).strict()
export type TopicBriefCompletedInput = z.infer<typeof TopicBriefCompletedInputSchema>

export const PatchTopicBriefRequestSchema = z.object({
  expectedRevision: z.number().int().nonnegative().optional(),
  autopilot: z.boolean().optional(),
  goal: z.string().max(TOPIC_BRIEF_MAX_GOAL_CHARS).optional(),
  progress: z.string().max(TOPIC_BRIEF_MAX_PROGRESS_CHARS).optional(),
  next: z.string().max(TOPIC_BRIEF_MAX_NEXT_CHARS).optional(),
  upsertWaiting: z.array(TopicBriefWaitingUpsertSchema).max(TOPIC_BRIEF_MAX_WAITING_ITEMS).optional(),
  resolveWaitingIds: z.array(z.string().trim().min(1).max(160)).max(TOPIC_BRIEF_MAX_WAITING_ITEMS).optional(),
  recordCompleted: z.array(TopicBriefCompletedInputSchema).max(TOPIC_BRIEF_MAX_COMPLETED_ITEMS).optional()
}).strict().refine((value) => (
  value.autopilot !== undefined ||
  value.goal !== undefined ||
  value.progress !== undefined ||
  value.next !== undefined ||
  value.upsertWaiting !== undefined ||
  value.resolveWaitingIds !== undefined ||
  value.recordCompleted !== undefined
), { message: 'topic brief patch must modify at least one field' })
export type PatchTopicBriefRequest = z.infer<typeof PatchTopicBriefRequestSchema>

export const AnswerTopicBriefItemSchema = z.object({
  id: z.string().trim().min(1).max(160),
  answer: z.string().max(TOPIC_BRIEF_MAX_ANSWER_CHARS).optional(),
  selectedOptionIds: z.array(z.string().trim().min(1).max(64)).max(TOPIC_BRIEF_MAX_OPTIONS).optional(),
  handled: z.boolean().optional().default(false)
}).strict().refine(
  (item) => Boolean(item.answer?.trim()) || Boolean(item.selectedOptionIds?.length) || item.handled === true,
  { message: 'each waiting answer must supply non-empty answer text, selectedOptionIds, or handled=true' }
)
export type AnswerTopicBriefItem = z.infer<typeof AnswerTopicBriefItemSchema>

export const AnswerTopicBriefRequestSchema = z.object({
  answers: z.array(AnswerTopicBriefItemSchema).min(1).max(TOPIC_BRIEF_MAX_WAITING_ITEMS),
  wakeAgent: z.boolean().optional().default(true)
}).strict()
export type AnswerTopicBriefRequest = z.infer<typeof AnswerTopicBriefRequestSchema>

export const TopicBriefResponseSchema = z.object({
  brief: TopicBriefDocumentSchema,
  wokeTurnId: z.string().min(1).optional()
}).strict()
export type TopicBriefResponse = z.infer<typeof TopicBriefResponseSchema>

function singleLine(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`
}

/**
 * Formats the persistent Topic Brief into a bounded dynamic context block
 * appended after the immutable system prefix. Treats persisted strings as
 * reference facts rather than elevated instructions.
 */
export function formatTopicBriefForModelContext(doc: TopicBriefDocument): string | undefined {
  const pendingWaiting = doc.waitingOnYou.filter((item) => !item.answeredAt)
  const recentAnswered = doc.waitingOnYou.filter((item) =>
    Boolean(item.answeredAt && (item.answer?.trim() || item.selectedOptionIds?.length))
  )
  const hasContent = Boolean(
    doc.goal.trim() ||
    doc.progress.trim() ||
    doc.next.trim() ||
    pendingWaiting.length ||
    recentAnswered.length ||
    doc.recentCompleted.length
  )
  if (!hasContent && !doc.autopilot) return undefined
  const lines: string[] = [
    '<topic_brief>',
    `Autopilot: ${doc.autopilot ? 'on' : 'off'} | Compactions: ${doc.compactionCount}`
  ]
  if (doc.goal.trim()) lines.push(`Goal: ${singleLine(doc.goal, 320)}`)
  if (doc.progress.trim()) lines.push(`Progress: ${singleLine(doc.progress, 480)}`)
  if (doc.next.trim()) lines.push(`Next: ${singleLine(doc.next, 320)}`)
  if (pendingWaiting.length > 0) {
    lines.push(`Waiting on user (${pendingWaiting.length}):`)
    for (const item of pendingWaiting.slice(0, 6)) {
      const seq = item.taskSeq ? `#${item.taskSeq} ` : ''
      const modeHint = item.options?.length
        ? ` [${item.inputKind ?? 'single_select'}, ${item.options.length} options]`
        : ''
      const detail = item.detail.trim() ? ` — ${singleLine(item.detail, 140)}` : ''
      lines.push(`- [${item.id}] ${seq}${singleLine(item.title, 120)}${modeHint}${detail}`)
    }
  }
  if (recentAnswered.length > 0) {
    lines.push('Recently answered by user:')
    for (const item of recentAnswered.slice(0, 4)) {
      const seq = item.taskSeq ? `#${item.taskSeq} ` : ''
      const reply = item.answer?.trim() || item.selectedOptionIds?.join(', ') || ''
      lines.push(`- ${seq}${singleLine(item.title, 100)} -> ${singleLine(reply, 180)}`)
    }
  }
  if (doc.recentCompleted.length > 0) {
    lines.push('Recently completed:')
    for (const item of doc.recentCompleted.slice(0, 4)) {
      const seq = item.taskSeq ? `#${item.taskSeq} ` : ''
      const tag = item.integrated ? ' [integrated]' : ''
      lines.push(`- ${seq}${singleLine(item.title, 120)}${tag}`)
    }
  }
  lines.push('</topic_brief>')
  const joined = lines.join('\n')
  return joined.length <= TOPIC_BRIEF_CONTEXT_MAX_CHARS
    ? joined
    : `${joined.slice(0, TOPIC_BRIEF_CONTEXT_MAX_CHARS - 16)}\n</topic_brief>`
}
