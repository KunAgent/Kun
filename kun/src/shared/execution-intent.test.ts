import { expect, it } from 'vitest'
import { callAllowed } from '../loop/turn-execution-policy.js'
import { executionIntent } from './execution-intent.js'
import { executionConstraints, requestsUltraGraph, ultraRestriction } from './ultra-routing.js'

const task = '按依赖分阶段执行：先重构接口，验收通过后再迁移客户端'
it.each([
  ['', 'execute'], ['，这样可以吗', 'question'], ['，先评估可行性', 'analysis'],
  ['，先评估可行性，暂缓执行', 'awaiting_confirmation'], ['，先给我计划', 'plan_only'],
  ['，取消任务', 'stop'], ['，考虑一下', 'ambiguous']
])('gates staged work by intent: %s', (suffix, intent) => {
  expect(executionIntent(task + suffix)).toBe(intent)
  expect(requestsUltraGraph(task + suffix)).toBe(intent === 'execute')
})

it.each(['不要写代码', '只提建议', '不要动现有代码', '只分析问题', '只读检查'])('keeps review read-only: %s', clause => {
  const policy = executionConstraints(`/swarm 帮我 review 前后端，${clause}`)
  for (const name of ['edit', 'write', 'bash']) expect(callAllowed(policy, { name }, {})).toBe(false)
  expect(callAllowed(policy, { name: 'read' }, {})).toBe(true)
})

it.each([
  ['不要运行测试命令', false, true], ['不要执行测试命令', false, true],
  ['不要执行 shell 命令', true, false], ['不需要我确认，直接执行', true, true]
] as const)('scopes the restriction: %s', (clause, allowTests, allowShell) => {
  const prompt = `/swarm 对比前后端，${clause}`
  expect(executionConstraints(prompt)).toMatchObject({ allowTests, allowShell, requireConfirmation: false })
  expect(ultraRestriction(prompt)).toBeUndefined()
})

it('keeps resume independent of retry', () => {
  const policy = executionConstraints('不要重试任何节点')
  const tool = { name: 'graph_control_run' }
  expect(callAllowed(policy, tool, { action: 'retry_node' })).toBe(false)
  expect(callAllowed(policy, tool, { action: 'resume' })).toBe(true)
})
