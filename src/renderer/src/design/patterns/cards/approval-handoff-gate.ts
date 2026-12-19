import type { PatternCard } from '../types'

export const approvalHandoffGate: PatternCard = {
  id: 'approval-handoff-gate',
  revision: 1,
  name: '权限审批与人工接管门禁',
  example: '设计 Agent 高风险工具调用的权限审批卡，明确展示命令作用域、拒绝/接管路径与倒计时状态。',
  counterexample: '不可隐藏即将执行的副作用，也不能在超时或拒绝后继续显示可执行态。',
  matches: {
    object: ['权限审批', '人工接管', '放行确认', '审批门禁', 'approval gate', 'human handoff', 'permission gate', 'agent approval'],
    intent: ['审批', '放行', '拒绝', '接管', '拦截', 'approve', 'deny', 'handoff', 'takeover', 'gate'],
    qualifier: ['高风险', '权限', '作用域', '副作用', '超时', 'risk', 'scope', 'sandbox', 'timeout', 'escalation'],
    excludes: ['自动放行', '无需人工', 'auto-approve only', 'no human intervention']
  },
  slots: ['风险等级与意图摘要', '作用域与副作用清单', '主次决策按钮组', '倒计时与接管状态条'],
  variants: ['内联会话审批卡', '工作台侧栏待办审批队列'],
  states: ['pending-approval', 'approved', 'denied', 'timed-out', 'taken-over'],
  rules: [
    '把目标路径、命令或外部影响放在决策按钮之前，区分只读、写入与破坏性风险等级。',
    '高风险审批不默认聚焦“允许”按钮；审批、拒绝、超时或人工接管切换时给出清晰状态过渡与不可逆提示。',
    '所有操作按钮满足键盘可达与 ≥40px 点击热区，动效遵守 prefers-reduced-motion。'
  ],
  checks: ['risk-scope-explicit', 'safe-default-focus', 'terminal-state-locked'],
  reference: { source: 'affectUI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
