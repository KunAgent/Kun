import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentIdentityService } from '../agents/agent-identity-service.js'
import { quickCreateAgent } from '../agents/agent-chat-entry.js'
import { privateRequestCanRun } from '../agents/agent-lifecycle-state.js'
import { KUN_DEFAULT_AGENT_ID } from '../contracts/agent-identities.js'
import { RoomProjectSchema, type Room, type RoomMessage } from '../contracts/rooms.js'
import { workbenchFixture, type WorkbenchFixture } from '../workbench-bridge/workbench-test-support.js'
import { createWorkbenchLink, updateWorkbenchLink } from '../workbench-bridge/link-store.js'
import { acceptWorkbenchResult } from '../workbench-bridge/actions.js'
import { putRoomDocument } from './room-service.js'
import { kunRoomId, projectDetail, projectInbox, projectOrder, projectTurnContext, sharedProjects } from './room-projects.js'
import { localBriefDay, projectNotice, publishProjectBriefs } from './room-project-briefs.js'
import { createProjectExplanation, explainProjectChoice, handoffProject } from './room-project-actions.js'
import type { RoomRequestState } from './room-runtime-types.js'

let f: WorkbenchFixture
let agents: AgentIdentityService
beforeEach(async () => {
  f = await workbenchFixture()
  agents = new AgentIdentityService(f.store, () => ({}))
  const kun = await quickCreateAgent(agents, { clientRequestId: 'main' }, true)
  expect(kun.roomId).toBe(kunRoomId)
})
afterEach(async () => { await f?.cleanup() })

async function create(name: string, extra: Record<string, unknown> = {}) {
  const result = await quickCreateAgent(agents, { clientRequestId: name, name, project: { goal: '调研产品', memory: 'private context', ...extra } })
  return f.service.get(result.roomId)
}
async function change(room: Room, patch: Record<string, unknown>) {
  return (await f.service.update(room.id, { expectedRevision: room.revision, clientRequestId: 'edit-' + room.revision,
    project: { ...room.project, ...patch } })).room
}
const task = (room: Room) => createWorkbenchLink(f.store, { roomId: room.id, memberId: room.defaultMemberId,
  participantAgentId: room.members[0].participantAgentId!, memberLabel: room.name, clientRequestId: 'create',
  origin: { kind: 'user', action: 'send_to_bot' }, surface: 'work', kind: 'work_task', status: 'awaiting_confirmation',
  request: { title: 'research', goal: 'private instructions', mode: 'agent', isolation: 'inherit', report: 'final' } })

function request(room: Room) {
  return { roomId: room.id, roomSnapshot: room, message: { projectAssistant: true }, privateProtocol: 'direct-v1' } as RoomRequestState
}

describe('private project conversations', () => {
  it('creates a dedicated, replayable Lead with no implicit workspace, grant or sharing', async () => {
    const a = await create('research'), b = await create('copy')
    expect((await create('research')).id).toBe(a.id)
    expect(a.id).not.toBe(b.id)
    expect(a.defaultMemberId).not.toBe(b.defaultMemberId)
    expect(a.privateWorkspace).toBeUndefined()
    expect(a.project).toMatchObject({ shareWithKun: false, dailyBrief: false, notifyIm: false, priority: 2 })
    expect(await agents.get(a.defaultMemberId)).toMatchObject({ templateId: 'researcher', workbench: { code: 'confirm', work: 'confirm', maxActiveTasks: 2 } })
    expect(await projectTurnContext(f.deps, request(a))).toContain('private context')
    expect(await sharedProjects(f.deps)).toHaveLength(0)
    expect(() => RoomProjectSchema.parse({ goal: 'x', notifyIm: true })).toThrow()
    await expect(change(await f.service.get(kunRoomId), { goal: 'x' })).rejects.toThrow('existing project')
  })

  it('uses only a validated directory and enforces concurrency limits', async () => {
    const input = { clientRequestId: 'dir', name: 'dev', project: { goal: '修复代码' }, workspace: 'picked', maxActiveTasks: 3 }
    await expect(quickCreateAgent(agents, input)).rejects.toThrow('validation')
    const validate = vi.fn(async () => f.directory)
    await expect(quickCreateAgent(agents, { ...input, maxActiveTasks: 6 }, false, undefined, validate)).rejects.toThrow()
    const result = await quickCreateAgent(agents, input, false, undefined, validate)
    expect(validate).toHaveBeenCalledWith('picked')
    expect((await f.service.get(result.roomId)).privateWorkspace).toBe(f.directory)
    expect(await agents.get(result.agentId)).toMatchObject({ templateId: 'developer', workbench: { maxActiveTasks: 3 } })
  })

  it('filters unshared work, rechecks detail grants and excludes the shared projection from Code turns', async () => {
    const a = await create('Shared', { shareWithKun: true }), b = await create('Private')
    const { link } = await task(a)
    const hidden = await task(b)
    const inbox = await projectInbox(f.deps, kunRoomId)
    expect(inbox.groups.map(g => g.roomId)).toEqual([kunRoomId, a.id])
    expect(inbox.groups[1].links.map(l => l.id)).toEqual([link.id])
    expect(JSON.stringify(inbox)).not.toContain('private instructions')
    expect((await projectDetail(f.deps, kunRoomId, a.id, link.id)).link?.id).toBe(link.id)
    await expect(projectDetail(f.deps, kunRoomId, a.id, hidden.link.id)).rejects.toThrow('Task not found')
    await expect(projectDetail(f.deps, kunRoomId, b.id)).rejects.toThrow('not shared')
    const turn = request(await f.service.get(kunRoomId))
    const text = await projectTurnContext(f.deps, turn)
    expect(text).toContain('Shared')
    expect(text).not.toContain('Private')
    expect(text).not.toContain('private context')
    expect(await projectTurnContext(f.deps, { ...turn, clientSurface: 'im' })).toBe('')
    delete turn.message.projectAssistant
    expect(await projectTurnContext(f.deps, turn)).toBe('')
    await change(a, { shareWithKun: false })
    await expect(projectDetail(f.deps, kunRoomId, a.id, link.id)).rejects.toThrow('not shared')
    expect((await projectInbox(f.deps, a.id)).groups[0].links).toHaveLength(1)
  })

  it('matches decision ids to only the current turn of the shared project', async () => {
    const room = await create('Approval', { shareWithKun: true })
    const state = { ...request(room), id: 'req', status: 'running', threadId: 'thread', turnId: 'current' }
    await putRoomDocument(f.store, 'request', state.id, room.id, state, null)
    f.deps.inputs.pending = vi.fn(() => [
      { id: 'input', turnId: 'current', prompt: 'Select', questions: [] },
      { id: 'old', turnId: 'old', prompt: 'stale', questions: [] }
    ]) as unknown as typeof f.deps.inputs.pending
    expect((await projectInbox(f.deps, kunRoomId)).groups[1].direct).toBe(1)
    const detail = await projectDetail(f.deps, kunRoomId, room.id)
    expect(detail.userInputs.map(i => i.id)).toEqual(['input'])
  })

  it('sends only an explicitly confirmed goal to a live, shared Lead, idempotently', async () => {
    const room = await create('网站', { shareWithKun: true })
    const other = await create('其他')
    f.service.setAgentDirectory(agents)
    const input = { clientRequestId: 'one', expectedRevision: room.revision, body: ' Review the homepage ' }
    const send = (patch = {}) => handoffProject(f.deps, f.service, kunRoomId, room.id, { ...input, ...patch })
    await expect(handoffProject(f.deps, f.service, kunRoomId, other.id, input)).rejects.toThrow('unavailable')
    await expect(handoffProject(f.deps, f.service, other.id, room.id, input)).rejects.toThrow('unavailable')
    await expect(send({ expectedRevision: 999 })).rejects.toThrow('unavailable')
    await expect(send({ privateWorkspace: '/tmp' })).rejects.toThrow()
    const receipt = await send()
    expect(await send()).toEqual(receipt)
    await expect(send({ body: 'Publish it' })).rejects.toThrow()
    const requests = await f.store.list<RoomRequestState>('request', { roomId: room.id })
    expect(requests).toHaveLength(1)
    expect(requests[0].value).toMatchObject({ id: receipt.requestId, roomId: room.id, sourceMessageId: receipt.messageId,
      privateProtocol: 'direct-v1', status: 'pending', message: { body: 'Review the homepage', attachmentIds: [] } })
    expect(requests[0].value.message.projectAssistant).toBeUndefined()
    const paused = await change(room, { paused: true })
    await expect(send({ clientRequestId: 'two', expectedRevision: paused.revision })).rejects.toThrow('unavailable')
    const privateRoom = await change(paused, { paused: false, shareWithKun: false })
    await expect(send({ clientRequestId: 'three', expectedRevision: privateRoom.revision })).rejects.toThrow('unavailable')
    expect(await f.store.list('message', { roomId: room.id })).toHaveLength(1)
  })

  it('explains only a live choice, with no tools, transcript, new turn or implied user answer', async () => {
    const room = await create('决策', { shareWithKun: true })
    const state = { ...request(room), id: 'decision', status: 'running', threadId: 'thread', turnId: 'current' }
    await putRoomDocument(f.store, 'request', state.id, room.id, state, null)
    const gate = { id: 'input', turnId: 'current', prompt: 'Select a delivery method', questions: [] }
    f.deps.inputs.pending = (() => [gate]) as unknown as typeof f.deps.inputs.pending
    f.service.setDirectModelResolver(async () => f.deps.model())
    const stream = vi.fn(async function* (req: import('../ports/model-client.js').ModelRequest) {
      await req.beforeProviderDispatch?.()
      await req.beforeWireDispatch?.({ model: 'test-model', providerId: 'p1', estimatedTokens: 10, protocol: 'test' })
      yield { kind: 'assistant_text_delta' as const, text: 'Compare delivery options.' }
      yield { kind: 'completed' as const, stopReason: 'stop' as const }
    })
    f.deps.explainProjectChoice = createProjectExplanation({ stream } as unknown as import('../ports/model-client.js').ModelClient)
    const ask = (inputId = gate.id) => explainProjectChoice(f.deps, f.service, kunRoomId, room.id, { inputId, question: 'Why?' })
    await expect(ask('stale')).rejects.toThrow('unavailable')
    expect(stream).not.toHaveBeenCalled()
    expect(await ask()).toEqual({ answer: 'Compare delivery options.' })
    expect(stream).toHaveBeenCalledOnce()
    expect(stream.mock.calls[0][0]).toMatchObject({ tools: [], privateModelUtility: true, providerId: 'p1' })
    expect(JSON.stringify(stream.mock.calls[0][0].history)).not.toContain('private context')
    expect((await projectInbox(f.deps, kunRoomId)).groups[1].direct).toBe(1)
    expect(await f.store.list('request', { roomId: room.id })).toHaveLength(1)
    f.deps.explainProjectChoice = async () => { await change(room, { shareWithKun: false }); return 'stale response' }
    await expect(ask()).rejects.toThrow('not shared')
  })

  it('orders only project queue slots, never stranding a live turn or cancellation on pause', async () => {
    const slow = await create('Low', { priority: 3 }), fast = await create('High', { priority: 1 })
    const rows = [slow.id, kunRoomId, fast.id, slow.id].map((roomId, index) => ({ value: { roomId }, index }))
    const order = async () => (await projectOrder(f.store, rows, () => true)).map(row => row.index)
    expect(await order()).toEqual([2, 1, 0, 3])
    const paused = await change(slow, { paused: true })
    expect(await order()).toEqual([2, 1])
    expect(await privateRequestCanRun(f.store, request(slow))).toBe(false)
    expect(await privateRequestCanRun(f.store, { ...request(slow), turnId: 'running' })).toBe(true)
    await expect(f.service.send(slow.id, { clientRequestId: 'try', body: 'next' })).rejects.toThrow('paused')
    await change(paused, { paused: false })
    expect(await privateRequestCanRun(f.store, request(slow))).toBe(true)
  })

  it('accepts only the reviewed result, with CAS and replay protection', async () => {
    const room = await create('review')
    const { link } = await task(room)
    const accept = (expectedRevision: number, clientRequestId: string) => acceptWorkbenchResult(f.bridge, room.id, link.id, { expectedRevision, clientRequestId })
    await expect(accept(link.revision, 'early')).rejects.toThrow('completed')
    const done = await updateWorkbenchLink(f.store, room.id, link.id, () => ({ status: 'completed',
      result: { summary: 'ready', finalExcerpt: 'done', commands: [], changedFiles: [], finishedAt: new Date().toISOString() } }))
    await expect(accept(link.revision, 'stale')).rejects.toThrow('changed')
    const reviewed = await accept(done.revision, 'reviewed')
    expect(reviewed.acceptedAt).toBeTruthy()
    expect(await accept(done.revision, 'reviewed')).toEqual(reviewed)
    await expect(accept(reviewed.revision, 'again')).rejects.toThrow('unaccepted')
  })

  it('publishes at most once per local day, with separate, counts-only and revocable mobile consent', async () => {
    const shared = await create('Report', { shareWithKun: true, dailyBrief: true, notifyIm: true })
    await create('Hidden')
    await task(shared)
    const connection = { id: 'im', roomId: kunRoomId, agentId: KUN_DEFAULT_AGENT_ID, ownerId: 'owner', provider: 'weixin' as const,
      enabled: true, cardId: 'card', createdAt: new Date().toISOString() }
    await putRoomDocument(f.store, 'agent_im_connection', connection.id, kunRoomId, connection, null)
    const now = new Date(2026, 0, 4, 9, 0)
    expect(localBriefDay(new Date(2026, 0, 4, 8, 59))).toBeUndefined()
    await publishProjectBriefs(f.deps, now)
    await publishProjectBriefs(f.deps, now)
    const messages = await f.store.list<RoomMessage>('message', { roomId: kunRoomId })
    expect(messages).toHaveLength(1)
    expect(messages[0].value.body).toContain('Report')
    expect(messages[0].value.body).not.toContain('Hidden')
    expect(messages[0].value.body).not.toContain('private')
    const notice = await projectNotice(f.deps, connection, now)
    expect(notice?.text).toContain('待处理 1')
    expect(notice?.text).not.toContain('Report')
    expect(await projectNotice(f.deps, { ...connection, provider: 'telegram' }, now)).toBeUndefined()
    expect(await projectNotice(f.deps, { ...connection, id: 'later' }, now)).toBeUndefined()
    await change(shared, { notifyIm: false })
    expect(await projectNotice(f.deps, connection, now)).toBeUndefined()
  })
})
