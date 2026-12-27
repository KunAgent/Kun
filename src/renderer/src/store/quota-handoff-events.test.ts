import { describe, expect, it } from 'vitest'
import type { ChatState } from './chat-store-types'
import type { PreparedThreadSend } from './chat-store-thread-send-direct-types'
import { quotaAdmission, quotaExhausted, type QuotaTurn } from './quota-handoff-events'

const turn: QuotaTurn = {
  threadId: 't', turnId: 'live', providerId: 'plan', model: 'm', harnessId: 'kun',
  credentialMode: '', accountId: 'a', mode: 'agent', execution: {}
}
const live = {
  busy: true, currentTurnId: 'live', activeThreadId: 't', route: 'chat', queuedMessages: [],
  blocks: [{ kind: 'assistant', text: 'Quota exceeded' }, { kind: 'tool', text: 'usage_limit_reached' }]
} as unknown as ChatState
const failure = { requestState: 'provider_responded', model: 'm', providerId: 'plan', httpStatus: 429, reason: 'quota' }
const check = (payload: object, state = live) => quotaExhausted(turn, state, 'live', new Error(JSON.stringify(payload)))

describe('local quota failure gate', () => {
  it('admits only direct interactive Code turns and keeps the original execution settings', () => {
    const ordinary = { context: { get: () => live }, submittedMessageForQueue: { sandboxMode: 'read-only' },
      mode: 'agent', orchestration: 'direct', composerHarnessId: 'kun' } as unknown as PreparedThreadSend
    expect(quotaAdmission(ordinary, 't', 'live')).toMatchObject({ execution: { sandboxMode: 'read-only' } })
    for (const patch of [{ mode: 'plan' }, { queued: {} }, { orchestration: 'graph' }, { messageSource: 'system' },
      { requestedAgentSurface: 'design' }, { composerGatewayBinding: {} }, { submittedMessageForQueue: { guiPlan: true } },
      { context: { get: () => ({ route: 'ade' }) } }]) {
      expect(quotaAdmission({ ...ordinary, ...patch } as PreparedThreadSend, 't', 'live')).toBeUndefined()
    }
  })

  it('requires the live foreground turn with no other work', () => {
    const payload = { modelRequestFailure: failure }
    expect(check(payload)).toBe(true)
    for (const patch of [{ busy: false }, { currentTurnId: 'other' }, { activeThreadId: 'other' },
      { threadLoadingId: 't' }, { queuedMessages: [{}] }, { route: 'write' }, { currentTurnOrchestration: 'graph' }]) {
      expect(check(payload, { ...live, ...patch } as ChatState)).toBe(false)
    }
    expect(quotaExhausted(turn, live, undefined, 'Quota exhausted')).toBe(false)
    expect(quotaExhausted(turn, live, 'old', 'Quota exhausted')).toBe(false)
  })

  it('does not infer exhaustion from throttling, other providers, auth, generic 429 or transcript text', () => {
    for (const patch of [{ reason: 'rate' }, { reason: 'auth' }, { reason: 'request' }, { reason: 'overloaded' },
      { providerId: 'other' }, { model: 'other' }, { requestState: 'not_sent' }, { requestState: 'sent_no_response' }]) {
      expect(check({ message: 'Quota exceeded', modelRequestFailure: { ...failure, ...patch } })).toBe(false)
    }
    for (const message of ['HTTP 429', 'Too many requests', 'Rate limit: quota exceeded', 'Disk quota exceeded',
      '上下文超限', '请求频率过高', 'Token limit reached', 'Kun turn failed', 'Request canceled']) {
      expect(check({ message })).toBe(false)
    }
    expect(check({ code: 'tool_failed', message: 'Quota exhausted' })).toBe(false)
    expect(check({ code: 'rate_limit_exceeded', message: 'Quota exhausted' })).toBe(false)
  })

  it('ignores an earlier provider diagnostic when the terminal is a different failure', () => {
    const state = { ...live, blocks: [{ kind: 'system', turnId: 'live', runtimeError: true, modelRequestFailure: failure }] } as unknown as ChatState
    expect(check({ message: 'Kun turn failed' }, state)).toBe(true)
    expect(check({ code: 'turn_aborted', message: 'Kun turn failed' }, state)).toBe(false)
    expect(check({ message: 'HTTP 429' }, state)).toBe(false)
  })

  it('recognizes explicit subscription limits without treating every limit as quota', () => {
    expect(check({ code: 'usage_limit_reached' })).toBe(true)
    expect(check({ message: '套餐额度已用完' })).toBe(true)
    expect(check({ message: "You've hit your usage limit. Try again later." })).toBe(true)
    expect(quotaExhausted({ ...turn, harnessId: 'claude-code' }, live, 'live', "You've hit your limit · resets 6pm")).toBe(true)
    expect(check({ message: 'Session limit reached' })).toBe(false)
  })
})
