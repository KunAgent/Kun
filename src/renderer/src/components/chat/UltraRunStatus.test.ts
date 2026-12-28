import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, expect, it } from 'vitest'
import { mergeChatBlocks, toolBlockFromItem } from '../../agent/kun-mapper-tools'
import type { CoreUltraRunJson } from '../../agent/kun-contract-runtime'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import en from '../../locales/en/common/session-activity.json'
import zh from '../../locales/zh/common/session-activity.json'
import { UltraRunStatus } from './UltraRunStatus'
import { ultraTurnProgress } from './ultra-progress'

const i18n = createInstance()
beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { common: en }, zh: { common: zh } }, defaultNS: 'common' })
})

function render(ultra: CoreUltraRunJson, blocks: ChatBlock[] = [], showDetails = false) {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(UltraRunStatus, { ultra, blocks, showDetails })))
}

it('leaves Graph progress to the tree and tray but preserves Ultra details on demand', () => {
  const graph = { phase: 'graph' as const, reason: 'graph', planned: 0 }
  expect(render(graph)).toBe('')
  expect(render(graph, [], true)).toContain(en.ultraPhaseGraph)
})

it('keeps scheduler events in the expanded work details and localizes the batch ledger', () => {
  const ultra: CoreUltraRunJson = { version: 2, phase: 'synthesize', reason: 'collecting', planned: 3, batches: 2,
    events: ['turn_started', 'context_ready', 'user_steered', 'scope_expanded', 'investigation_completed'] }
  expect(render(ultra)).not.toContain('data-ultra-events')
  const details = render(ultra, [], true)
  expect(details).toContain([en.ultraEventStarted, en.ultraEventContext, en.ultraEventSteered, en.ultraEventExpanded, en.ultraEventReport].join(' → '))
  expect(details).toContain('Investigation batches: 2')
})

function child(id: string, status: string, start?: number, duration?: number): ToolBlock {
  return {
    id, kind: 'tool', summary: 'private', createdAt: new Date(0).toISOString(),
    status: status === 'completed' ? 'success' : status === 'failed' || status === 'aborted' ? 'error' : 'running',
    meta: { toolName: 'delegate_task', ultraStage: 'Ultra · Trace', callId: `call_kun_ultra_trace_${id}`,
      child: { childId: id, childStatus: status, durationMs: 99999,
        attemptStartedAt: start === undefined ? undefined : new Date(start).toISOString(), attemptDurationMs: duration } }
  }
}

it('shows direct execution without child calls, and separates limits from the phase', async () => {
  const direct = { phase: 'direct' as const, reason: 'direct', planned: 0 }
  expect(render(direct)).toContain('role="status"')
  expect(render(direct)).toContain('Kun Ultra')
  expect(render(direct)).toContain(en.ultraPhaseDirect)
  expect(render(direct)).not.toContain('planned')
  expect(render({ ...direct, reason: 'private' })).not.toContain('private')
  await i18n.changeLanguage('zh')
  try {
    for (const [reason, label] of Object.entries({ restricted: zh.ultraRestricted, opt_out: zh.ultraOptOut,
      sensitive: zh.ultraSensitive, unavailable: zh.ultraUnavailable, manager: zh.ultraManager, budget: zh.ultraBudget })) {
      expect(render({ ...direct, reason })).toContain(`${zh.ultraLimited} · ${label}`)
    }
  } finally {
    await i18n.changeLanguage('en')
  }
})

it('counts live children, not planned work, repeated IDs, ordinary delegates, verification tools or running wrappers', () => {
  const ultra = { phase: 'investigate' as const, reason: 'investigating', planned: 7 }
  const running = child('one', 'running')
  const blocks = [running, running, child('two', 'queued'), child('three', 'completed'), child('four', 'failed'),
    child('five', 'aborted'), { ...running, meta: { ...running.meta, child: undefined } },
    { ...child('ordinary', 'running'), meta: { ...child('ordinary', 'running').meta, callId: 'ordinary' } },
    { ...child('verify', 'running'), meta: { ...child('verify', 'running').meta, toolName: 'verify_changes',
      callId: 'call_kun_ultra_verify_x', ultraStage: 'Verify' } }]
  const single = render(ultra, blocks)
  for (const text of ['Investigations planned: 7', '1 running', '1 queued', '1 done', '1 failed', '1 aborted']) {
    expect(single).toContain(text)
  }
  expect(single).not.toMatch(/parallel|concurrency|private/)
  expect(render(ultra, [...blocks, child('six', 'running')])).toContain('2 running in parallel')
})

it('uses peak overlap, not pair count, lifetime duration, zero-length or adjacent attempts', () => {
  const blocks = [child('a', 'completed', 0, 10), child('b', 'failed', 10, 10), child('c', 'aborted', 20, 10),
    child('d', 'completed', 5), child('e', 'completed', 1, 0), child('f', 'completed', undefined, 100),
    child('g', 'queued', 1, 100)]
  expect(ultraTurnProgress(blocks).peak).toBe(1)
  expect(ultraTurnProgress([...blocks, child('h', 'running', 6)]).peak).toBe(2)
  expect(ultraTurnProgress([...blocks, child('i', 'completed', 5, 20), child('j', 'completed', 7, 7)]).peak).toBe(3)
})

it('does not use an earlier attempt’s duration after resume or regress on a stale queued copy', () => {
  const resumed = child('a', 'completed', 20)
  resumed.meta = { ...resumed.meta, child: { childId: 'a', childStatus: 'completed', resumeCount: 1,
    attemptStartedAt: new Date(20).toISOString() } }
  resumed.detail = JSON.stringify({ childId: 'a', status: 'completed', attemptStartedAt: new Date(0).toISOString(),
    attemptDurationMs: 100 })
  expect(ultraTurnProgress([resumed, child('b', 'running', 40), child('b', 'queued')])).toMatchObject({
    done: 1, queued: 0, running: 1, peak: 1
  })
})

it('hydrates timing from merged host calls and results, even across non-adjacent groups', () => {
  const blocks = ['Source', 'Tests'].flatMap((role, i) => {
    const base = { id: role, role: 'tool' as const, turnId: 't', threadId: 'thread', status: 'completed',
      toolName: 'delegate_task', callId: `call_kun_ultra_${role.toLowerCase()}_t`, createdAt: new Date(0).toISOString() }
    return [toolBlockFromItem({ ...base, kind: 'tool_call', arguments: { label: `Ultra · ${role}` } }),
      toolBlockFromItem({ ...base, id: `result_${role}`, kind: 'tool_result', output: {
        childId: role, status: 'completed', attemptStartedAt: new Date(i * 50).toISOString(), attemptDurationMs: 100
      } }), { kind: 'assistant' as const, id: `note_${role}`, text: 'note' }]
  })
  const html = render({ phase: 'synthesize', reason: 'collecting', planned: 2 }, mergeChatBlocks(blocks))
  expect(html).toContain('Peak concurrency: 2')
  expect(html).toContain('2 done')
  expect(html).not.toContain('running')
})
