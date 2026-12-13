import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeModel, makeHarness } from '../../tests/loop-test-harness.js'
import { AgentDispatchService } from '../delegation/agent-dispatch-service.js'
import { createTurnRecord } from '../domain/turn.js'
import { enqueuePrivateContinuation } from '../rooms/room-continuation-service.js'
import { workbenchExecutionControl } from '../server/runtime-workbench-execution.js'
import { TurnConflictError } from '../services/turn-service.js'
import { requestWorkbenchCancel, runNowWorkbenchLink } from './actions.js'
import { WorkbenchBridge } from './bridge.js'
import { dispatchFixture } from './dispatch-test-support.js'
import { reconcileWorkbench } from './reconcile.js'
import { reconcileWaitingAndSnoozedLinks } from './usage-limit-wait.js'

vi.mock('../rooms/room-continuation-service.js', () => ({ enqueuePrivateContinuation: vi.fn(async () => 'queued') }))
beforeEach(() => { vi.mocked(enqueuePrivateContinuation).mockClear() })

async function dispatched(code = 'stream_disconnected', selection: 'user' | 'auto' = 'user') {
  const f = await dispatchFixture('approve-for-me')
  const created = await f.create({ agentSelection: selection, acceptance: 'Tests pass.' })
  await f.start()
  const link = async () => (await f.link(created.linkId)).value
  const initial = await link()
  const thread = f.stub.threads.get(initial.threadId!)!
  const source = thread.turns[0]
  Object.assign(source, { status: 'failed', terminalCode: code, error: 'Connection interrupted', finishedAt: new Date().toISOString() })
  const stopped = vi.fn(async () => true)
  f.deps.proveStopped = stopped
  const runTurn = vi.fn(async (threadId: string, turnId: string) => {
    const turn = f.stub.threads.get(threadId)!.turns.find((entry) => entry.id === turnId)!
    turn.status = 'running'
  })
  f.deps.runTurn = runTurn
  const start = vi.fn(async (input: Parameters<typeof f.stub.services.turns.enqueueTurn>[0],
    options: { onAdmitted?: (receipt: { threadId: string; turnId: string }) => void }) => {
    const receipt = await f.stub.services.turns.enqueueTurn(input)
    options.onAdmitted?.(receipt)
    return receipt
  })
  Object.assign(f.deps.turns, { startTurn: start })
  const resume = async () => {
    const due = Date.parse((await link()).waitUntil!)
    await reconcileWaitingAndSnoozedLinks(f.bridge, due)
    await reconcileWorkbench(f.bridge)
  }
  return { ...f, ...created, initial, source, target: thread, current: link, stopped, startResume: start, runTurn, resume }
}

describe('private Code task disconnect recovery', () => {
  it('runs the new admission through TurnService and AgentLoop after a mid-stream disconnect', async () => {
    const f = await dispatchFixture('approve-for-me')
    const chunks: Parameters<typeof makeFakeModel>[0] = [
      { kind: 'assistant_text_delta', text: 'Partial answer' },
      { kind: 'error', message: 'stream closed before response.completed', code: 'stream_disconnected' }
    ]
    const h = makeHarness(makeFakeModel(chunks))
    const runTurn = vi.fn((threadId: string, turnId: string) => h.loop.runTurn(threadId, turnId))
    const { proveStopped } = workbenchExecutionControl({ threads: h.threads, turns: h.turns, sessions: h.sessionStore,
      backgroundShells: { listSessions: () => [], stopSession: vi.fn(), stopThread: vi.fn() } })
    Object.assign(f.deps, { threads: h.threads, turns: h.turns, sessions: h.sessionStore, runTurn, proveStopped })
    const { linkId, dispatchIntentId } = await f.create({ agentSelection: 'user' })
    await f.start()
    const initial = (await f.link(linkId)).value
    const threadId = initial.threadId!
    expect(await h.turns.startNextQueuedTurn(threadId)).toMatchObject({ turnId: initial.turnId })
    expect(await h.loop.runTurn(threadId, initial.turnId!)).toBe('failed')
    await reconcileWorkbench(f.bridge)
    const waiting = (await f.link(linkId)).value
    expect(waiting).toMatchObject({ status: 'waiting', waitReason: 'disconnect' })
    expect(enqueuePrivateContinuation).not.toHaveBeenCalled()

    chunks.splice(0, chunks.length, { kind: 'assistant_text_delta', text: 'Finished after reconnect.' },
      { kind: 'completed', stopReason: 'stop' })
    await reconcileWaitingAndSnoozedLinks(f.bridge, Date.parse(waiting.waitUntil!))
    await reconcileWorkbench(f.bridge)
    const resumed = (await f.link(linkId)).value
    expect(runTurn).toHaveBeenCalledExactlyOnceWith(threadId, resumed.turnId)
    expect(await runTurn.mock.results[0].value).toBe('completed')
    await reconcileWorkbench(f.bridge)
    await f.service.reconcile()
    expect((await h.threads.getMetadata(threadId))?.turns.map(turn => turn.status)).toEqual(['failed', 'completed'])
    expect((await f.link(linkId)).value).toMatchObject({ status: 'completed', reported: true,
      result: { summary: 'Finished after reconnect.' } })
    expect(await f.intent(dispatchIntentId)).toMatchObject({ state: 'completed', target: { threadId, turnId: resumed.turnId } })
    expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
  })

  it('keeps the dispatch live across a restart and reports the resumed result exactly once', async ({ onTestFinished }) => {
    const f = await dispatched()
    await reconcileWorkbench(f.bridge)
    const waiting = await f.current()
    expect(waiting).toMatchObject({ status: 'waiting', waitReason: 'disconnect', turnId: f.source.id })
    expect(waiting.finishedAt).toBeUndefined()
    expect(waiting.reported).toBeUndefined()
    expect(f.bridge.nextWakeAt).toBe(Date.parse(waiting.waitUntil!))
    await f.service.reconcile()
    expect(await f.intent(f.dispatchIntentId)).toMatchObject({ state: 'running', replacementCount: 0 })
    expect(enqueuePrivateContinuation).not.toHaveBeenCalled()

    await f.service.stop()
    const service = new AgentDispatchService({ store: f.intentStore, applicationSessionId: 'new-session', now: () => f.clock.now })
    const restarted = new WorkbenchBridge(f.deps, f.bridge.service, () => {})
    restarted.attach({ agentDispatch: service })
    onTestFinished(() => service.stop())
    await service.start()
    const due = Date.parse(waiting.waitUntil!)
    await reconcileWaitingAndSnoozedLinks(restarted, due - 1)
    expect((await f.current()).status).toBe('waiting')
    await reconcileWaitingAndSnoozedLinks(restarted, due)
    await reconcileWorkbench(restarted)
    await reconcileWorkbench(restarted)
    const resumed = await f.current()
    expect(f.startResume).toHaveBeenCalledTimes(1)
    expect(f.startResume).toHaveBeenCalledWith(expect.objectContaining({ threadId: f.target.id,
      request: expect.objectContaining({ prompt: expect.stringContaining('Tests pass.'), clientRequestId: resumed.clientRequestId,
        enqueueIfBusy: false, ...f.initial.dispatchAuthority }) }), expect.objectContaining({ expectedLatestFailedTurnId: f.source.id }))
    expect(f.runTurn).toHaveBeenCalledExactlyOnceWith(f.target.id, resumed.turnId)
    expect(f.stopped).toHaveBeenCalledWith(f.target.id, f.source.id)
    expect(f.stub.calls.created).toHaveLength(1)
    expect(resumed).toMatchObject({ status: 'running', threadId: f.target.id, turnId: 'turn-2' })
    expect(resumed.clientRequestId).not.toBe(f.initial.clientRequestId)
    expect(resumed.usageLimitRetries).toBeUndefined()
    expect(enqueuePrivateContinuation).not.toHaveBeenCalled()
    f.stub.services.sessions.loadItems = async () => [
      { turnId: f.source.id, kind: 'tool_call', toolName: 'edit', toolKind: 'file_change', arguments: { path: 'before.ts' }, status: 'completed' },
      { turnId: resumed.turnId, kind: 'assistant_text', text: 'Verified after reconnect.' }
    ]
    f.target.turns.at(-1)!.status = 'completed'
    await reconcileWorkbench(restarted)
    await reconcileWorkbench(restarted)
    await service.reconcile()
    expect(await f.current()).toMatchObject({ status: 'completed', reported: true,
      result: { summary: 'Verified after reconnect.', changedFiles: ['before.ts'] } })
    expect(await service.get(f.dispatchIntentId)).toMatchObject({ state: 'completed', target: { turnId: resumed.turnId } })
    expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
    expect(vi.mocked(enqueuePrivateContinuation).mock.calls[0][1].prompt).toContain('Verified after reconnect.')
  })

  it('backs off for 15/60/180 seconds then reports the failure without swapping the Agent', async () => {
    const f = await dispatched('codex_websocket_interrupted', 'auto')
    for (const delay of [15_000, 60_000, 180_000]) {
      const before = Date.now()
      await reconcileWorkbench(f.bridge)
      const due = Date.parse((await f.current()).waitUntil!)
      expect(due).toBeGreaterThanOrEqual(before + delay)
      expect(due).toBeLessThanOrEqual(Date.now() + delay)
      await f.resume()
      Object.assign(f.target.turns.at(-1)!, { status: 'failed', terminalCode: 'stream_read_error', error: 'Connection lost' })
    }
    await reconcileWorkbench(f.bridge)
    expect(await f.current()).toMatchObject({ status: 'failed', reported: true })
    expect(f.startResume).toHaveBeenCalledTimes(3)
    expect(f.runTurn).toHaveBeenCalledTimes(3)
    expect(new Set(f.target.turns.map((turn) => turn.clientRequestId)).size).toBe(4)
    expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
  })

  it.each(['takeover', 'stop', 'busy', 'deleted', 'revoked', 'user_stop'] as const)('does not race %s during backoff', async (reason) => {
    const f = await dispatched('stream_idle_timeout')
    await reconcileWorkbench(f.bridge)
    expect((await f.current()).status).toBe('waiting')
    if (reason === 'takeover') f.target.turns.push(createTurnRecord({ id: 'manual', threadId: f.target.id, prompt: 'Continue', status: 'running' }))
    if (reason === 'stop') {
      await requestWorkbenchCancel(f.bridge, f.room.id, f.linkId)
      await f.service.reconcile()
    }
    if (reason === 'busy') f.stopped.mockResolvedValue(false)
    if (reason === 'deleted') f.stub.threads.delete(f.target.id)
    if (reason === 'user_stop') Object.assign(f.target, { queueControl: { reason: 'user_stop' } })
    if (reason === 'revoked') vi.spyOn(f.bridge, 'agentScope').mockRejectedValue(new Error('Agent disabled'))
    await f.resume()
    expect(f.stub.calls.created).toHaveLength(1)
    expect(f.stub.calls.enqueued).toHaveLength(1)
    expect(f.stub.calls.interrupted).toHaveLength(0)
    expect(f.runTurn).not.toHaveBeenCalled()
    if (reason === 'takeover' || reason === 'stop' || reason === 'user_stop') {
      expect((await f.current()).status).toBe('cancelled')
      expect(enqueuePrivateContinuation).not.toHaveBeenCalled()
    }
  })

  it.each(['ready', 'moved', 'removed'] as const)('only resumes in the original isolated worktree: %s', async (state) => {
    const f = await dispatchFixture('approve-for-me')
    const path = await f.makeDirectory('checkout')
    const record = { workspaceId: 'tws_original', ownerThreadId: '', sourceRoot: f.project, path, isolation: 'worktree', state: 'ready' }
    const create = vi.fn(({ ownerThreadId }: { ownerThreadId: string }) => Object.assign(record, { ownerThreadId }))
    const get = vi.fn((): typeof record | undefined => record)
    f.bridge.attach({ taskWorkspaces: { create, get } as never })
    const { linkId } = await f.create({ isolation: 'worktree', agentSelection: 'user' })
    await f.start()
    await reconcileWorkbench(f.bridge)
    const target = f.stub.threads.get(record.ownerThreadId)!
    expect(target.workspace).toBe(path)
    Object.assign(target.turns[0], { status: 'failed', terminalCode: 'stream_disconnected' })
    await reconcileWorkbench(f.bridge)
    const waiting = (await f.link(linkId)).value
    expect(waiting.waitReason).toBe('disconnect')
    if (state === 'moved') record.path = f.project
    if (state === 'removed') get.mockImplementation(() => undefined)
    f.deps.proveStopped = async () => true
    const start = vi.fn(f.stub.services.turns.enqueueTurn)
    Object.assign(f.deps.turns, { startTurn: start })
    await reconcileWaitingAndSnoozedLinks(f.bridge, Date.parse(waiting.waitUntil!))
    await reconcileWorkbench(f.bridge)
    expect(create).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(state === 'ready' ? 1 : 0)
    if (state !== 'ready') expect((await f.link(linkId)).value).toMatchObject({ status: 'failed', reported: true })
  })

  it('does not queue or dispatch after a conflict at the admission fence', async () => {
    const f = await dispatched()
    await reconcileWorkbench(f.bridge)
    f.startResume.mockRejectedValueOnce(new TurnConflictError('newer turn'))
    await f.resume()
    await reconcileWorkbench(f.bridge)
    expect(f.runTurn).not.toHaveBeenCalled()
    expect(f.target.turns).toHaveLength(1)
    expect(await f.current()).toMatchObject({ status: 'failed', reported: true })
  })

  it('settles a rejected launch instead of leaving the resumed turn running forever', async () => {
    const f = await dispatched()
    await reconcileWorkbench(f.bridge)
    const finishTurn = vi.fn(async (input: Parameters<typeof f.deps.turns.finishTurn>[0]) => {
      Object.assign(f.target.turns.at(-1)!, { status: input.status, terminalCode: input.code, error: input.error })
    })
    Object.assign(f.deps.turns, { finishTurn })
    f.runTurn.mockRejectedValueOnce(new Error('executor unavailable'))
    await f.resume()
    await reconcileWorkbench(f.bridge)
    expect(finishTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ threadId: f.target.id,
      turnId: 'turn-2', status: 'failed', code: 'continuation_launch_failed' }))
    expect(await f.current()).toMatchObject({ status: 'failed', reported: true })
    expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
  })

  it('recovers the exact manual resume receipt after a lost response', async () => {
    const f = await dispatched('stream_truncated')
    await reconcileWorkbench(f.bridge)
    const row = await f.link(f.linkId)
    await runNowWorkbenchLink(f.bridge, f.room.id, f.linkId, { expectedRevision: row.revision, clientRequestId: 'now' })
    f.startResume.mockImplementationOnce(async (input, options) => {
      const receipt = await f.stub.services.turns.enqueueTurn(input)
      options.onAdmitted?.(receipt)
      throw new Error('receipt lost')
    })
    await reconcileWorkbench(f.bridge)
    await reconcileWorkbench(f.bridge)
    await reconcileWorkbench(f.bridge)
    expect(f.startResume).toHaveBeenCalledTimes(1)
    expect(f.runTurn).toHaveBeenCalledExactlyOnceWith(f.target.id, 'turn-2')
    expect(await f.current()).toMatchObject({ turnId: 'turn-2', status: 'running' })
  })

  it.each(['owner_lease_expired', 'orphaned_after_restart'])('follows only the runtime successor of %s', async (code) => {
    const f = await dispatched(code)
    await reconcileWorkbench(f.bridge)
    expect(enqueuePrivateContinuation).not.toHaveBeenCalled()
    f.target.turns.push(createTurnRecord({ id: 'runtime-resume', threadId: f.target.id, prompt: 'Resume', status: 'running',
      interruptedResume: { sourceTurnId: f.source.id } }))
    await reconcileWorkbench(f.bridge)
    expect(await f.current()).toMatchObject({ status: 'running', turnId: 'runtime-resume' })
    f.target.turns.at(-1)!.status = 'completed'
    await reconcileWorkbench(f.bridge)
    expect(await f.current()).toMatchObject({ status: 'completed', reported: true })
    expect(f.startResume).not.toHaveBeenCalled()
    expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
  })

  it('does not infer a transport failure from arbitrary provider text', async () => {
    const f = await dispatched('authentication_failed')
    f.source.error = 'HTTP 401: stream disconnected'
    await reconcileWorkbench(f.bridge)
    expect(await f.current()).toMatchObject({ status: 'failed', reported: true })
    expect(f.startResume).not.toHaveBeenCalled()
  })
})
