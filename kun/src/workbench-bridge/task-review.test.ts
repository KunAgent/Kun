import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fileStateMeta } from '../adapters/tool/file-write-evidence.js'
import { CHAT_ENTRY_ID } from '../agents/agent-chat-entry.js'
import { KUN_DEFAULT_AGENT_ID as agentId } from '../contracts/agent-identities.js'
import type { TurnItem } from '../contracts/items.js'
import type { RoomRunRecord } from '../contracts/room-runs.js'
import { enqueuePrivateContinuation } from '../rooms/room-continuation-service.js'
import { putRoomDocument } from '../rooms/room-service.js'
import { confirmWorkbenchLink, requestWorkbenchCancel } from './actions.js'
import { readWorkbenchLink, updateWorkbenchLink } from './link-store.js'
import { reconcileWorkbench } from './reconcile.js'
import { workbenchFixture } from './workbench-test-support.js'
import { withTaskSource } from './task-source.js'

vi.mock('../rooms/room-continuation-service.js', () => ({ enqueuePrivateContinuation: vi.fn(async () => 'queued') }))
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { vi.clearAllMocks(); for (const fn of cleanup.splice(0)) await fn() })
const original = '实现本地排序。不要引入依赖。'
async function setup(body = original) {
  const f = await workbenchFixture({ agentId })
  cleanup.push(f.cleanup)
  const { store, room, runId, deps, bridge } = f
  const roomId = room.id
  const run = (await store.get<RoomRunRecord>('room_run', runId))!
  const message = { id: 'question', roomId, authorKind: 'user', status: 'final', body, bodyRevision: 0, messageSeq: 1,
    sourceRequestId: 'question-request', clientRequestId: 'client', attachmentIds: [], createdAt: new Date().toISOString() }
  await store.commit({ requestId: 'setup', checks: [
    { kind: 'room', id: roomId, expectedRevision: (await store.get('room', roomId))!.revision },
    { kind: 'agent_bootstrap', id: CHAT_ENTRY_ID, expectedRevision: null },
    { kind: 'room_run', id: runId, expectedRevision: run.revision },
    { kind: 'message', id: message.id, expectedRevision: null },
    { kind: 'request', id: message.sourceRequestId, expectedRevision: null }], puts: [
    { kind: 'room', id: roomId, value: { ...room, defaultMemberId: room.members[0].id } },
    { kind: 'agent_bootstrap', id: CHAT_ENTRY_ID, value: { agentId, roomId } },
    { kind: 'room_run', id: runId, roomId, value: { ...run.value, ...deps.model(), input: 'hidden context',
      requestId: message.sourceRequestId, rootRequestId: message.sourceRequestId, triggerMessageId: message.id, triggerMessageRevision: 0 } },
    { kind: 'message', id: message.id, roomId, value: message },
    { kind: 'request', id: message.sourceRequestId, roomId, value: { id: message.sourceRequestId, roomId, roomSnapshot: room,
      privateProtocol: 'direct-v1', privateRunId: runId, privateInput: 'private context', status: 'running', threadId: f.thread.id,
      message, sourceMessageId: message.id, turnId: 'turn-1' } }
  ] })
  const project = await f.makeDirectory('project')
  f.addCodeThread('existing', project)
  const task = { title: 'Sort', goal: 'Implement sort', acceptance: 'Local only', projectRoot: project }
  const { linkId } = (await f.run('create_code_task', task)).output as { linkId: string }
  const read = () => readWorkbenchLink(store, roomId, linkId)
  await confirmWorkbenchLink(bridge, roomId, linkId, { clientRequestId: 'yes', expectedRevision: (await read()).revision })
  const tick = () => reconcileWorkbench(bridge)
  await tick(); await tick()
  const thread = f.stub.threads.get((await read()).threadId!)!
  const turn = thread.turns[0]
  turn.status = 'completed'
  const path = join(project, 'sort.ts'), code = 'export const sort = (a: number[]) => a.toSorted()'
  await f.writeFile(path, code)
  const base = { kind: 'tool_result', role: 'tool', threadId: thread.id, turnId: turn.id, status: 'completed' }
  const verification = { status: 'passed', changed_files: ['sort.ts'], checks: [{ exitCode: 0, label: 'focused tests', output: 'PASS sort' }] }
  const items = [{ ...base, toolName: 'edit', toolKind: 'file_change', meta: fileStateMeta(path, code) },
    { ...base, toolName: 'verify_changes', output: verification }]
  f.stub.services.sessions.loadItems = async () => items as unknown as TurnItem[]
  deps.watchReasoner = vi.fn(async ({ material, guard }) => {
    await guard?.()
    return { verdict: 'pass' as const, reason: 'ok', findings: JSON.parse(material).criteria.map((_: string, index: number) =>
      ({ index, source: 'S1', status: 'passed', quote: 'a.toSorted()', detail: 'local' })) }
  })
  return { ...f, read, linkId, tick, target: thread, turn, verification, task, path, finish: async () => {
    await Promise.all(bridge.reviews.values()); await tick(); await tick()
    return read()
  } }
}

it('binds exact user words, checks actual files off the room lane and reports once', async () => {
  const f = await setup()
  expect(f.turn.prompt).toContain(original)
  expect(f.turn.prompt).not.toContain('context')
  expect(JSON.stringify(await f.read())).not.toContain(original)
  await f.tick()
  expect((await f.read()).status).toBe('running')
  expect(enqueuePrivateContinuation).not.toHaveBeenCalled()
  expect(await f.finish()).toMatchObject({ status: 'completed', review: { status: 'passed', total: 4, matched: 4 } })
  expect(f.deps.watchReasoner).toHaveBeenCalledTimes(1)
  expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
  const prompt = vi.mocked(enqueuePrivateContinuation).mock.calls[0][1].prompt
  for (const value of [original, 'Implement sort', 'Local only', '"status":"passed"']) expect(prompt).toContain(value)
  expect(prompt).not.toContain('a.toSorted()')
})

it('does not share the original with another account, an external harness or sibling tasks', async () => {
  const f = await setup(), link = await f.read()
  for (const model of [{ providerId: 'p1', accountId: 'different' }, { providerId: 'p1', harnessId: 'external' }]) {
    expect(await withTaskSource(f.bridge, link, f.target, model, 'goal')).toBe('goal')
  }
  await f.run('create_code_task', { ...f.task, title: 'Second' }, 'call-2')
  expect(await withTaskSource(f.bridge, link, f.target, f.deps.model(), 'goal')).toBe('goal')
})

it('does not inject secrets or trust a failed check even with a positive reviewer', async () => {
  const f = await setup('token=example-fixture')
  expect(f.turn.prompt).not.toContain('example-fixture')
  f.verification.status = 'failed'
  f.verification.checks[0].exitCode = 1
  await f.tick()
  expect((await f.read()).review?.status).toBe('checks_failed')
  expect(f.deps.watchReasoner).not.toHaveBeenCalled()
})

it('invalidates proof when the file changes during acceptance', async () => {
  const f = await setup()
  const review = f.deps.watchReasoner!
  f.deps.watchReasoner = async input => { const verdict = await review(input); await f.writeFile(f.path, 'changed'); return verdict }
  await f.tick()
  expect((await f.finish()).review?.status).toBe('stale')
})

it('never reruns a lost review claim after restart', async () => {
  const f = await setup()
  await updateWorkbenchLink(f.store, f.room.id, f.linkId, () => ({ status: 'running', review: { turnId: f.turn.id, status: 'checking' } }))
  expect((await f.finish()).review?.status).toBe('unverified')
  expect(f.deps.watchReasoner).not.toHaveBeenCalled()
  expect(f.stub.calls.enqueued).toHaveLength(1)
})

it('suppresses a late review when the user stops a task', async () => {
  const f = await setup()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const reason = f.deps.watchReasoner!
  f.deps.watchReasoner = async input => { await pending; return reason(input) }
  await f.tick()
  await requestWorkbenchCancel(f.bridge, f.room.id, f.linkId)
  release()
  expect((await f.finish()).status).toBe('cancelled')
  expect(enqueuePrivateContinuation).not.toHaveBeenCalled()
})

it('scans beyond the newest 100 settled links and never replays taken-over results', async () => {
  const f = await setup()
  await updateWorkbenchLink(f.store, f.room.id, f.linkId, () => ({ status: 'completed', reported: false }))
  const old = (await f.store.get<object>('workbench_link', f.linkId))!.value
  for (let i = 0; i < 101; i++) {
    const id = `newer-${i}`
    await putRoomDocument(f.store, 'workbench_link', id, f.room.id, { ...old, id, reported: false, userTookOver: true }, null)
  }
  f.bridge.backlogBeforeSeq = undefined
  f.bridge.backlogLoaded = false
  await f.tick(); await f.tick(); await f.tick()
  expect(enqueuePrivateContinuation).toHaveBeenCalledTimes(1)
  expect((await f.read()).reported).toBe(true)
})
