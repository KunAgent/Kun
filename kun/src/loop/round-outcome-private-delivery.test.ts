import { describe, expect, it } from 'vitest'
import type { ToolHostContext } from '../ports/tool-host.js'
import { makeToolResultItem } from '../domain/item.js'
import { privateDeliveryState } from '../rooms/room-im-delivery.js'
import { conversationDeliveryInstruction } from './continuation-instructions.js'
import { completed, harness, input, prepared, threadId, turnId } from '../../tests/loop-cases/round-outcome-support.cases.js'

const roomContext = { roomStepKind: 'conversation', roomAgent: true } as ToolHostContext
const delivery = (phase: 'start' | 'progress' | 'none', overrides: Record<string, unknown> = {}) => prepared({
  toolDiscoveryContext: roomContext,
  privateDelivery: { gate: phase, communicationRequired: true, published: phase !== 'start',
    finalResponseRequired: true, waitingOnUser: false, finalCurrent: false, workSinceVisible: 0, ...overrides }
})

describe('private Room public response boundary', () => {
  it('suppresses 44 work calls and dispatches only the first public response', async () => {
    const h = harness({ ordinaryResults: [{ output: { accepted: true, phase: 'start' }, isError: false }] })
    const business = Array.from({ length: 44 }, (_, n) => ({ callId: `bash-${n}`, toolName: 'bash',
      arguments: { command: 'echo work' } }))
    const message = { callId: 'say', toolName: 'send_im_message', arguments: { text: 'I will inspect the logs.', phase: 'start' } }
    await expect(h.coordinator.resolve(input(completed({ toolCalls: [...business, message] }), {
      prepared: delivery('start')
    }))).resolves.toBe('continue')
    expect(h.suppressToolCalls).toHaveBeenCalledOnce()
    const [suppressed] = h.suppressToolCalls.mock.lastCall as unknown as [{ calls: unknown[] }]
    expect(suppressed.calls).toHaveLength(44)
    expect(h.dispatches.map((entry) => entry.calls.map((call) => call.toolName))).toEqual([['send_im_message']])
  })

  it.each([0, 1, 2])('requires a standalone progress or final message at recovery step %i', (step) => {
    const instruction = conversationDeliveryInstruction(step, 2, 'progress')
    if (step) expect(instruction).toContain(`recovery ${step}/2`)
    expect(instruction).toContain('send_im_message')
    expect(instruction).toContain('phase progress')
    expect(instruction).toContain('phase final')
    expect(instruction).toContain('only tool call')
    expect(instruction).toContain('next model step')
    expect(instruction).not.toContain('phase start')
  })

  it('blocks X search after a slow result until progress is published, then dispatches only a fresh retry', async () => {
    const start = Date.parse('2026-01-01T00:00:00Z')
    const now = start + 30_000
    const search = { callId: 'blocked', toolName: 'x_search_posts', arguments: { query: 'Kun updates' } }
    const history = [{ ...makeToolResultItem({ id: 'item_slow', threadId, turnId, callId: 'slow',
      toolName: search.toolName, output: { posts: [] }, isError: false }), createdAt: new Date(now).toISOString() }]
    const due = privateDeliveryState(history, turnId, now, true, {
      lastVisibleAt: new Date(start).toISOString(), lastDeliveryPhase: 'start'
    })
    expect(due.gate).toBe('progress')
    const progress = { accepted: true, phase: 'progress' as const }
    const h = harness({ latestItems: history, ordinaryResults: [{ output: progress, isError: false }] })
    const gated = delivery(due.gate, due)
    expect(await h.coordinator.resolve(input(completed({ toolCalls: [search] }), { prepared: gated }))).toBe('continue')
    expect(h.dispatches).toHaveLength(0)
    expect(h.coordinator.imPublicationRecoverySteps(turnId)).toBe(1)
    const [blocked, reason] = h.suppressToolCalls.mock.lastCall as unknown as [{ calls: unknown[] }, string]
    expect(blocked.calls).toEqual([search])
    expect(reason).toContain('progress gate')
    expect(reason).toContain('not executed')
    expect(reason).toContain('not a service failure')
    expect(reason).toContain('send_im_message')
    expect(reason).toContain('phase progress')
    expect(reason).toContain('phase final')
    expect(reason).toContain('next model step')

    const message = { callId: 'update', toolName: 'send_im_message', arguments: {
      phase: 'progress', text: 'The first query returned no posts. I will broaden the search.'
    } }
    expect(await h.coordinator.resolve(input(completed({ toolCalls: [message] }), { prepared: gated }))).toBe('continue')
    expect(h.coordinator.imPublicationRecoverySteps(turnId)).toBe(0)
    const unlocked = privateDeliveryState(history, turnId, now + 1, true, {
      lastVisibleAt: new Date(now + 1).toISOString(), lastDeliveryPhase: progress.phase
    })
    expect(unlocked.gate).toBe('none')
    const retry = { ...search, callId: 'retry' }
    expect(await h.coordinator.resolve(input(completed({ toolCalls: [retry] }), {
      prepared: delivery(unlocked.gate, unlocked)
    }))).toBe('continue')
    expect(h.dispatches.map((entry) => entry.calls.map((call) => call.callId))).toEqual([['update'], ['retry']])
    expect(h.suppressToolCalls).toHaveBeenCalledOnce()
    expect(h.failures).toEqual([])
  })

  it('fails after bounded missing-response recovery without dispatching work', async () => {
    const h = harness()
    const request = input(completed({ text: 'I will start now.' }), {
      prepared: delivery('start'), toolKinds: new Map([['send_im_message', 'tool_call']])
    })
    expect(await h.coordinator.resolve(request)).toBe('continue')
    expect(await h.coordinator.resolve(request)).toBe('continue')
    expect(await h.coordinator.resolve(request)).toBe('failed')
    expect(h.dispatches).toHaveLength(0)
    expect(h.failures).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'im_final_missing' })]))
  })

  it('bounds retries when the publication tool itself fails', async () => {
    const h = harness({ ordinaryResults: Array.from({ length: 3 }, () => ({ output: { error: 'persistence failed' }, isError: true })) })
    const request = input(completed({ toolCalls: [{ callId: 'say', toolName: 'send_im_message', arguments: { text: 'Starting' } }] }), {
      prepared: delivery('start')
    })
    expect(await h.coordinator.resolve(request)).toBe('continue')
    expect(await h.coordinator.resolve(request)).toBe('continue')
    expect(await h.coordinator.resolve(request)).toBe('failed')
    expect(h.dispatches.every((entry) => entry.calls.every((call) => call.toolName === 'send_im_message'))).toBe(true)
  })

  it('does not mistake an already connected app for a visible connection card', async () => {
    const h = harness({ ordinaryResults: [{ output: { connected: true, serverId: 'gmail' }, isError: false }] })
    const request = input(completed({ toolCalls: [{ callId: 'app', toolName: 'request_app_connection',
      arguments: { serverId: 'gmail' } }] }), { prepared: delivery('start') })
    expect(await h.coordinator.resolve(request)).toBe('continue')
    expect(h.coordinator.imPublicationRecoverySteps(request.turnId)).toBe(1)
  })

  it('does not treat a start update as a final answer', async () => {
    const h = harness()
    const request = input(completed(), {
      prepared: delivery('none', { published: true, lastPhase: 'start' }),
      toolKinds: new Map([['send_im_message', 'tool_call']])
    })
    expect(await h.coordinator.resolve(request)).toBe('continue')
    expect(h.coordinator.imPublicationRecoverySteps(request.turnId)).toBe(1)
    expect(await h.coordinator.resolve(input(completed(), {
      prepared: delivery('none', { published: true, lastPhase: 'final', finalCurrent: true }),
      toolKinds: new Map([['send_im_message', 'tool_call']])
    }))).toBe('stop')
  })

  it('runs checks after a final answer and then ends without republishing or failing', async () => {
    const h = harness({ ordinaryResults: [{ output: { stdout: '51G available' }, isError: false }] })
    const afterFinal = delivery('none', { published: true, lastPhase: 'final', finalCurrent: true, workSinceVisible: 7 })
    const tools = new Map([['send_im_message', 'tool_call' as const]])
    expect(await h.coordinator.resolve(input(completed({ toolCalls: [{ callId: 'check', toolName: 'bash',
      arguments: { command: 'df -h' } }] }), { prepared: afterFinal, toolKinds: tools }))).toBe('continue')
    expect(h.suppressToolCalls).not.toHaveBeenCalled()
    expect(await h.coordinator.resolve(input(completed({ text: 'Verified.' }), { prepared: afterFinal, toolKinds: tools })))
      .toBe('stop')
    expect(h.coordinator.imPublicationRecoverySteps(turnId)).toBe(0)
    expect(h.failures).toEqual([])
  })

  it('requires a final result after an app-connection continuation without requiring a new start', async () => {
    const h = harness()
    const request = input(completed(), { prepared: delivery('none', { communicationRequired: false,
      finalResponseRequired: true, published: false }), toolKinds: new Map([['send_im_message', 'tool_call']]) })
    expect(await h.coordinator.resolve(request)).toBe('continue')
  })
})
