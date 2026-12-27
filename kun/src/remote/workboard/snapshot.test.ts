import { describe, it, expect, vi } from 'vitest'
import { remoteFixture } from '../testing/runtime.test-support.js'
import { workboardSnapshot } from './snapshot.js'
import { createApprovalRequest } from '../../domain/approval.js'
import { openAgentConversation } from '../../agents/agent-conversations.js'
import { putRoomDocument } from '../../rooms/room-service.js'
import type { RoomRequestState } from '../../rooms/room-runtime-types.js'
import { RoomThreadContextSchema } from '../../contracts/thread-room-context.js'
describe('workboard durable metadata projection', () => {
  it('bounds cold reads, prioritizes live and unread tasks and eventually covers old failures', async () => {
    const f = await remoteFixture()
    try {
      const now = Date.now(), old = new Date(now - 3600000).toISOString()
      const code = await f.code(), started = await f.h.turns.startTurn({ threadId: code.id, request: { prompt: 'work' } })
      const record = (await f.h.threads.getMetadata(code.id))!
      const [summary] = await f.h.threads.list()
      const rows = Array.from({ length: 990 }, (_, index) => ({
        ...summary, id: `cold_${index}`, updatedAt: old, status: 'idle' as const
      }))
      rows.push({ ...rows[0], id: 'unread' })
      vi.spyOn(f.h.threads, 'list').mockResolvedValue([...rows, { ...summary, updatedAt: old, status: 'running' }])
      const metadata = vi.spyOn(f.h.threads, 'getMetadata').mockImplementation(async id => ({
        ...record, id, status: id === code.id ? 'running' : 'idle', updatedAt: old, turns: record.turns.map(turn => ({
          ...turn, threadId: id, finishedAt: old,
          status: id === code.id ? 'running' : id === 'cold_989' ? 'failed' : 'completed'
        }))
      }))
      const sample = () => workboardSnapshot(f.runtime, now, { unread: 'completed' })
      let snapshot = await sample()
      expect(snapshot.complete).toBe(false)
      expect(snapshot.sessions).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: code.id, runId: started.turnId, phase: 'running' }),
        expect.objectContaining({ id: 'unread', phase: 'completed', unread: true })
      ]))
      for (let poll = 0; poll < 32 && !snapshot.complete; poll++) {
        expect(metadata.mock.calls.length).toBeLessThanOrEqual(66)
        metadata.mockClear()
        snapshot = await sample()
      }
      expect(snapshot.complete).toBe(true)
      expect(snapshot.sessions).toContainEqual(expect.objectContaining({ id: 'cold_989', phase: 'failed' }))
      metadata.mockClear()
      await sample()
      expect(metadata).toHaveBeenCalledTimes(3)
      rows[0].latestSeq = (rows[0].latestSeq ?? 0) + 1
      await sample()
      expect(metadata).toHaveBeenCalledWith('cold_0')
      const attention = await workboardSnapshot(f.runtime, now, { cold_1: 'completed' })
      expect(attention.sessions).toContainEqual(expect.objectContaining({ id: 'cold_1', unread: true }))
    } finally { await f.close() }
  })

  it('projects one human-blocked Code execution without items, text or hidden worker sessions', async () => {
    const f = await remoteFixture()
    try {
      const thread = await f.code('Private project title'), turn = await f.h.turns.startTurn({ threadId: thread.id, request: { prompt: 'private instructions' } })
      const gate = createApprovalRequest({ id: 'approval', threadId: thread.id, turnId: turn.turnId, toolName: 'fixture', summary: 'secret command' })
      const pending = f.h.approvalGate.request(gate)
      const child = await f.code(); await f.h.threadStore.upsert({ ...child, parentThreadId: 'parent' })
      const fullHistory = vi.spyOn(f.h.threads, 'get').mockRejectedValue(new Error('item histories must not be loaded'))
      const snapshot = await workboardSnapshot(f.runtime)
      expect(snapshot.sessions).toHaveLength(1)
      expect(snapshot.sessions[0]).toMatchObject({ id: thread.id, runId: turn.turnId, phase: 'approval', kind: 'code' })
      expect(JSON.stringify(snapshot)).not.toMatch(/private|secret|Private/)
      expect(fullHistory).not.toHaveBeenCalled(); fullHistory.mockRestore()
      f.h.approvalGate.decide(gate.id, 'deny'); await pending
      await f.h.turns.finishTurn({ threadId: thread.id, turnId: turn.turnId, status: 'completed' })
      expect((await workboardSnapshot(f.runtime)).sessions[0].phase).toBe('completed')
      expect((await f.h.threads.getMetadata(thread.id))?.turns).toHaveLength(1)
      const old = new Date(Date.now() - 3600000).toISOString(), record = (await f.h.threads.getMetadata(thread.id))!
      await f.h.threadStore.upsert({ ...record, updatedAt: old, turns: record.turns.map(row => ({ ...row, finishedAt: old })) })
      expect((await workboardSnapshot(f.runtime)).sessions.find(row => row.id === thread.id)).toBeUndefined()
      const unread = await workboardSnapshot(f.runtime, Date.now(), { [thread.id]: 'completed' })
      expect(unread.sessions.find(row => row.id === thread.id)).toMatchObject({ phase: 'completed', unread: true })
      await f.h.threads.setGoal(thread.id, { objective: 'keep going' })
      expect((await workboardSnapshot(f.runtime)).sessions[0].phase).toBe('running')
    } finally { await f.close() }
  })
  it('counts a personal Agent conversation once and follows its durable request finality', async () => {
    const f = await remoteFixture()
    try {
      const agent = (await f.rooms.agents.create({ clientRequestId: 'agent', name: 'private agent' })).agent
      const { room } = await openAgentConversation(f.rooms.agents, f.rooms.service, agent.id)
      const sent = await f.rooms.service.send(room.id, { clientRequestId: 'source', body: 'private message' })
      const before = await workboardSnapshot(f.runtime)
      expect(before.sessions.filter(row => row.kind === 'agent')).toHaveLength(1)
      expect(before.sessions.find(row => row.kind === 'agent')).toMatchObject({ id: agent.id, phase: 'running', runId: sent.requestId })
      const row = (await f.store.get<RoomRequestState>('request', sent.requestId))!
      await putRoomDocument(f.store, 'request', row.id, room.id, { ...row.value, status: 'completed' }, row)
      const after = await workboardSnapshot(f.runtime)
      expect(after.sessions.find(row => row.kind === 'agent')?.phase).toBe('completed')
      expect(JSON.stringify(after)).not.toContain('private message')
    } finally { await f.close() }
  })
  it('shows the active request ahead of queued messages and excludes agent-reviewed approvals', async () => {
    const f = await remoteFixture()
    try {
      const agent = (await f.rooms.agents.create({ clientRequestId: 'queued-agent', name: 'Agent' })).agent
      const { room } = await openAgentConversation(f.rooms.agents, f.rooms.service, agent.id)
      const first = await f.rooms.service.send(room.id, { clientRequestId: 'first', body: 'first private request' })
      await f.rooms.service.send(room.id, { clientRequestId: 'queued', body: 'queued private request' })
      const thread = await f.code(), started = await f.h.turns.startTurn({ threadId: thread.id, request: { prompt: 'work' } })
      const record = (await f.h.threads.getMetadata(thread.id))!
      await f.h.threadStore.upsert({ ...record, roomContext: RoomThreadContextSchema.parse({ kind: 'conversation', roomId: room.id, memberId: room.defaultMemberId, participantAgentId: agent.id }),
        turns: record.turns.map(turn => ({ ...turn, approvalReviewer: 'agent' as const })) })
      const row = (await f.store.get<RoomRequestState>('request', first.requestId))!
      await putRoomDocument(f.store, 'request', row.id, room.id, { ...row.value, status: 'running', threadId: thread.id, turnId: started.turnId }, row)
      const gate = createApprovalRequest({ id: 'agent-review', threadId: thread.id, turnId: started.turnId, toolName: 'fixture', summary: 'not for the user' })
      const pending = f.h.approvalGate.request(gate)
      const snapshot = await workboardSnapshot(f.runtime)
      expect(snapshot.sessions).toHaveLength(1)
      expect(snapshot.sessions[0]).toMatchObject({ id: agent.id, runId: first.requestId, phase: 'running' })
      f.h.approvalGate.decide(gate.id, 'deny'); await pending
    } finally { await f.close() }
  })
})
