import { describe, expect, it, vi } from 'vitest'
import { makeFakeModel, makeHarness } from '../../tests/loop-test-harness.js'
import { createThreadRecord } from '../domain/thread.js'
import { createTurnRecord } from '../domain/turn.js'
import { agentChatRecovery, continueAgentChat, checkRecovery, AgentRecoveryChoice } from './agent-chat-recovery.js'

const finishedAt = '2026-01-01T01:02:03Z'
const end = Date.parse(finishedAt)
function fixture(code = 'stream_disconnected', error = '') {
  const thread = createThreadRecord({ id: 'chat', workspace: '/tmp', title: 'Agent', model: 'test', harnessId: 'codex' })
  const turn = createTurnRecord({ id: 'source', threadId: thread.id, prompt: 'original tool command', status: 'failed',
    clientSurface: 'gui', model: 'test', harnessId: 'codex', credentialMode: 'native-login',
    approvalPolicy: thread.approvalPolicy, sandboxMode: thread.sandboxMode, approvalReviewer: thread.approvalReviewer })
  thread.turns.push({ ...turn, finishedAt, terminalCode: code, error })
  return thread
}

describe('external Agent chat recovery', () => {
  it.each([
    ['agent_error', 'HTTP 429 retry after 45 seconds', 'rate_limit', 45000],
    ['agent_error', 'usage limit reached; resets in 2 hours', 'usage_limit', 7200000],
    ['stream_disconnected', '', 'disconnect', 15000], ['harness_crashed', '', 'disconnect', 15000],
    ['agent_error', 'read ECONNRESET', 'disconnect', 15000],
    ['orphaned_after_restart', '', 'restart', 0], ['owner_lease_expired', '', 'restart', 0]
  ])('projects %s %s from the original terminal time', (code, message, reason, delay) => {
    expect(agentChatRecovery(fixture(code, message))).toEqual({ sourceTurnId: 'source', reason, readyAt: end + delay, revision: 0 })
  })
  it('refuses early wake, stale choice and client-supplied prompt', () => {
    const choice = { sourceTurnId: 'source', action: 'when_ready' as const, revision: 0 }
    const state = agentChatRecovery(fixture())!
    expect(() => checkRecovery({ ...state, readyAt: Date.now() + 30000 }, choice)).toThrow()
    expect(() => checkRecovery(state, { ...choice, revision: 4 })).toThrow()
    expect(AgentRecoveryChoice.safeParse({ ...choice, prompt: 'override' }).success).toBe(false)
  })
  it('excludes abort, permanent errors, Kun, workers, steering, deletion and takeover', () => {
    const thread = fixture(), turn = thread.turns[0]!
    for (const blocked of [fixture('request_aborted', 'rate limit'), fixture('agent_error', 'HTTP 402 insufficient_balance'),
      fixture('policy_denied', 'stream disconnected'), fixture('agent_error', 'HTTP 401 invalid_api_key'),
      { ...thread, status: 'deleted' as const }, { ...thread, executionUnit: { kind: 'worker' } as never },
      { ...thread, workbenchOrigin: {} as never }, { ...thread, turns: [{ ...turn, harnessId: 'kun' }] },
      { ...thread, turns: [{ ...turn, status: 'aborted' as const }] }, { ...thread, turns: [{ ...turn, steering: ['stop'] }] },
      { ...thread, queueControl: { reason: 'user_stop' } as never }, { ...thread, queueResumeSourceTurnId: turn.id },
      { ...thread, turns: [turn, { ...turn, id: 'new', status: 'queued' as const }] }]) {
      expect(agentChatRecovery(blocked)).toBeNull()
    }
  })
  it('admits exactly one fresh continuation in a manual/timer race', async () => {
    const h = makeHarness(makeFakeModel([])), run = vi.fn()
    await h.threadStore.upsert(fixture())
    const thread = (await h.threads.getMetadata('chat'))!, state = agentChatRecovery(thread)!
    try {
      const results = await Promise.allSettled((['continue', 'when_ready'] as const).map(action =>
        continueAgentChat(thread, { ...state, action }, h.turns, run)))
      expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(run).toHaveBeenCalledTimes(1)
      const turns = (await h.threads.getMetadata('chat'))!.turns
      expect(turns).toHaveLength(2)
      expect(turns[1]).toMatchObject({ harnessId: 'codex', credentialMode: 'native-login', model: 'test',
        approvalPolicy: thread.approvalPolicy, sandboxMode: thread.sandboxMode, approvalReviewer: thread.approvalReviewer,
        interruptedResume: { sourceTurnId: 'source' }, attachmentIds: [] })
      expect(turns[1]?.prompt).not.toContain('original tool command')
    } finally { await h.turns.interruptActiveTurns() }
  })
})
