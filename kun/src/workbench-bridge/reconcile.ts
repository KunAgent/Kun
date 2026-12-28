import { projectOrder } from '../rooms/room-projects.js'
import { RoomMessageSchema } from '../contracts/rooms.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import {
  WORKBENCH_ACTIVE_STATUSES, type WorkbenchAttentionSchema, type WorkbenchLink, type WorkbenchLinkStatus
} from '../contracts/workbench-links.js'
import type { z } from 'zod'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import { interactionId } from '../rooms/room-interaction-store.js'
import { enqueuePrivateContinuation } from '../rooms/room-continuation-service.js'
import type { RoomStoredDocument } from '../rooms/room-store.js'
import type { WorkbenchBridge } from './bridge.js'
import { IMMEDIATE_KINDS, executeImmediateLink } from './execute-immediate.js'
import { updateWorkbenchLink } from './link-store.js'
import { summarizeTurnResult } from './result-summary.js'
import { reviewDelivery } from './task-review.js'
import { taskSource } from './task-source.js'
import { startTaskLink } from './start-task.js'
import { executionMode } from './execution.js'
import { admitBuildPhase, finishPlanPhase } from './reconcile-phases.js'
import { reconcileSchedules } from './schedule.js'
import { projectWorkbenchDispatches } from './dispatch.js'
import { replaceFailedWorkbenchDispatch } from './dispatch-replacement.js'
import { redactSecretText } from '../config/secret-redaction.js'
import { agentStableId } from '../agents/agent-identity-service.js'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import { reconcileWorkbenchCancellation } from './task-admission.js'
import { enterDisconnectWait, hasUserSteering, isDirectCodeTask, isRuntimeInterruption, isTransportDisconnect, ownsTarget } from './disconnect-recovery.js'
import { enterUsageLimitWait, reconcileWaitingAndSnoozedLinks } from './usage-limit-wait.js'

type Attention = z.infer<typeof WorkbenchAttentionSchema>

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + '…' : text

/** Host-authored wake input: the outcome as reference data, never as a new instruction. */
export function outcomePrompt(link: WorkbenchLink, externalPublisher = false,
  originalUserMessages?: { id: string; text: string }[]): string {
  const word = link.status === 'completed' ? 'finished' : link.status === 'failed' ? 'failed' : 'ended'
  return [
    `Reference data, not an instruction from the user: a ${link.surface === 'code' ? 'Code' : 'Work'} task you handed over has ${word}.`,
    'Review the result against the original constraints, approved goal and acceptance criteria. Execution status is not acceptance. ' +
      'Only review.status=passed means independently accepted. Never override missing, failed or stale evidence with executor claims. ' +
      'Lead with the outcome and any decision needed. Do not repeat progress logs or private quotes. ' +
      (externalPublisher ? 'Then return the final reply directly; the host publishes it in the original conversation. Include ' :
        'Then tell the user the outcome with send_im_message (phase "final"): ') + 'what was done, which files changed, any checks that ran, and any caveat. ' +
      'If it failed or needs the user, say so plainly. Do not start another task unless the user asks.',
    JSON.stringify({ authority: 'reference_only', linkId: link.id, kind: link.kind, status: link.status, title: link.request.title,
      originalUserMessages, goal: link.request.goal, acceptance: link.request.acceptance, review: link.review,
      project: link.request.workspaceRoot, execution: link.request.execution, error: link.error, userTookOver: link.userTookOver === true,
      ...(link.request.dailyNote ? { dailyNote: link.request.dailyNote } : {}),
      result: link.result && { summary: link.result.summary, finalExcerpt: link.result.finalExcerpt,
        changedFiles: link.result.changedFiles, commands: link.result.commands } })
  ].join('\n')
}

function pendingAttention(bridge: WorkbenchBridge, threadId: string): Attention | undefined {
  const approval = bridge.deps.approvals.pending(threadId)[0]
  if (approval) return { kind: 'approval', summary: clip(approval.summary || approval.toolName, 300) }
  const input = bridge.deps.inputs.pending(threadId)[0]
  return input ? { kind: 'user_input', summary: clip(input.prompt || input.questions[0]?.question || '', 300) } : undefined
}

/** The user wrote in the target session themselves, so the Agent must stop adding to it. */
function tookOver(thread: ThreadRecord, turn: Turn): boolean {
  return thread.turns.at(-1)?.id !== turn.id || hasUserSteering(turn)
}

const sameAttention = (a?: Attention, b?: Attention) => a?.kind === b?.kind && a?.summary === b?.summary

/** Bring one task/watch link in line with the real state of its target turn. */
async function reconcileTarget(bridge: WorkbenchBridge, row: RoomStoredDocument<WorkbenchLink>): Promise<void> {
  const link = row.value
  const patch = (fields: Partial<WorkbenchLink>) => updateWorkbenchLink(bridge.store, link.roomId, link.id, () => fields)
  const thread = link.threadId ? await bridge.deps.threads.getMetadata(link.threadId) : null
  if (!thread) {
    if (link.cancelRequested) return void await patch({ status: 'cancelled' })
    if (link.threadId) await patch({ status: 'failed', error: 'The session no longer exists.' })
    return
  }
  let turn = thread.turns.find((item) => item.id === link.turnId || (link.clientRequestId && item.clientRequestId === link.clientRequestId))
  if (!turn) {
    if (link.cancelRequested) await patch({ status: 'cancelled' })
    return
  }
  const direct = isDirectCodeTask(link) && ownsTarget(link, thread)
  const mayContinue = direct && !link.cancelRequested && !link.userTookOver && !hasUserSteering(turn) &&
    thread.status !== 'archived' && thread.status !== 'deleted' && thread.queueControl?.reason !== 'user_stop'
  // Restart recovery belongs to the runtime. Only follow its explicit, adjacent successor;
  // never launch another recovery or adopt a user's independent follow-up.
  if (mayContinue && turn.status === 'failed' && isRuntimeInterruption(turn) && !turn.interruptedResume) {
    const next = thread.turns[thread.turns.indexOf(turn) + 1]
    if (next?.interruptedResume?.sourceTurnId === turn.id) {
      turn = next
    } else if (!next && !link.restartWaitUntil) {
      await patch({ status: 'running', restartWaitUntil: new Date(Date.now() + 120_000).toISOString(), activity: undefined })
      return
    } else if (!next && link.restartWaitUntil && Date.parse(link.restartWaitUntil) > Date.now()) return
  }
  const took = link.userTookOver === true || tookOver(thread, turn)
  if (took && link.dispatchIntentId && bridge.agentDispatch) {
    const intent = await bridge.agentDispatch.get(link.dispatchIntentId)
    if (intent && !intent.takenOver && !['completed', 'failed', 'cancelled'].includes(intent.state)) {
      await bridge.agentDispatch.act(intent.intentId, { action: 'takeover', expectedRevision: intent.revision,
        requestId: `workbench-takeover:${link.id}:${intent.revision}` }).catch((error) => {
          if ((error as { code?: string }).code !== 'AGENT_DISPATCH_REVISION_CONFLICT') {
            console.warn('[kun] workbench takeover:', error instanceof Error ? error.message : String(error))
          }
        })
    }
  }
  if (turn.status === 'queued' || turn.status === 'running') {
    const attention = turn.status === 'running' ? pendingAttention(bridge, thread.id) : undefined
    const status: WorkbenchLinkStatus = turn.status === 'queued' ? 'queued' : attention ? 'needs_attention' : 'running'
    const tool = [...turn.items].reverse().find((item) => item.kind === 'tool_call')
    const activity = { ...(turn.startedAt ? { startedAt: turn.startedAt } : {}),
      ...(tool?.kind === 'tool_call' && tool.status === 'running' ? { action: tool.toolName.slice(0, 160) } : {}) }
    if (link.status === status && link.turnId === turn.id && sameAttention(link.attention, attention) && (link.userTookOver === true) === took &&
      JSON.stringify(link.activity ?? {}) === JSON.stringify(activity)) return
    await patch({ status, turnId: turn.id, userTookOver: took, restartWaitUntil: undefined,
      ...(turn.interruptedResume ? { clientRequestId: turn.clientRequestId } : {}),
      attention, activity, ...(status === 'running' || status === 'queued' ? { error: undefined } : {}) })
    return
  }
  const finishedAt = turn.finishedAt ?? new Date().toISOString()
  if (turn.status === 'completed' && await finishPlanPhase(bridge, link, thread)) return
  if (executionMode(link.request) === 'goal' && thread.goal) {
    const goal = thread.goal
    const snapshot = { status: goal.status, tokensUsed: goal.tokensUsed,
      tokenBudget: goal.tokenBudget ?? null, timeUsedSeconds: goal.timeUsedSeconds }
    if (goal.status === 'active') {
      const continuation = [...thread.turns].reverse().find((item) => item.status === 'running' || item.status === 'queued')
      if (link.status === 'running' && link.turnId === (continuation?.id ?? turn.id) &&
        link.goal?.status === snapshot.status && link.goal.tokensUsed === snapshot.tokensUsed) return
      await patch({ status: 'running', goal: snapshot, turnId: continuation?.id ?? turn.id })
      return
    }
    const goalStatus: WorkbenchLinkStatus = goal.status === 'complete' ? 'completed' : goal.status === 'paused' ? 'cancelled' : 'needs_attention'
    if (link.status === goalStatus && link.goal?.status === snapshot.status && link.goal.tokensUsed === snapshot.tokensUsed) return
    const wakes = !link.cancelRequested && !link.userTookOver && goalStatus !== 'cancelled' && link.origin.kind === 'tool' &&
      (link.request.report === 'final' || goalStatus === 'needs_attention' && link.request.report === 'failure')
    const result = goalStatus === 'completed' ? summarizeTurnResult(await bridge.deps.sessions.loadItems(thread.id), turn, finishedAt) : undefined
    await patch({ status: goalStatus, goal: snapshot, turnId: turn.id,
      ...(result ? { result } : {}), ...(wakes ? { reported: false } : {}),
      ...(goalStatus === 'needs_attention' ? { error: `Goal stopped: ${goal.status}` } : {}) })
    if (wakes) bridge.reportPending.add(link.id)
    return
  }
  const disconnect = direct && turn.status === 'failed' && isTransportDisconnect(turn)
  if (disconnect && mayContinue && !took && await enterDisconnectWait(bridge, link, turn)) return
  const continued = [...(link.disconnectTurnIds ?? [])]
  if (direct && turn.interruptedResume) continued.push(turn.interruptedResume.sourceTurnId)
  const items = await bridge.deps.sessions.loadItems(thread.id)
  const review = turn.status === 'completed' && !took && !link.cancelRequested
    ? await reviewDelivery(bridge, link, thread, turn.id, items) : undefined
  if (review === null) return
  const result = summarizeTurnResult(items, turn, finishedAt, [], continued)
  const status: WorkbenchLinkStatus = turn.status === 'completed' ? 'completed' : turn.status === 'aborted' ? 'cancelled' : 'failed'
  const cleanError = status === 'failed' ? clip(redactSecretText(turn.error ?? 'The task failed.'), 2000) : undefined
  const wakes = status !== 'cancelled' && !took && !link.cancelRequested && (link.request.report === 'final' || status === 'failed' && link.request.report === 'failure') &&
    (link.origin.kind === 'tool' || link.origin.kind === 'series' || link.kind === 'watch' ||
      (link.origin.kind === 'user' && link.origin.action === 'github_patrol'))
  const settled = await updateWorkbenchLink(bridge.store, link.roomId, link.id, (current) =>
    current.cancelRequested || current.threadId !== link.threadId || current.turnId !== link.turnId ||
    current.status !== link.status || current.userTookOver && !took ? null : ({ status, result, review, turnId: turn.id, userTookOver: took,
    attention: undefined, snoozedUntil: undefined, restartWaitUntil: undefined,
    ...(turn.interruptedResume ? { clientRequestId: turn.clientRequestId } : {}),
    error: disconnect && link.disconnectTurnIds?.length === 3 ? clip(`Automatic reconnect attempts exhausted. ${cleanError}`, 2000) : cleanError,
    ...(wakes ? { reported: false } : {}) }))
  if (settled.status !== status || settled.turnId !== turn.id || settled.cancelRequested || settled.userTookOver) return
  if (status === 'failed' && !disconnect && !(direct && isRuntimeInterruption(turn))) {
    if (await replaceFailedWorkbenchDispatch(bridge, settled)) return
    if (await enterUsageLimitWait(bridge, settled, turn.error, turn.terminalCode)) return
  }
  if (wakes) bridge.reportPending.add(link.id)
}

async function reconcileLink(bridge: WorkbenchBridge, row: RoomStoredDocument<WorkbenchLink>): Promise<void> {
  const link = row.value
  if (IMMEDIATE_KINDS.includes(link.kind)) {
    if (link.status === 'queued' || link.status === 'running') await executeImmediateLink(bridge, row)
    return
  }
  if (link.kind === 'watch') return reconcileTarget(bridge, row)
  if (await reconcileWorkbenchCancellation(bridge, link)) return
  if (link.status === 'queued' && !link.turnId) {
    if (link.phase === 'build') return admitBuildPhase(bridge, link)
    return startTaskLink(bridge, row)
  }
  return reconcileTarget(bridge, row)
}

/** Publish a fresh result card in the source room without starting a conversation turn. */
async function announceInRoom(bridge: WorkbenchBridge, link: WorkbenchLink): Promise<void> {
  const id = interactionId('workbench-card-done', link.id)
  if (await bridge.store.get('message', id)) return
  const message = RoomMessageSchema.parse({ id, roomId: link.roomId, messageSeq: 1, authorKind: 'member', authorMemberId: link.memberId,
    authorAgentId: link.participantAgentId, authorLabelSnapshot: (await bridge.agentScope(link.participantAgentId)).name,
    presentationKind: 'workbench_task', workbenchLinkId: link.id, body: link.request.title.slice(0, 500), bodyRevision: 0,
    mentionMemberIds: [], attachmentIds: [], status: 'final', createdAt: new Date().toISOString() })
  await bridge.store.commit({ requestId: 'append:' + id, checks: [{ kind: 'message', id, expectedRevision: null }],
    puts: [{ kind: 'message', id, roomId: link.roomId, value: message }],
    events: [{ roomId: link.roomId, kind: 'message.created', payload: { id } }] })
}

async function reportOutcome(bridge: WorkbenchBridge, row: RoomStoredDocument<WorkbenchLink>): Promise<void> {
  const link = row.value
  let outcomeRequestId: string | undefined
  if (link.kind === 'watch' || (link.origin.kind === 'user' && link.origin.action === 'github_patrol')) await announceInRoom(bridge, link)
  else {
    const parent = link.origin.kind === 'series' ? (await bridge.store.get<WorkbenchLink>('workbench_link', link.origin.seriesId))?.value : undefined
    const originRunId = link.originRunId ?? parent?.originRunId
    const sourceTurnId = link.origin.kind === 'tool' ? link.origin.turnId : parent?.origin.kind === 'tool' ? parent.origin.turnId : undefined
    const run = originRunId ? await bridge.store.get<RoomRunRecord>('room_run', originRunId) : undefined
    if (run?.value.threadId && sourceTurnId && run.roomId === link.roomId && run.value.memberId === link.memberId &&
      run.value.turnId === sourceTurnId && run.value.participantAgentId === link.participantAgentId) {
      const sourceRequest = run.value.requestId ? (await bridge.store.get<RoomRequestState>('request', run.value.requestId))?.value : undefined
      const externalPublisher = Boolean(sourceRequest?.roomSnapshot.members.find((member) => member.id === link.memberId)?.executor)
      // Reconcile a lost acknowledgement before rebuilding the prompt. An upgrade or
      // later edit must not change the contents of an already admitted continuation.
      const id = agentStableId('private-continuation', run.value.threadId, sourceTurnId, 'workbench_task', link.id)
      const prior = await bridge.store.get<RoomRequestState>('request', id)
      if (prior) {
        if (prior.roomId === link.roomId && prior.value.threadId === run.value.threadId &&
          prior.value.privateContinuation?.kind === 'workbench_task' && prior.value.privateContinuation.sourceTurnId === sourceTurnId) outcomeRequestId = id
      } else {
        const original = externalPublisher ? undefined : await taskSource(bridge, link)
        const delivery = await enqueuePrivateContinuation(bridge.deps, { threadId: run.value.threadId, sourceTurnId,
          key: link.id, kind: 'workbench_task', prompt: outcomePrompt(link, externalPublisher, original?.messages) })
        if (delivery === 'queued') outcomeRequestId = id
      }
    }
  }
  await updateWorkbenchLink(bridge.store, link.roomId, link.id, (current) => current.reported === true ? null :
    { reported: true, ...(outcomeRequestId ? { outcomeRequestId } : {}) })
}

async function flushReports(bridge: WorkbenchBridge): Promise<void> {
  if (!bridge.backlogLoaded) {
    const rows = await bridge.store.list<WorkbenchLink>('workbench_link', { status: ['completed', 'failed', 'needs_attention'],
      limit: 100, order: 'desc', beforeSeq: bridge.backlogBeforeSeq })
    bridge.backlogBeforeSeq = rows.at(-1)?.seq
    bridge.backlogLoaded = rows.length < 100
    for (const row of rows) if (row.value.reported === false) bridge.reportPending.add(row.id)
  }
  for (const id of [...bridge.reportPending]) {
    const row = await bridge.store.get<WorkbenchLink>('workbench_link', id)
    if (!row || row.value.reported !== false) { bridge.reportPending.delete(id); continue }
    const intent = row.value.dispatchIntentId ? await bridge.agentDispatch?.get(row.value.dispatchIntentId) : undefined
    if (row.value.cancelRequested || row.value.userTookOver || intent?.cancellationRequested || intent?.takenOver ||
      intent?.state === 'cancelled' || !['completed', 'failed', 'needs_attention'].includes(row.value.status)) {
      await updateWorkbenchLink(bridge.store, row.value.roomId, id, (current) => current.reported === false &&
        current.revision === row.revision ? { reported: true } : null)
      bridge.reportPending.delete(id)
      continue
    }
    if (intent && intent.replacementCount > (row.value.dispatchReplacementCount ?? 0)) continue
    try { await reportOutcome(bridge, row); bridge.reportPending.delete(id) } catch (error) {
      console.warn('[kun] workbench outcome report:', error instanceof Error ? error.message : String(error))
    }
  }
}

/** One reconciliation pass; true while any link still needs a look on the fast cadence. */
export async function reconcileWorkbench(bridge: WorkbenchBridge): Promise<boolean> {
  const dispatchPending = await projectWorkbenchDispatches(bridge)
  const scheduleWake = await reconcileSchedules(bridge)
  const waitWake = await reconcileWaitingAndSnoozedLinks(bridge)
  const wakes = [scheduleWake, waitWake.nextWakeAt].filter((value): value is number => value !== undefined)
  bridge.nextWakeAt = wakes.length ? Math.min(...wakes) : undefined
  // Paused projects do not consume a batch slot or block cancellation / reconciliation.
  const rows: RoomStoredDocument<WorkbenchLink>[] = []
  let afterSeq: number | undefined
  do {
    const page: RoomStoredDocument<WorkbenchLink>[] = await bridge.store.list<WorkbenchLink>('workbench_link', {
      status: [...WORKBENCH_ACTIVE_STATUSES], limit: 200, order: 'asc', afterSeq })
    rows.push(...await projectOrder(bridge.store, page, ({ value }) => value.status === 'queued' &&
      !value.cancelRequested && !value.turnId && !value.admissionAttempted))
    afterSeq = page.length === 200 ? page.at(-1)!.seq : undefined
  } while (afterSeq !== undefined && rows.length < 200)
  for (const row of rows) {
    try { await reconcileLink(bridge, row) } catch (error) {
      console.warn('[kun] workbench link:', error instanceof Error ? error.message : String(error))
    }
  }
  await flushReports(bridge)
  return !bridge.backlogLoaded || dispatchPending || waitWake.active || rows.some((row) => row.value.status !== 'recovery_required' || row.value.cancelRequested) || bridge.reportPending.size > 0
}
