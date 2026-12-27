import { expect, it } from 'vitest'
import { toolBlockFromItem } from '../../agent/kun-mapper-tools'
import en from '../../locales/en/common/session-activity.json'
import zh from '../../locales/zh/common/session-activity.json'
import { summarizeToolLiveAction, ultraActionKey } from './message-timeline-tool-action'

it.each([
  ['Explore', '调查代码', 'Investigating code'], ['Alternatives', '对比方案', 'Comparing approaches'],
  ['Review', '独立审查', 'Independent review'], ['Verify', '验证改动', 'Verifying changes'],
  ['Trace', '追踪调用链', 'Tracing calls'], ['Tests', '检查测试覆盖', 'Checking test coverage'],
  ['Source', '核查来源', 'Checking sources'], ['Counterpart', '对照相关实现', 'Comparing implementations'],
  ['Risk', '评估风险', 'Assessing risks']
])('maps host-authored %s only, without leaking prompt content', (role, chinese, english) => {
  const item = { id: 'item', kind: 'tool_call' as const, status: 'running' as const, turnId: 'turn', threadId: 'thread',
    createdAt: new Date().toISOString(), role: 'tool' as const, toolKind: 'tool_call' as const,
    toolName: role === 'Verify' ? 'verify_changes' : 'delegate_task', callId: `call_kun_ultra_${role.toLowerCase()}_1`,
    arguments: { label: `Ultra · ${role}`, prompt: 'private' } }
  const block = toolBlockFromItem(item)
  expect(summarizeToolLiveAction(block, k => String(zh[k as keyof typeof zh]))).toBe(`${chinese} · Ultra`)
  expect(summarizeToolLiveAction(block, k => String(en[k as keyof typeof en]))).toBe(`${english} · Ultra`)
  expect(ultraActionKey(toolBlockFromItem({ ...item, toolName: 'read' }))).toBeUndefined()
  expect(ultraActionKey(toolBlockFromItem({ ...item, callId: 'ordinary' }))).toBeUndefined()
  expect(ultraActionKey({ ...block, meta: { ...block.meta, ultraStage: 'Ultra · Other' } })).toBeUndefined()
  expect(ultraActionKey({ ...block, meta: { ...block.meta, bridgedHarnessId: 'codex' } })).toBeUndefined()
  expect(summarizeToolLiveAction({ ...block, status: 'success' }, k => k)).not.toContain('Ultra')
})
