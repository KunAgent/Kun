import { describe, expect, it } from 'vitest'
import type { AgentDirectActivity, RoomMessage, RoomPeerTopicSummary } from '@shared/rooms-api'
import { roomComposerCompletion } from './room-composer-prediction'

const message = (id: string, authorKind: RoomMessage['authorKind'], patch: Partial<RoomMessage> = {}): RoomMessage => ({
  id, roomId: 'room', rootRequestId: 'topic', sourceRequestId: 'request', status: 'final', authorKind,
  authorLabelSnapshot: authorKind, body: id, bodyRevision: 0, messageSeq: 1, mentionMemberIds: [], attachmentIds: [],
  createdAt: '2026-12-12T00:00:00Z', ...patch
})
const question = message('先验证 Mac', 'user')
const reply = message('Mac 通过', 'member')

describe('Rooms prediction context', () => {
  it('waits for the private request to finish and ignores progress and cancelled runs', () => {
    const direct = (status: AgentDirectActivity['requests'][number]['status']): AgentDirectActivity => ({
      workspace: { id: 'project', path: '/project' }, pendingCount: 0, active: undefined, activity: undefined,
      approvals: [], userInputs: [],
      requests: [{ id: 'request', revision: 1, status, clientRequestId: 'client-request',
        runId: undefined, threadId: undefined, turnId: undefined, steer: undefined,
        error: undefined, failureAcknowledged: false }]
    })
    const input = { roomId: 'room', messages: [question, reply] }
    expect(roomComposerCompletion({ ...input, direct: direct('running') })).toBeNull()
    expect(roomComposerCompletion({ ...input, direct: direct('cancelled') })).toBeNull()
    expect(roomComposerCompletion({ ...input, direct: direct('completed'), messages: [question, { ...reply, deliveryPhase: 'progress' }] })).toBeNull()
    expect(roomComposerCompletion({ ...input, direct: direct('completed') })).toEqual({
      id: 'request', messages: [{ role: 'user', text: question.body }, { role: 'assistant', text: reply.body }]
    })
  })

  it('waits for other participants and groups a request by its topic', () => {
    const topic: RoomPeerTopicSummary = {
      roomId: 'room', rootRequestId: 'topic', requestId: 'request', sourceMessageId: question.id,
      generation: 1, title: '验收', publicationRevision: 1, status: 'active', responseCount: 1, triageCount: 0,
      memberResponses: {}, memberIds: ['agent'], roomSnapshot: {} as RoomPeerTopicSummary['roomSnapshot'],
      createdAt: '', updatedAt: '', revision: 1, pendingCount: 0, requestStatus: 'completed',
      members: [{ memberId: 'agent', state: 'responding', pendingCount: 0, seenInboxSeq: 1, handledInboxSeq: 1, responseCount: 1 }]
    }
    const input = { roomId: 'room', messages: [message('other room', 'user', { roomId: 'different' }),
      message('other topic', 'user', { rootRequestId: 'different' }), question, reply] }
    expect(roomComposerCompletion({ ...input, topics: [topic] })).toBeNull()
    const second = message('Windows 待验证', 'member')
    const settled = { ...topic, status: 'idle' as const }
    expect(roomComposerCompletion({ ...input, messages: [...input.messages, second], topics: [settled] })).toEqual({
      id: 'request', messages: [{ role: 'user', text: question.body }, { role: 'assistant', text: `${reply.body}\n${second.body}` }]
    })
    expect(roomComposerCompletion({ ...input, messages: [...input.messages, { ...question, sourceRequestId: 'next' }, second] })).toBeNull()
  })
})
