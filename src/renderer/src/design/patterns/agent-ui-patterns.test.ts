import { describe, expect, it } from 'vitest'
import { selectPatterns } from './index'

describe('AI Agent UI pattern cards (affectUI-inspired)', () => {
  it('selects agent-execution-tree for multi-agent hierarchy briefs and respects excludes', () => {
    const selected = selectPatterns('设计多智能体执行树，展示父子委派层级与实时运行状态')
    expect(selected?.cards.map((card) => card.id)).toEqual(['agent-execution-tree'])

    const excluded = selectPatterns('设计多智能体执行树，展示父子委派层级，只要平铺日志')
    expect(excluded).toBeUndefined()
  })

  it('selects tool-call-trace for span waterfall briefs and respects excludes', () => {
    const selected = selectPatterns('Design an agent trace waterfall to inspect tool latency, span duration, and payload')
    expect(selected?.cards.map((card) => card.id)).toEqual(['tool-call-trace'])

    const excluded = selectPatterns('Design an agent trace waterfall with summary only')
    expect(excluded).toBeUndefined()
  })

  it('selects approval-handoff-gate for high-risk permission gates and respects excludes', () => {
    const selected = selectPatterns('设计权限审批门禁，高风险命令执行前需要放行确认并明确作用域与超时状态')
    expect(selected?.cards.map((card) => card.id)).toEqual(['approval-handoff-gate'])

    const excluded = selectPatterns('设计权限审批门禁，高风险命令自动放行')
    expect(excluded).toBeUndefined()
  })
})
