import {
  PatchTopicBriefRequestSchema,
  TOPIC_BRIEF_MAX_COMPLETED_ITEMS,
  TOPIC_BRIEF_MAX_DETAIL_CHARS,
  TOPIC_BRIEF_MAX_GOAL_CHARS,
  TOPIC_BRIEF_MAX_NEXT_CHARS,
  TOPIC_BRIEF_MAX_OPTION_DESC_CHARS,
  TOPIC_BRIEF_MAX_OPTION_LABEL_CHARS,
  TOPIC_BRIEF_MAX_OPTIONS,
  TOPIC_BRIEF_MAX_PROGRESS_CHARS,
  TOPIC_BRIEF_MAX_TITLE_CHARS,
  TOPIC_BRIEF_MAX_WAITING_ITEMS
} from '../contracts/topic-brief.js'
import type { TopicBriefService } from '../services/topic-brief-service.js'

/**
 * Dynamic Chief role guidance injected ONLY when Autopilot (AUTO / 托管模式) is
 * turned on for the current conversation topic. Placed after the stable system
 * prefix so prompt cache fingerprints remain untouched.
 */
export const AUTOPILOT_CHIEF_ROLE_GUIDANCE = [
  'You are the Chief orchestrator of this Autopilot ("AUTO" / 托管模式) wishing-well topic.',
  '- Treat this conversation as a continuous wishing well: answer pure status/product questions directly, NEVER modify repository files directly in this main conversation.',
  '- Route every actionable request into one of two tracks:',
  '  A. Concrete bugfix, clear tweak, or already-decided work: dispatch immediately with `worker_create` / `worker_create_batch` (`taskKind: "implement"`, `workspace: { isolation: "worktree" }`) and clear acceptance constraints.',
  '  B. Open-ended feature, product/UX tradeoff, or research request ("调研", "出方案", "怎么做", ambiguous scope): run a 2-stage flow:',
  '     1) Dispatch a read-only research task first via `worker_create` with `taskKind: "research"` and `artifactPath: ".kun/research/<slug>.md"`. State clearly in chat which `#seq` was dispatched, that this round produces only a plan/report without editing code, and the key questions to clarify — then end your turn.',
  '     2) When the research worker finishes: inspect its report against the acceptance criteria and record `worker_verdict` with evidence. NEVER call `workspace_integrate` for research tasks. If incomplete or unsupported, report the gaps instead of passing it. Only after acceptance, summarize findings with the `.kun/research/<slug>.md` path, and write ONLY the 2–4 product/scope tradeoffs that genuinely need user confirmation into one `topic_brief_update({ upsertWaiting: [...] })` call using `inputKind: "single_select"` or `"multi_select"` with `options` (mark 1 option `recommended: true` per question, keep implementation minutiae out of user choices). End your turn without locking the chat.',
  '     3) When woken by the user\'s Topic Brief decision answers: dispatch `worker_create` with `taskKind: "implement"`, `parentTaskSeq: <research #seq>`, `context.files: [artifactPath]`, and the confirmed choices in `context.constraints`.',
  '- Keep the Topic Brief current via `topic_brief_update` (goal, progress, next, waitingOnYou). Tell the user concisely which `#seq` task was dispatched, then end your turn immediately so the conversation stays unblocked.',
  '- When woken by a `worker_update` for an `implement` task:',
  '  1. Check the report (`worker_status` / `worker_read`) and actual changes against the dispatch acceptance criteria.',
  '  2. Run approved `workspace_run_checks` when configured. Use `review_request` for an alternate harness when available (if `no_reviewer` or `same_harness`, verify the diff/output yourself). If review is pending, end the turn without polling. On review return, assess the findings instead of requesting another review of the same revision.',
  '  3. For incomplete work or failed checks or review, record `worker_verdict` with the gaps, not a pass. If authorized, send concrete revision instructions with `worker_send` (at most 3 revision rounds per task; after 3 failed rounds, stop patching in place, record the blocker via `topic_brief_update`, and report clearly).',
  '  4. Only when acceptance criteria, checks and review pass, record `worker_verdict` with `status: "passed"`. Confirm the verdict before calling `workspace_integrate` for the matching isolated worktree within existing Autopilot authority. Respect refusals and pending user decisions; never `git push` unless explicitly asked. Update `topic_brief_update` and summarize acceptance and the actual integration outcome separately.'
].join('\n')

export const AUTOPILOT_BRIDGED_GUIDANCE = [
  '<kun_autopilot_mode>',
  AUTOPILOT_CHIEF_ROLE_GUIDANCE,
  '</kun_autopilot_mode>'
].join('\n')

export const TOPIC_BRIEF_UPDATE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    goal: { type: 'string', maxLength: TOPIC_BRIEF_MAX_GOAL_CHARS },
    progress: { type: 'string', maxLength: TOPIC_BRIEF_MAX_PROGRESS_CHARS },
    next: { type: 'string', maxLength: TOPIC_BRIEF_MAX_NEXT_CHARS },
    upsertWaiting: {
      type: 'array',
      maxItems: TOPIC_BRIEF_MAX_WAITING_ITEMS,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 160 },
          title: { type: 'string', maxLength: TOPIC_BRIEF_MAX_TITLE_CHARS },
          detail: { type: 'string', maxLength: TOPIC_BRIEF_MAX_DETAIL_CHARS },
          groupId: { type: 'string', maxLength: 160 },
          inputKind: { type: 'string', enum: ['text', 'single_select', 'multi_select'] },
          options: {
            type: 'array',
            maxItems: TOPIC_BRIEF_MAX_OPTIONS,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 64 },
                label: { type: 'string', maxLength: TOPIC_BRIEF_MAX_OPTION_LABEL_CHARS },
                description: { type: 'string', maxLength: TOPIC_BRIEF_MAX_OPTION_DESC_CHARS },
                recommended: { type: 'boolean' }
              },
              required: ['id', 'label'],
              additionalProperties: false
            }
          },
          allowOther: { type: 'boolean' },
          taskSeq: { type: 'integer', minimum: 1 },
          dispatchIntentId: { type: 'string', maxLength: 256 },
          workerId: { type: 'string', maxLength: 256 },
          workspaceId: { type: 'string', maxLength: 128 }
        },
        required: ['title'],
        additionalProperties: false
      }
    },
    resolveWaitingIds: {
      type: 'array',
      maxItems: TOPIC_BRIEF_MAX_WAITING_ITEMS,
      items: { type: 'string', maxLength: 160 }
    },
    recordCompleted: {
      type: 'array',
      maxItems: TOPIC_BRIEF_MAX_COMPLETED_ITEMS,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: TOPIC_BRIEF_MAX_TITLE_CHARS },
          summary: { type: 'string', maxLength: TOPIC_BRIEF_MAX_DETAIL_CHARS },
          taskSeq: { type: 'integer', minimum: 1 },
          dispatchIntentId: { type: 'string', maxLength: 256 },
          integrated: { type: 'boolean' }
        },
        required: ['title'],
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
}

export type TopicBriefToolExecutionMeta = {
  turnId?: string
  toolCallId?: string
}

export async function executeTopicBriefUpdateTool(
  service: TopicBriefService | undefined,
  threadId: string,
  rawArgs: unknown,
  meta?: TopicBriefToolExecutionMeta
): Promise<{ ok: boolean; brief?: unknown; error?: string }> {
  if (!service) return { ok: false, error: 'Topic brief service is unavailable.' }
  const raw = rawArgs && typeof rawArgs === 'object' ? { ...(rawArgs as Record<string, unknown>) } : {}
  // The model cannot toggle `autopilot` itself; only the user controls that switch.
  delete raw.autopilot
  delete raw.expectedRevision
  if (Array.isArray(raw.upsertWaiting)) {
    const defaultGroupId = meta?.toolCallId
      ? `grp_${meta.toolCallId}`
      : meta?.turnId
        ? `grp_${meta.turnId}`
        : undefined
    const hasStructuredItems = raw.upsertWaiting.some((entry) =>
      Boolean(entry && typeof entry === 'object' && Array.isArray((entry as { options?: unknown }).options) && (entry as { options: unknown[] }).options.length > 0)
    )
    raw.upsertWaiting = raw.upsertWaiting.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
      const item = { ...(entry as Record<string, unknown>) }
      // Host always owns sourceTurnId so the model cannot attach cards to arbitrary turns.
      delete item.sourceTurnId
      if (meta?.turnId) item.sourceTurnId = meta.turnId
      if (hasStructuredItems && !item.groupId && defaultGroupId) {
        item.groupId = defaultGroupId
      }
      return item
    })
  }
  const parsed = PatchTopicBriefRequestSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join('; ') }
  }
  const brief = await service.patch(threadId, parsed.data)
  return { ok: true, brief }
}
