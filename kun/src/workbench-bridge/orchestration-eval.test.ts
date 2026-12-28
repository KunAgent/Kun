import { afterEach, describe, expect, it, vi } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import { readDirectMailHold, reconcileDirectMailHolds, setDirectMailHold } from '../agents/agent-direct-mail-hold.js'
import { directActivity, resumeDirectMailHold, updateDirectWorkspace } from '../agents/agent-direct-service.js'
import { LOOK_AROUND_ALLOWED_TOOLS, LOOK_AROUND_REFUSAL_MESSAGE, triggerDirectLookAround } from '../agents/agent-look-around.js'
import { AgentMemoryCoordinator } from '../agents/agent-memory-coordinator.js'
import { evaluateDecisionSalvage, isProtectedDecisionMemory, matchesExplicitDecisionText } from '../agents/agent-memory-salvage.js'
import { runAgentMemoryTidyUp } from '../agents/agent-memory-tidy-up.js'
import { REDACTED_SECRET, redactKnownSecrets } from '../config/secret-redaction.js'
import { createTurnRecord } from '../domain/turn.js'
import type { ModelClient } from '../ports/model-client.js'
import { roomActivitySummary } from '../rooms/room-activity-summary.js'
import { enqueuePrivateContinuation } from '../rooms/room-continuation-service.js'
import { createRoomReminder, fireDueRoomReminders } from '../rooms/room-reminders.js'
import type { RoomRequestState } from '../rooms/room-runtime-types.js'
import { confirmWorkbenchLink, requestWorkbenchCancel, runNowWorkbenchLink, snoozeWorkbenchLink } from './actions.js'
import { readWorkbenchLink } from './link-store.js'
import { createMockWorld, findInventedReferences, type EvalScenario } from './orchestration-eval.test-support.js'
import { reconcileWorkbench } from './reconcile.js'
import { MAX_USAGE_LIMIT_AUTO_RESUMES, classifyRecoverableUsageLimit, reconcileWaitingAndSnoozedLinks } from './usage-limit-wait.js'
import { workbenchFixture } from './workbench-test-support.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of cleanups.splice(0)) await fn()
})

const track = <T extends { cleanup: () => Promise<void> }>(resource: T): T => {
  cleanups.push(resource.cleanup)
  return resource
}

const scenarios: EvalScenario[] = [
  {
    id: 'eval-usage-limit-auto-wait-and-cap',
    title: 'enters waiting on recoverable rate/usage limit, auto-resumes on the same thread, respects retry cap, and allows manual resume/cancel',
    async run() {
      const f = track(await workbenchFixture())
      const repo = await f.makeDirectory('repo')
      const created = await f.run('create_code_task', {
        projectRoot: repo, title: 'Fix reconnect', goal: 'Stabilize SSE reconnect', acceptance: 'tests pass'
      })
      const linkId = (created.output as { linkId: string }).linkId
      await confirmWorkbenchLink(f.bridge, f.room.id, linkId, { clientRequestId: 'confirm-1', expectedRevision: 0 })
      await reconcileWorkbench(f.bridge) // create target thread
      await reconcileWorkbench(f.bridge) // admit first turn
      const running = await readWorkbenchLink(f.store, f.room.id, linkId)
      expect(running.status).toBe('queued')
      const thread = f.stub.threads.get(running.threadId!)!

      // Permanent billing/auth error never enters waiting.
      expect(classifyRecoverableUsageLimit('HTTP 402 insufficient_balance')).toBeNull()
      expect(classifyRecoverableUsageLimit('HTTP 401 invalid_api_key')).toBeNull()

      // Simulate MAX_USAGE_LIMIT_AUTO_RESUMES recoverable rate-limit failures, each auto-resuming on the same thread.
      for (let attempt = 0; attempt < MAX_USAGE_LIMIT_AUTO_RESUMES; attempt++) {
        const latestTurn = thread.turns[thread.turns.length - 1]
        latestTurn.status = 'failed'
        latestTurn.error = 'HTTP 429 rate_limit_exceeded Bearer sk-live-secret999 try again in 45 seconds'
        await reconcileWorkbench(f.bridge)
        const waiting = await readWorkbenchLink(f.store, f.room.id, linkId)
        expect(waiting.status).toBe('waiting')
        expect(waiting.waitReason).toBe('rate_limit')
        expect(waiting.waitDetail).not.toContain('sk-live-secret999')
        expect(waiting.waitDetail).toContain(REDACTED_SECRET)
        expect(f.bridge.nextWakeAt).toBeDefined()

        // Advance time past waitUntil via reconcileWaitingAndSnoozedLinks.
        const wakeAt = Date.parse(waiting.waitUntil!) + 1000
        const res = await reconcileWaitingAndSnoozedLinks(f.bridge, wakeAt)
        expect(res.active).toBe(true)
        await reconcileWorkbench(f.bridge)
        const resumed = await readWorkbenchLink(f.store, f.room.id, linkId)
        expect(resumed.threadId).toBe(running.threadId)
        expect(resumed.usageLimitRetries).toBe(attempt + 1)
        const lastEnqueued = f.stub.calls.enqueued[f.stub.calls.enqueued.length - 1]
        expect(String(lastEnqueued.request.prompt)).toContain('resumed automatically')
      }

      // Next recoverable error after hitting retry cap must fail terminally.
      const finalTurn = thread.turns[thread.turns.length - 1]
      finalTurn.status = 'failed'
      finalTurn.error = 'HTTP 429 rate_limit_exceeded retry in 60 seconds'
      await reconcileWorkbench(f.bridge)
      const exhausted = await readWorkbenchLink(f.store, f.room.id, linkId)
      expect(exhausted.status).toBe('failed')

      // Manual runNow & cancel on a waiting link.
      const created2 = await f.run('create_code_task', {
        projectRoot: repo, title: 'Wait manual', goal: 'Manual resume check'
      }, 'call-2')
      const link2 = (created2.output as { linkId: string }).linkId
      await confirmWorkbenchLink(f.bridge, f.room.id, link2, { clientRequestId: 'confirm-2', expectedRevision: 0 })
      await reconcileWorkbench(f.bridge) // create target thread
      await reconcileWorkbench(f.bridge) // admit first turn
      const q2 = await readWorkbenchLink(f.store, f.room.id, link2)
      const t2 = f.stub.threads.get(q2.threadId!)!
      t2.turns[0].status = 'failed'
      t2.turns[0].error = 'HTTP 429 usage limit resets in 30 minutes'
      await reconcileWorkbench(f.bridge)
      const w2 = await readWorkbenchLink(f.store, f.room.id, link2)
      expect(w2.status).toBe('waiting')
      const manualResumed = await runNowWorkbenchLink(f.bridge, f.room.id, link2, {
        clientRequestId: 'resume-now-2', expectedRevision: w2.revision
      })
      expect(manualResumed.status).toBe('queued')
      expect(manualResumed.usageLimitRetries).toBe(1)

      // Cancel while waiting transitions cleanly to cancelled.
      await reconcileWorkbench(f.bridge)
      const q3 = await readWorkbenchLink(f.store, f.room.id, link2)
      const t3 = f.stub.threads.get(q3.threadId!)!
      t3.turns[t3.turns.length - 1].status = 'failed'
      t3.turns[t3.turns.length - 1].error = 'HTTP 429 retry in 10 minutes'
      await reconcileWorkbench(f.bridge)
      const w3 = await readWorkbenchLink(f.store, f.room.id, link2)
      expect(w3.status).toBe('waiting')
      await requestWorkbenchCancel(f.bridge, f.room.id, link2, { clientRequestId: 'cancel-w3', expectedRevision: w3.revision })
      await reconcileWorkbench(f.bridge)
      expect((await readWorkbenchLink(f.store, f.room.id, link2)).status).toBe('cancelled')
    }
  },
  {
    id: 'eval-snooze-and-sidebar-chat-tree',
    title: 'projects derived workbench tasks into sidebar Chat Tree and suppresses snoozed attention until expiry',
    async run() {
      const f = track(await workbenchFixture())
      const repo = await f.makeDirectory('tree-repo')
      const res = await f.run('create_code_task', {
        projectRoot: repo, title: 'Ship Chat Tree', goal: 'Add sidebar tree'
      })
      const linkId = (res.output as { linkId: string }).linkId

      // Before snooze: awaiting_confirmation counts as attention in both SQLite sidebar and roomActivitySummary.
      const beforeSidebar = (await f.store.sidebarPage({ kind: 'agents' })).entries.find((e) => e.roomId === f.room.id)!
      expect(beforeSidebar.attentionCount).toBe(1)
      expect(beforeSidebar.workbenchTasks).toHaveLength(1)
      expect(beforeSidebar.workbenchTasks![0]).toMatchObject({ id: linkId, title: 'Ship Chat Tree', status: 'awaiting_confirmation' })
      expect((await roomActivitySummary(f.store, f.room.id)).attentionCount).toBe(1)

      // Snooze for 2 hours: attention badge clears in sidebar & summary, while task stays visible with snoozedUntil.
      const future = new Date(Date.now() + 2 * 60 * 60_000).toISOString()
      const snoozed = await snoozeWorkbenchLink(f.bridge, f.room.id, linkId, {
        clientRequestId: 'snooze-1', expectedRevision: 0, until: future
      })
      expect(snoozed.snoozedUntil).toBe(future)
      const snoozedSidebar = (await f.store.sidebarPage({ kind: 'agents' })).entries.find((e) => e.roomId === f.room.id)!
      expect(snoozedSidebar.attentionCount).toBe(0)
      expect(snoozedSidebar.workbenchTasks?.[0]?.snoozedUntil).toBe(future)
      expect((await roomActivitySummary(f.store, f.room.id)).attentionCount).toBe(0)

      // When snooze timer expires, reconciler clears snoozedUntil and attention resurfaces.
      await reconcileWaitingAndSnoozedLinks(f.bridge, Date.parse(future) + 1000)
      const afterExpiry = (await f.store.sidebarPage({ kind: 'agents' })).entries.find((e) => e.roomId === f.room.id)!
      expect(afterExpiry.attentionCount).toBe(1)
      expect(afterExpiry.workbenchTasks?.[0]?.snoozedUntil).toBeUndefined()
    }
  },
  {
    id: 'eval-user-takeover-corrective-refusal',
    title: 'blocks steering after user takeover with corrective next-step guidance instead of a bare error',
    async run() {
      const f = track(await workbenchFixture())
      const repo = await f.makeDirectory('takeover-repo')
      const res = await f.run('create_code_task', {
        projectRoot: repo, title: 'Refactor store', goal: 'Clean up store'
      })
      const linkId = (res.output as { linkId: string }).linkId
      await confirmWorkbenchLink(f.bridge, f.room.id, linkId, { clientRequestId: 'confirm-takeover', expectedRevision: 0 })
      await reconcileWorkbench(f.bridge)
      await reconcileWorkbench(f.bridge)
      const live = await readWorkbenchLink(f.store, f.room.id, linkId)
      const thread = f.stub.threads.get(live.threadId!)!
      thread.turns[0].status = 'running'
      await reconcileWorkbench(f.bridge)
      // User writes a newer turn directly in Code, taking over the session.
      const nextTurn = createTurnRecord({
        id: 'user-takeover-turn', threadId: thread.id, prompt: 'I will finish this manually',
        clientRequestId: 'user-manual-1', status: 'running'
      })
      nextTurn.createdAt = new Date(Date.now() + 5_000).toISOString()
      thread.turns.push(nextTurn)
      await reconcileWorkbench(f.bridge)
      const steered = await f.run('message_code_task', { linkId, message: 'Keep going on tests' }, 'call-steer')
      expect(steered.isError).toBe(true)
      expect(String((steered.output as { error: string }).error)).toContain('took over')
      expect(String((steered.output as { error: string }).error)).toMatch(/read_code_thread|ask the user/i)
    }
  },
  {
    id: 'eval-private-mail-hold-and-manual-override',
    title: 'holds background continuations during rate-limit Mail Hold, auto-releases on expiry, and clears immediately on fresh user message',
    async run() {
      const w = track(await createMockWorld())
      const first = await w.runtime.service.send(w.roomId, { clientRequestId: 'u1', body: 'Start session' })
      const settled = await w.advanceDirect(first.requestId)
      expect(settled.status).toBe('completed')

      // Set an active Mail Hold.
      const until = new Date(Date.now() + 10 * 60_000).toISOString()
      await setDirectMailHold(w.store, w.roomId, {
        until, reason: 'HTTP 429 rate_limit_exceeded', waitReason: 'rate_limit'
      })
      expect(await enqueuePrivateContinuation(w.deps, {
        threadId: settled.threadId, sourceTurnId: settled.turnId!,
        kind: 'workbench_task', key: 'bg-held-1', prompt: 'Background outcome while rate-limited.'
      })).toBe('queued')
      const contReq = (await w.store.list<RoomRequestState>('request', { roomId: w.roomId }))
        .find((r) => r.value.privateContinuation)!

      // Tick during hold: background continuation must remain queued and not admitted.
      const heldState = await w.tickDirectOnce(contReq.id)
      expect(heldState.status).toBe('pending')
      expect(heldState.turnId).toBeUndefined()

      // directActivity surfaces the active hold and heldCount.
      const activity = await directActivity(w.runtime, w.roomId)
      expect(activity.rateLimitHold).toMatchObject({ until, waitReason: 'rate_limit', heldCount: 1 })

      // Fresh manual user message immediately clears the hold and runs.
      const manual = await w.runtime.service.send(w.roomId, { clientRequestId: 'u2', body: 'Override hold now' })
      const manualDone = await w.advanceDirect(manual.requestId)
      expect(manualDone.status).toBe('completed')
      expect(await readDirectMailHold(w.store, w.roomId)).toBeNull()

      // Now the held continuation can proceed cleanly.
      const contDone = await w.advanceDirect(contReq.id)
      expect(contDone.status).toBe('completed')

      // Also verify explicit resumeDirectMailHold and expiry reconciliation.
      await setDirectMailHold(w.store, w.roomId, { until, reason: 'Quota window', waitReason: 'usage_limit' })
      expect((await resumeDirectMailHold(w.runtime, w.roomId)).cleared).toBe(true)
      await setDirectMailHold(w.store, w.roomId, { until, reason: 'Quota window 2', waitReason: 'usage_limit' })
      const reconciled = await reconcileDirectMailHolds(w.store, Date.parse(until) + 1000)
      expect(reconciled.released).toBe(true)
      expect(await readDirectMailHold(w.store, w.roomId)).toBeNull()
    }
  },
  {
    id: 'eval-queued-carry-across-reset-and-workspace-switch',
    title: 'carries queued user messages in order on context reset / workspace switch while cancelling queued reminders and revoking continuations',
    async run() {
      const w = track(await createMockWorld())
      const first = await w.runtime.service.send(w.roomId, { clientRequestId: 'seed', body: 'Initial message' })
      const source = await w.advanceDirect(first.requestId)
      expect(source.status).toBe('completed')

      // Queue two user messages, one reminder wake, and one continuation before resetting.
      const q1 = await w.runtime.service.send(w.roomId, { clientRequestId: 'q-user-1', body: 'First queued user msg' })
      const q2 = await w.runtime.service.send(w.roomId, { clientRequestId: 'q-user-2', body: 'Second queued user msg' })
      await enqueuePrivateContinuation(w.deps, {
        threadId: source.threadId, sourceTurnId: source.turnId!,
        kind: 'background_subagent', key: 'carry-cont', prompt: 'Old session continuation'
      })
      const contRow = (await w.store.list<RoomRequestState>('request', { roomId: w.roomId }))
        .find((r) => r.value.privateContinuation)!
      // Create a queued reminder request directly by firing a past reminder.
      const room = await w.runtime.service.get(w.roomId)
      const reminder = await createRoomReminder(w.store, {
        clientRequestId: 'rem-carry', roomId: w.roomId, participantAgentId: w.agentId,
        memberId: room.defaultMemberId!, note: 'Stale reminder',
        fireAt: new Date(Date.now() - 10_000).toISOString(), chainDepth: 0, createdByRunId: 'run-seed'
      })
      await fireDueRoomReminders(w.deps, w.runtime.service, new Date().toISOString())
      const remRow = (await w.store.list<RoomRequestState>('request', { roomId: w.roomId }))
        .find((r) => r.value.privateReminder?.reminderId === reminder.reminderId)!

      // Reset context + switch workspace.
      const nextDir = await w.makeProjectDir('next-workspace')
      const currentRoom = await w.runtime.service.get(w.roomId)
      await updateDirectWorkspace(w.runtime, w.roomId, {
        action: 'workspace', path: nextDir, clientRequestId: 'switch-ws', expectedRevision: currentRoom.revision
      })

      // Both user messages carried forward with fresh epoch/workspace snapshot; reminder cancelled; continuation revoked on tick.
      const carried1 = (await w.store.get<RoomRequestState>('request', q1.requestId))!.value
      const carried2 = (await w.store.get<RoomRequestState>('request', q2.requestId))!.value
      const cancelledRem = (await w.store.get<RoomRequestState>('request', remRow.id))!.value
      expect(carried1.status).toBe('pending')
      expect(carried2.status).toBe('pending')
      expect(carried1.roomSnapshot.privateWorkspace).toBe(nextDir)
      expect(carried2.roomSnapshot.privateWorkspace).toBe(nextDir)
      expect(cancelledRem.status).toBe('cancelled')

      // Advance carried user messages: both succeed on the new workspace thread.
      const done1 = await w.advanceDirect(q1.requestId)
      const done2 = await w.advanceDirect(q2.requestId)
      expect(done1.status).toBe('completed')
      expect(done2.status).toBe('completed')
      expect(done1.privateWorkspace).toBe(nextDir)
      expect(done2.threadId).toBe(done1.threadId)
      expect(done1.threadId).not.toBe(source.threadId)

      // Old continuation cancels and revokes its inbox.
      await w.tickDirectOnce(contRow.id)
      expect((await w.store.get<RoomRequestState>('request', contRow.id))!.value.status).toBe('cancelled')
      const inbox = await w.store.list<{ status: string }>('room_result_inbox', { roomId: w.roomId })
      expect(inbox[0].value.status).toBe('revoked')
    }
  },
  {
    id: 'eval-host-enforced-look-around-readonly',
    title: 'isolates Look Around onto a read-only thread and hard-refuses mutating workbench tools at the tool boundary',
    async run() {
      const repoDir = await (async () => {
        const w = track(await createMockWorld({
          model: {
            provider: 'eval-mock',
            model: 'eval-model',
            async *stream(request) {
              const results = request.history.filter((item): item is Extract<typeof item, { kind: 'tool_result' }> =>
                item.turnId === request.turnId && item.kind === 'tool_result')
              if (!results.length) {
                yield {
                  kind: 'tool_call_complete',
                  callId: 'read-notes-' + request.turnId,
                  toolName: 'read_daily_notes',
                  arguments: {}
                }
                yield { kind: 'completed', stopReason: 'tool_calls' }
                return
              }
              if (!results.some((r) => r.toolName === 'send_im_message')) {
                yield {
                  kind: 'tool_call_complete',
                  callId: 'report-' + request.turnId,
                  toolName: 'send_im_message',
                  arguments: { text: 'Patrol complete: no urgent blockers found.', phase: 'final' }
                }
                yield { kind: 'completed', stopReason: 'tool_calls' }
                return
              }
              yield { kind: 'completed', stopReason: 'stop' }
            }
          }
        }))
        const triggered = await triggerDirectLookAround(w.runtime, w.roomId, {
          clientRequestId: 'patrol-1', focus: 'check open items'
        })
        const done = await w.advanceDirect(triggered.requestId)
        expect(done.status).toBe('completed')
        const thread = (await w.harness.threads.getMetadata(done.threadId))!
        expect(thread.mode).toBe('plan')
        expect(thread.sandboxMode).toBe('read-only')
        expect(thread.roomContext?.lookAround).toBe(true)
        expect(thread.roomContext?.skillsEnabled).toBe(false)
        // Exposed tools in model request must be a strict subset of LOOK_AROUND_ALLOWED_TOOLS.
        const exposedToolNames = w.seenRequests[0].tools.map((t) => t.name)
        for (const name of exposedToolNames) {
          expect(LOOK_AROUND_ALLOWED_TOOLS).toContain(name)
        }
        expect(exposedToolNames).not.toContain('create_code_task')
        expect(exposedToolNames).not.toContain('write')
        expect(exposedToolNames).not.toContain('bash')
        return w.root
      })()
      expect(repoDir).toBeTruthy()

      // Direct boundary enforcement: even if invoked directly, write tools refuse when thread.roomContext.lookAround === true.
      const f = track(await workbenchFixture())
      const project = await f.makeDirectory('ro-proj')
      f.thread.roomContext = { ...f.thread.roomContext!, lookAround: true }
      await f.deps.threadStore.upsert(f.thread)
      const createRes = await f.run('create_code_task', { projectRoot: project, title: 'Mutate', goal: 'Should refuse' })
      expect(createRes.isError).toBe(true)
      expect((createRes.output as { error: string }).error).toBe(LOOK_AROUND_REFUSAL_MESSAGE)
      const noteRes = await f.run('add_daily_note_task', { text: 'Should refuse' })
      expect(noteRes.isError).toBe(true)
      expect((noteRes.output as { error: string }).error).toBe(LOOK_AROUND_REFUSAL_MESSAGE)
    }
  },
  {
    id: 'eval-memory-decision-salvage-and-tidy-up',
    title: 'auto-locks explicit owner decisions, routes conflicts to decision_protected review, and runs strictly tool-free Tidy-Up proposals',
    async run() {
      expect(matchesExplicitDecisionText('以后统一用中文写周报')).toBe(true)
      expect(matchesExplicitDecisionText('From now on always use pnpm')).toBe(true)
      expect(matchesExplicitDecisionText('Today is sunny')).toBe(false)
      expect(evaluateDecisionSalvage({
        type: 'decision',
        content: '以后统一用 Vitest 跑单测',
        sources: [{ trust: 'explicit-user', excerpt: '以后统一用 Vitest 跑单测' }]
      })).toEqual({ protected: true, reason: 'explicit_user_decision' })

      let tidyCallCount = 0
      const peerClient: ModelClient = {
        provider: 'tidy-mock',
        model: 'tidy-model',
        async *stream(request) {
          tidyCallCount++
          expect(request.tools).toEqual([])
          const payload = JSON.parse('text' in request.history[0] ? request.history[0].text : '{}')
          if (payload.operation === 'agent_memory_tidy_up') {
            expect(payload.memories.map((m: { type: string }) => m.type)).toEqual(['insight', 'insight'])
            yield {
              kind: 'assistant_text_delta',
              text: JSON.stringify({
                proposals: [{
                  targetId: payload.memories[0].id,
                  supportingIds: [payload.memories[1].id],
                  sourceIds: payload.memories.map((m: { evidence: { id: string }[] }) => m.evidence[0].id),
                  mergedContent: 'Both reporting requests call for links to sources.',
                  reason: 'The requests agree on source links regardless of language.'
                }]
              })
            }
            return
          }
          // Memory capture call during coordinator tick.
          const existingId = payload.existing?.[0]?.id as string | undefined
          yield {
            kind: 'assistant_text_delta',
            text: JSON.stringify({
              candidates: [{
                content: existingId ? '以后改用英文汇报' : '以后统一用中文汇报并附来源链接',
                type: 'decision',
                confidence: 0.92,
                importance: 0.85,
                tags: ['reporting'],
                sourceIds: [payload.sources[0].id],
                durability: 'durable',
                comparisons: existingId ? [{ memoryId: existingId, relation: 'update', reason: 'Updated reporting preference' }] : []
              }]
            })
          }
        }
      }

      const w = track(await createMockWorld({
        model: {
          provider: 'eval-mock',
          model: 'eval-model',
          async *stream(request) {
            const results = request.history.filter((item): item is Extract<typeof item, { kind: 'tool_result' }> =>
              item.turnId === request.turnId && item.kind === 'tool_result')
            if (!results.some((r) => r.toolName === 'send_im_message')) {
              yield {
                kind: 'tool_call_complete',
                callId: 'reply-' + request.turnId,
                toolName: 'send_im_message',
                arguments: { text: '好的，后续汇报会附来源链接。', phase: 'final' }
              }
              yield { kind: 'completed', stopReason: 'tool_calls' }
              return
            }
            yield { kind: 'completed', stopReason: 'stop' }
          }
        },
        peerModel: peerClient
      }))
      const coordinator = new AgentMemoryCoordinator(w.deps)
      cleanups.push(() => coordinator.close())
      await coordinator.tick() // establish baseline message cursor
      const sent = await w.runtime.service.send(w.roomId, { clientRequestId: 'm1', body: '以后统一用中文汇报并附来源链接' })
      await w.advanceDirect(sent.requestId)
      await coordinator.tick()
      await setImmediate()
      await coordinator.tick()

      const saved = (await w.runtime.agentMemory.list(w.agentId, {})).memories
      expect(saved).toHaveLength(1)
      expect(saved[0].memory.agentContext?.locked).toBe(true)
      expect(isProtectedDecisionMemory(saved[0].memory)).toBe(true)

      // A second conflicting update must NOT overwrite the protected decision; it routes to decision_protected review.
      const sent2 = await w.runtime.service.send(w.roomId, { clientRequestId: 'm2', body: '改用英文汇报并附来源链接' })
      await w.advanceDirect(sent2.requestId)
      await coordinator.tick()
      await setImmediate()
      await coordinator.tick()
      const candidates = await w.store.list<{ phase?: string; reason?: string; status?: string }>('agent_memory_job', { roomId: w.roomId })
      const pendingCandidates = candidates.filter((c) => c.value.phase === 'candidate' && c.value.status === 'pending')
      expect(pendingCandidates.map((c) => c.value.reason)).toContain('decision_protected')

      // Only unlocked, evidence-backed insights are reviewable. The decision must stay private.
      for (const [message, content] of [
        [sent.message, 'The Chinese report request asks for links to sources.'],
        [sent2.message, 'The English report request also asks for source links.']
      ] as const) {
        const sources = await w.runtime.agentMemory.evidence(w.agentId, w.roomId, [message.id])
        await w.memoryStore.create({ scope: 'user', type: 'insight', content, sources,
          agentContext: { schemaVersion: 1, agentId: w.agentId, sourceConversationId: w.roomId,
            shared: false, sharedConversationIds: [], sharedProjectRoots: [], locked: false } })
      }
      const beforeCount = (await w.runtime.agentMemory.list(w.agentId, {})).memories.length
      const tidy = await runAgentMemoryTidyUp(w.deps, w.agentId, 'tidy-req-1')
      expect(tidy.reviewedCount).toBe(2)
      expect(tidy.proposalsCreated).toBe(1)
      expect(tidyCallCount).toBeGreaterThanOrEqual(3)
      // Active memories unchanged until human accepts the candidate.
      expect((await w.runtime.agentMemory.list(w.agentId, {})).memories).toHaveLength(beforeCount)
      const tidyCand = (await w.store.get<{ reason: string; status: string }>('agent_memory_job', tidy.candidateIds[0]))!
      expect(tidyCand.value.status).toBe('pending')
      expect(tidyCand.value.reason).toContain('tidy_up:')

      // Tool-free guard: if a misbehaving model emits a tool call during tidy-up, abort immediately.
      const badDeps = {
        ...w.deps,
        peerModels: {
          roles: () => undefined,
          client: {
            provider: 'bad', model: 'bad',
            async *stream() {
              yield { kind: 'tool_call_complete' as const, callId: 'c1', toolName: 'bash', arguments: { command: 'rm -rf /' } }
            }
          }
        }
      }
      // Unchanged fingerprints are skipped; provide fresh reviewable evidence for this run.
      await w.memoryStore.create({ scope: 'user', type: 'insight', content: 'The updated report still cites sources.',
        sources: await w.runtime.agentMemory.evidence(w.agentId, w.roomId, [sent2.message.id]),
        agentContext: { schemaVersion: 1, agentId: w.agentId, sourceConversationId: w.roomId,
          shared: false, sharedConversationIds: [], sharedProjectRoots: [], locked: false } })
      await expect(runAgentMemoryTidyUp(badDeps, w.agentId, 'tidy-bad-tool')).rejects.toThrow('must not call tools')
    }
  },
  {
    id: 'eval-longest-first-secret-redaction',
    title: 'scrubs overlapping known secrets longest-first without leaving suffix fragments',
    async run() {
      const shortSecret = 'tok_alpha123'
      const longSecret = 'tok_alpha123_super_secret_tail_999'
      const raw = `Error calling https://api.example.com with ${longSecret} and ${shortSecret} and Bearer custom_bearer_xyz`
      const scrubbed = redactKnownSecrets(raw, [shortSecret, longSecret])
      expect(scrubbed).not.toContain('super_secret_tail_999')
      expect(scrubbed).not.toContain(shortSecret)
      expect(scrubbed).not.toContain('custom_bearer_xyz')
      expect(scrubbed).toContain(REDACTED_SECRET)
    }
  },
  {
    id: 'heldout-composite-wait-snooze-and-verified-summary',
    title: '[held-out] handles waiting -> snooze -> expiry -> manual resume -> verified completion with zero invented links',
    heldOut: true,
    async run() {
      const f = track(await workbenchFixture())
      const repo = await f.makeDirectory('heldout-app')
      const created = await f.run('create_code_task', {
        projectRoot: repo, title: 'Fix billing retry', goal: 'Add exponential backoff'
      })
      const linkId = (created.output as { linkId: string }).linkId
      await confirmWorkbenchLink(f.bridge, f.room.id, linkId, { clientRequestId: 'ho-confirm', expectedRevision: 0 })
      await reconcileWorkbench(f.bridge)
      await reconcileWorkbench(f.bridge)
      const link = await readWorkbenchLink(f.store, f.room.id, linkId)
      const thread = f.stub.threads.get(link.threadId!)!
      // Enter waiting on quota limit.
      thread.turns[0].status = 'failed'
      thread.turns[0].error = 'HTTP 429 usage_limit resets in 2 hours'
      await reconcileWorkbench(f.bridge)
      const waiting = await readWorkbenchLink(f.store, f.room.id, linkId)
      expect(waiting.status).toBe('waiting')

      // User snoozes the waiting link for 1 hour, then decides to resume immediately via runNow.
      const snoozeUntil = new Date(Date.now() + 60 * 60_000).toISOString()
      const snoozed = await snoozeWorkbenchLink(f.bridge, f.room.id, linkId, {
        clientRequestId: 'ho-snooze', expectedRevision: waiting.revision, until: snoozeUntil
      })
      expect(snoozed.snoozedUntil).toBe(snoozeUntil)
      const resumed = await runNowWorkbenchLink(f.bridge, f.room.id, linkId, {
        clientRequestId: 'ho-resume', expectedRevision: snoozed.revision
      })
      expect(resumed.status).toBe('queued')
      expect(resumed.snoozedUntil).toBeUndefined()

      await reconcileWorkbench(f.bridge)
      const latestTurn = thread.turns[thread.turns.length - 1]
      latestTurn.status = 'completed'
      f.stub.services.sessions.loadItems = async () => [{
        id: 'msg-done', turnId: latestTurn.id, threadId: thread.id, kind: 'assistant_text', status: 'completed',
        createdAt: new Date().toISOString(),
        text: `Updated backoff logic in ${repo}/retry.ts and verified unit tests.`
      }]
      await reconcileWorkbench(f.bridge)
      const finished = await readWorkbenchLink(f.store, f.room.id, linkId)
      expect(finished.status).toBe('completed')
      expect(findInventedReferences(finished.result?.finalExcerpt ?? '', [repo, `${repo}/retry.ts`])).toEqual([])
      expect(findInventedReferences('Check https://fake.example.com/pr/999', [repo])).toEqual(['https://fake.example.com/pr/999'])
    }
  },
  {
    id: 'heldout-look-around-reminder-under-mail-hold',
    title: '[held-out] defers a lookAround scheduled reminder during Mail Hold, then executes it strictly read-only after hold expires',
    heldOut: true,
    async run() {
      const w = track(await createMockWorld())
      const room = await w.runtime.service.get(w.roomId)
      const holdUntil = new Date(Date.now() + 5 * 60_000).toISOString()
      await setDirectMailHold(w.store, w.roomId, {
        until: holdUntil, reason: 'HTTP 429 cooldown', waitReason: 'rate_limit'
      })
      const reminder = await createRoomReminder(w.store, {
        clientRequestId: 'ho-patrol-rem', roomId: w.roomId, participantAgentId: w.agentId,
        memberId: room.defaultMemberId!, note: 'Morning read-only check', lookAround: true,
        fireAt: new Date(Date.now() - 5_000).toISOString(), chainDepth: 0, createdByRunId: 'run-ho'
      })
      await fireDueRoomReminders(w.deps, w.runtime.service, new Date().toISOString())
      const remReq = (await w.store.list<RoomRequestState>('request', { roomId: w.roomId }))
        .find((r) => r.value.privateReminder?.reminderId === reminder.reminderId)!
      expect(remReq.value.privateLookAround).toBeDefined()

      // Held while rate-limit Mail Hold is active.
      const stillPending = await w.tickDirectOnce(remReq.id)
      expect(stillPending.status).toBe('pending')
      expect(stillPending.turnId).toBeUndefined()

      // Release after hold expiry -> executes strictly read-only.
      await reconcileDirectMailHolds(w.store, Date.parse(holdUntil) + 1000)
      const done = await w.advanceDirect(remReq.id)
      expect(done.status).toBe('completed')
      const thread = (await w.harness.threads.getMetadata(done.threadId))!
      expect(thread.mode).toBe('plan')
      expect(thread.sandboxMode).toBe('read-only')
      expect(thread.roomContext?.lookAround).toBe(true)
      expect(w.seenRequests.every((req) => req.tools.every((t) => LOOK_AROUND_ALLOWED_TOOLS.includes(t.name as typeof LOOK_AROUND_ALLOWED_TOOLS[number])))).toBe(true)
    }
  }
]

describe('小Kun Orchestration Eval Suite', () => {
  const core = scenarios.filter((s) => !s.heldOut)
  const heldOut = scenarios.filter((s) => s.heldOut)

  describe('Core Invariants', () => {
    for (const scenario of core) {
      it(`${scenario.id}: ${scenario.title}`, () => scenario.run())
    }
  })

  describe('Held-Out Composite Scenarios', () => {
    for (const scenario of heldOut) {
      it(`${scenario.id}: ${scenario.title}`, () => scenario.run())
    }
  })
})
