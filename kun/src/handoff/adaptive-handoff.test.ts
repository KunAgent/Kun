import { describe, expect, it } from 'vitest'
import { HandoffInjectedEvent } from '../contracts/events.js'
import type { TurnItem } from '../contracts/items.js'
import {
  makeAssistantTextItem, makeCompactionItem, makeInterruptionNoteItem, makeToolCallItem,
  makeToolResultItem, makeUserItem
} from '../domain/item.js'
import { ContextEstimator } from '../loop/context-estimator.js'
import type { DelegatedSessionPreparation } from '../runtime/delegated-session-binding.js'
import { handoffPreviewResponse } from '../server/routes/handoff-preview.js'
import type { HandoffContext } from './handoff-budget.js'
import { buildTurnHandoff, resolveTurnHandoff } from './turn-handoff.js'

const threadId = 'thread'
const currentTurnId = 'now'
const preparation: DelegatedSessionPreparation = {
  threadId, generation: 2, resumed: false, rebaseReason: 'route_changed', priorHistoryDigest: 'history',
  route: { providerKind: 'pi-rpc', providerId: 'pi', workspace: '/repo', model: 'target',
    credentialIdentity: 'PRIVATE_CREDENTIAL', capabilityFingerprint: 'fp', continuationMode: 'native' }
}
function user(turnId: string, text: string, id = turnId) {
  return makeUserItem({ threadId, turnId, id, text })
}
function resolve(items: TurnItem[], context?: HandoffContext) {
  return resolveTurnHandoff({ enabled: true, preparation, currentTurnId, ownerThreadId: threadId,
    workspacePath: '/repo', items, context })!
}
const long = '很长🚀'.repeat(20_000)
const history = Array.from({ length: 15 }, (_, i) => [user(`t${i}`, `${i}${long}`),
  makeAssistantTextItem({ threadId, turnId: `t${i}`, id: `a${i}`, text: long, status: 'completed' })]).flat()

describe('adaptive delegated handoff', () => {
  it('uses 12 KiB without a reliable window, grows within a ceiling and charges the live prompt and reserves', () => {
    const items = [...history, user(currentTurnId, '继续'.repeat(550))]
    const fallback = resolve(items)
    expect(fallback.brief.stats.bytes).toBeLessThanOrEqual(12 * 1024)
    for (const contextWindowTokens of [0, NaN, Infinity, -1]) {
      expect(resolve(items, { contextWindowTokens }).brief).toEqual(fallback.brief)
    }
    const large = resolve(items, { contextWindowTokens: 128_000 })
    expect(large.brief.stats.bytes).toBeGreaterThan(12 * 1024)
    expect(large.brief.stats.bytes).toBeLessThanOrEqual(48 * 1024)
    const base = { contextWindowTokens: 4096, instructionBlocks: ['policy '.repeat(120)],
      toolTokens: 750, outputTokens: 1200, occupiedTokens: 250 }
    const { brief } = resolve(items, base)
    expect(brief.stats.bytes).toBe(Buffer.byteLength(brief.text))
    expect(new ContextEstimator().estimateText(brief.text) + 1100 + 210 + 750 + 1200 + 250).toBeLessThan(4096)
    for (const more of [{ toolTokens: 1000 }, { outputTokens: 1450 }, { instructionBlocks: ['规则'.repeat(220)] }]) {
      expect(resolve(items, { ...base, ...more }).brief.stats.bytes).toBeLessThan(brief.stats.bytes)
    }
    expect(resolve([...history, user(currentTurnId, 'ab'.repeat(550))], base).brief.stats.bytes).toBeGreaterThan(brief.stats.bytes)
  })

  it('prioritizes original and corrected requirements, annotation, interrupted work and paired results, not private payloads', () => {
    const turn = { turnId: 'work', threadId }
    const call = { ...turn, callId: 'cmd', toolName: 'bash', toolKind: 'command_execution' as const }
    const items: TurnItem[] = [
      user('start', `ORIGINAL ${long} NO PUSH`),
      makeUserItem({ ...turn, id: 'annotation', text: 'PRIVATE_RAW', displayText: '用户标注：保留图例' }),
      user('work', 'Correction: PDF only', 'steer'),
      makeAssistantTextItem({ ...turn, id: 'progress', status: 'completed', text: '已完成分页' }),
      makeInterruptionNoteItem({ ...turn, sourceTurnId: 'work', id: 'interrupted', text: 'PRIVATE_NOTE' }),
      makeToolCallItem({ ...call, id: 'call', status: 'completed', arguments: { command: 'npm test', raw: 'PRIVATE_ARGUMENT' } }),
      makeToolResultItem({ ...call, id: 'result', output: { exit_code: 2, output: 'PRIVATE_OUTPUT' }, meta: { raw: 'PRIVATE_META' } }),
      makeToolResultItem({ ...call, id: 'orphan', callId: 'other', toolName: 'PRIVATE_ORPHAN', output: 'private' }),
      { ...turn, createdAt: '', role: 'assistant', kind: 'assistant_reasoning', id: 'reason', text: 'PRIVATE_REASON', status: 'completed' },
      makeUserItem({ ...turn, id: 'auto', text: 'PRIVATE_SYNTHETIC', messageSource: 'background_shell' }),
      ...history.slice(0, 12), user('last', 'continue'),
      { ...user('foreign', 'PRIVATE_OTHER'), threadId: 'another' }, user(currentTurnId, 'PRIVATE_LIVE'), user('later', 'PRIVATE_QUEUE')
    ]
    const handoff = resolve(items, { contextWindowTokens: 4096 })
    for (const value of ['ORIGINAL', 'NO PUSH', '保留图例', 'Correction: PDF only', '中断', '已完成分页',
      'bash 失败', '退出码 2', 'npm test', 'continue', 'read_thread_history', 'turnRange']) {
      expect(handoff.brief.text).toContain(value)
    }
    expect(JSON.stringify(handoff)).not.toContain('PRIVATE')
    expect(handoff.brief.text.indexOf('ORIGINAL')).toBeLessThan(handoff.brief.text.indexOf('Correction'))
  })

  it('does not resurrect pre-cut messages from the same turn, even with a huge summary and work state', () => {
    const items = [user('cut', 'PRIVATE_FOLDED'), makeCompactionItem({ threadId, turnId: 'cut', id: 'summary',
      summary: long, replacedTokens: 123, pinnedConstraints: [] }), user('cut', '保留这个要求', 'tail'), user(currentTurnId, 'go')]
    for (const totalCap of [19, 64, 128, 256, 512, 900, 1200, 4096, 12_288]) {
      const { brief } = buildTurnHandoff({ items, currentTurnId, preparation, budgets: { totalCap },
        workState: { commands: [{ command: long }], todos: [long], files: [long], goal: long } })!
      expect(Buffer.byteLength(brief.text)).toBeLessThanOrEqual(totalCap)
      expect(Buffer.from(brief.text).toString()).toBe(brief.text)
      expect(brief.text).not.toContain('PRIVATE')
      expect(brief.text).toContain('read_thread_history')
      if (totalCap >= 128) expect(brief.text.endsWith('</kun_handoff>')).toBe(true)
      if (totalCap >= 1024) expect(brief.text).toContain('保留这个要求')
    }
  })

  it('replays the recorded adaptive cap byte-for-byte without storing prompt text in the event', async () => {
    const items = [...history, user(currentTurnId, 'NEW_REQUEST')]
    const { brief, event } = resolve(items, { contextWindowTokens: 4096 })
    const recorded = HandoffInjectedEvent.parse({ ...event, threadId, turnId: currentTurnId, seq: 1, timestamp: new Date().toISOString() })
    expect(JSON.stringify(recorded)).not.toContain('NEW_REQUEST')
    const response = await handoffPreviewResponse({
      sessionStore: { loadItems: async () => items, loadEventsSince: async () => [recorded] } as never,
      threadService: { get: async () => ({ turns: [], workspace: '/repo' }) } as never
    }, threadId, new URL('http://kun.local/handoff-preview?turnId=now'))
    expect(JSON.parse(response.body)).toMatchObject({ brief: brief.text, briefDigest: brief.digest, recordedBriefDigest: brief.digest })
  })
})
