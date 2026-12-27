import { describe, expect, it } from 'vitest'
import { ExecutionTaskSchema } from '../contracts/execution-tasks.js'
import type { ContextWindowTurnItem, TurnItem } from '../contracts/items.js'
import { makeAssistantTextItem, makeToolCallItem, makeToolResultItem, makeUserItem } from '../domain/item.js'
import { createTurnRecord } from '../domain/turn.js'
import { windowHandoff } from './context-window-handoff.js'
import { estimateTurnItemsTokens } from './model-request-estimator.js'

const base = { turnId: 'current', threadId: 'thread' }
const now = '2026-09-14T00:00:00.000Z'
const user = (id: string, text: string) => makeUserItem({ ...base, id, text })
const cut = (id: string): ContextWindowTurnItem => ({
  ...base, id, role: 'system', status: 'completed', createdAt: now,
  kind: 'context_window', schemaVersion: 1, windowId: id, reason: 'pressure',
  sourceHistoryRevision: 1, splitBefore: { kind: 'seq', seq: 0 },
  initializationRef: 'init', operationId: `op-${id}`, replacedTokens: 0
})
const boundary = cut('win-3')
const original = user('original', '修复导出。不能改动 API。')
function pair(callId: string, toolName: string, output: unknown): TurnItem[] {
  const call = { ...base, callId, toolName, toolKind: toolName === 'edit' ? 'file_change' as const : 'tool_call' as const }
  return [
    makeToolCallItem({ ...call, id: `call-${callId}`, arguments: { raw: 'PRIVATE_ARGUMENT' }, status: 'completed' }),
    makeToolResultItem({ ...call, id: `result-${callId}`, output })
  ]
}

describe('same-turn window handoff', () => {
  it('pins only the last completed reply visible at submission, even after multiple cuts', () => {
    const prior = createTurnRecord({ id: 'prior', threadId: base.threadId, prompt: 'propose', status: 'completed' })
    const reply = makeAssistantTextItem({ ...base, turnId: prior.id, id: 'selected', text: 'PRIVATE', status: 'completed' })
    const items = [cut('first'), reply, original, cut('second'), { ...reply, id: 'later' }, boundary]
    const handoff = windowHandoff(items, boundary, [], 8000, [prior])
    expect(handoff[1]).toMatchObject({ text: expect.stringContaining('"windowId":"first","itemId":"selected"') })
    expect(JSON.stringify(handoff)).not.toMatch(/later|PRIVATE/)
    for (const turn of [{ ...prior, status: 'failed' as const }, { ...prior, admissionPending: true as const },
      { ...prior, messageSource: 'background_shell' as const }, { ...prior, steeredToTurnId: 'other' }]) {
      expect(windowHandoff(items, boundary, [], 8000, [turn])).toMatchObject([{ id: original.id }])
    }
    expect(windowHandoff([original, reply, boundary], boundary, [], 8000, [prior])).toMatchObject([{ id: original.id }])
  })

  it('keeps the anchor and newest corrections in order, excluding synthetic messages and post-cut inputs', () => {
    const items = [original, cut('win-1'), user('omitted', 'early correction'), cut('win-2'),
      ...Array.from({ length: 5 }, (_, i) => user(`update-${i}`, `修正 ${i}`)),
      makeUserItem({ ...base, id: 'background', text: 'PRIVATE', messageSource: 'background_shell' }),
      { ...user('queued', 'PRIVATE'), turnId: 'queued' }, boundary, user('after', 'PRIVATE')]
    const result = windowHandoff(items, boundary, [], 8000)
    expect(result.filter(item => item.kind === 'user_message').map(item => item.id))
      .toEqual(['original', 'update-0', 'update-1', 'update-2', 'update-3', 'update-4'])
    expect(result.at(-1)).toMatchObject({ kind: 'assistant_text', text: expect.stringContaining('"windowId":"win-1","itemId":"omitted"') })
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    expect(windowHandoff([boundary, original], boundary, [], 8000)).toEqual([])
  })

  it('does not truncate the original when it and the corrections fit together', () => {
    const text = '要求'.repeat(1590) + '不能改动 API。'
    const correction = '只改两处。'
    const result = windowHandoff([user('long', text), user('small', correction), boundary], boundary, [], 8000)
    expect(result.filter(item => item.kind === 'user_message').map(item => item.text))
      .toEqual([text, correction])
  })

  it('bounds mixed CJK/emoji input, preserves its endpoints and provides the real source window', () => {
    const text = `开头${'🔎中文'.repeat(10000)}末尾禁止推送`
    const items = [cut('earlier'), user('long', text), cut('win-2'), user('last', '只提交补丁'), boundary]
    for (const limit of [450, 8000]) {
      const result = windowHandoff(items, boundary, [], limit)
      expect(estimateTurnItemsTokens(result)).toBeLessThanOrEqual(Math.min(4096, limit))
      if (result[0]?.kind !== 'user_message') throw new Error('missing original request')
      expect(result[0].text).toMatch(/^开头.*\n.*history_read_item {"windowId":"earlier","itemId":"long"}.*\n.*末尾禁止推送$/)
      expect(Buffer.from(result[0].text).toString()).toBe(result[0].text)
      expect(result[1]).toMatchObject({ id: 'last', text: '只提交补丁' })
    }
    expect(windowHandoff(items, boundary, [], 0)).toEqual([])
  })

  it('reports paired tools, status, task evidence and changed files without replaying tool payloads', () => {
    const task = ExecutionTaskSchema.parse({ id: 'one', title: 'Fix CSV', ownerThreadId: base.threadId,
      status: 'succeeded', revision: 2, createdAt: now, updatedAt: now, evidence: [{ summary: 'BOM removed' }] })
    const items = [original, ...pair('task', 'task_update', { task: { id: 'one' } }),
      ...pair('brief', 'topic_brief_update', { brief: { threadId: base.threadId, next: 'Check quoting' } }),
      ...pair('input', 'user_input', { status: 'submitted', answers: ['PRIVATE_ANSWER'] }),
      makeAssistantTextItem({ ...base, id: 'a', text: 'Preserving line breaks', status: 'completed' }),
      cut('win-2'), ...pair('write', 'edit', { path: 'src/csv.ts', patch: 'PRIVATE_PATCH' }),
      ...pair('bad', 'edit', { path: 'PRIVATE_PATH', ok: false }),
      ...pair('test', 'bash', { exit_code: 2, output: 'PRIVATE_OUTPUT' }),
      pair('orphan', 'read', 'PRIVATE')[1]!, ...pair('switch', 'new_context', {}), boundary]
    const result = windowHandoff(items, boundary, [task, { ...task, id: 'old', title: 'PRIVATE_OTHER' }], 8000)
    expect(result).toHaveLength(2)
    const evidence = result[1]!
    if (evidence.kind !== 'assistant_text') throw new Error('unexpected role')
    expect(estimateTurnItemsTokens([evidence])).toBeLessThanOrEqual(2048)
    for (const value of ['BOM removed', 'Check quoting', 'Preserving line breaks', 'src/csv.ts',
      'call-test', 'result-test', 'result-input', '"failed":true,"exitCode":2', '"windowId":"win-2"']) {
      expect(evidence.text).toContain(value)
    }
    expect(evidence.text).not.toMatch(/PRIVATE|orphan|new_context/)
  })
})
