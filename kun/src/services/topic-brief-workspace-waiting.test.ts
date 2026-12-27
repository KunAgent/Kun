import { describe, expect, it } from 'vitest'
import {
  pendingUserWaitingUpsert,
  waitingItemMatchesWorkspace,
  waitingItemWorkspaceId
} from './topic-brief-workspace-waiting.js'

describe('topic brief workspace waiting helpers', () => {
  it('matches unanswered items by workspace id, worker, or label', () => {
    const record = { workspaceId: 'tws_prompt1', label: '主提示词与工具指导', unitId: 'wrk_1' }
    expect(waitingItemMatchesWorkspace({
      id: 'w1', title: 'Review', detail: '合入 tws_prompt1', createdAt: 't'
    }, record)).toBe(true)
    expect(waitingItemMatchesWorkspace({
      id: 'w2', title: '主提示词与工具指导', detail: '', createdAt: 't'
    }, record)).toBe(true)
    expect(waitingItemMatchesWorkspace({
      id: 'w3', title: 'Other', detail: '', workerId: 'wrk_1', createdAt: 't'
    }, record)).toBe(true)
    expect(waitingItemMatchesWorkspace({
      id: 'w4', title: 'Other', detail: '', createdAt: 't', answeredAt: 't'
    }, record)).toBe(false)
  })

  it('builds a stable pending_user waiting upsert', () => {
    expect(pendingUserWaitingUpsert({
      record: { workspaceId: 'tws_1', label: 'fix login', unitId: 'wrk_1' },
      turnId: 'turn_1',
      detail: 'pending'
    })).toMatchObject({
      id: 'ws_tws_1',
      title: 'fix login',
      workspaceId: 'tws_1',
      workerId: 'wrk_1',
      sourceTurnId: 'turn_1'
    })
    expect(waitingItemWorkspaceId({
      id: 'w', title: 'x', detail: 'see tws_zz9', createdAt: 't'
    })).toBe('tws_zz9')
  })
})
