import { describe, expect, it } from 'vitest'
import type { ChatBlock, NormalizedThread } from '../../agent/types'
import { visibleExploreProgress } from './explore-peek-summary'
import { delegatedSession, sessionProgress } from './subagent-session-progress'

const child: NormalizedThread = {
  id: 'child', title: 'Inspect', updatedAt: '', model: 'model', mode: 'code',
  relation: 'side', parentThreadId: 'parent', agentId: 'reviewer', latestTurnId: 'turn',
  latestTurnStatus: 'completed'
}
const answer: ChatBlock = {
  kind: 'assistant', id: 'a', turnId: 'turn', text: '<THINK>private</THINK>ready'
}
const tool: ChatBlock = {
  kind: 'tool', id: 't', status: 'error', summary: 'read file', detail: 'private output',
  createdAt: '2026-08-07T00:00:01.000Z'
}

describe('visible progress', () => {
  it('does not expose or count reasoning, unfinished thought tags or tool output', () => {
    const peek = visibleExploreProgress([
      { kind: 'reasoning', id: 'r', text: 'private' }, tool, answer,
      { kind: 'assistant', id: 'b', text: '<think>private' }
    ])
    expect(peek.total).toBe(2)
    expect(peek.steps).toMatchObject([
      { label: 'read file', status: 'error', createdAt: tool.createdAt }, { label: 'ready' }
    ])
    expect(peek.steps[1].createdAt).toBeUndefined()
    expect(JSON.stringify(peek)).not.toContain('private')
  })

  it('keeps the full count while windowing the latest 12 visible events in order', () => {
    const peek = visibleExploreProgress(Array.from({ length: 13 }, (_, i) => ({ ...tool, id: String(i) })))
    expect(peek.total).toBe(13)
    expect(peek.steps).toHaveLength(12)
    expect(peek.steps[0].id).toBe('1')
    expect(peek.steps.at(-1)?.id).toBe('12')
  })

  it('does not invent a result for an empty session', () => {
    expect(sessionProgress([], child, false)).toEqual({
      tools: 0, failed: 0, pending: false, latest: '', conclusion: false
    })
  })

  it('labels only the final reply of the completed turn as a conclusion', () => {
    expect(sessionProgress([tool, answer], child, false)).toMatchObject({
      tools: 1, failed: 1, latest: 'ready', conclusion: true
    })
    expect(sessionProgress([answer], child, true).conclusion).toBe(false)
    expect(sessionProgress([answer], { ...child, latestTurnId: 'next' }, false).conclusion).toBe(false)
    expect(sessionProgress([answer, tool], child, false).conclusion).toBe(false)
  })

  it('keeps pending approval distinct from completion', () => {
    const approval: ChatBlock = {
      kind: 'approval', id: 'p', approvalId: 'permission', summary: 'allow?', status: 'pending'
    }
    expect(sessionProgress([answer, approval], child, false)).toMatchObject({ pending: true, conclusion: false })
  })
})

describe('delegated session selection', () => {
  it('only selects ordinary delegated children', () => {
    expect(delegatedSession(child, 'subagent', false)).toBe(child)
    expect(delegatedSession(undefined, 'subagent', false)).toBeUndefined()
    expect(delegatedSession({ ...child, relation: 'primary' }, 'subagent', false)).toBeUndefined()
    expect(delegatedSession(child, 'external', false)).toBeUndefined()
    expect(delegatedSession(child, 'explore', false)).toBeUndefined()
    expect(delegatedSession(child, 'subagent', true)).toBeUndefined()
    expect(delegatedSession({ ...child, agentId: 'fast_context' }, 'subagent', false)).toBeUndefined()
    expect(delegatedSession({ ...child, executionUnit: {
      kind: 'worker', teamId: 'team', managerThreadId: 'parent', label: 'worker',
      lifecycle: 'persistent', control: 'manager'
    } }, 'subagent', false)).toBeUndefined()
  })
})
