import type { PatternCard } from '../types'

export const reviewDecision: PatternCard = {
  id: 'review-decision',
  revision: 1,
  name: '验收与决定',
  example: '重新设计交付验收卡，执行成功后仍需独立作出通过或要求补充的决定。',
  counterexample: '不能把答复已送达当作验收通过，执行失败时不能通过。',
  matches: {
    object: ['验收', '评审', '审核', 'acceptance', 'handoff review', 'delivery review', 'review card', 'review panel', 'review decision'],
    intent: ['通过', '退回', '补充', '决定', 'approve', 'reject', 'request changes', 'request more', 'decision'],
    qualifier: ['执行', '验证', '交付', '证据', '草稿', 'execution', 'verification', 'evidence', 'draft', 'delivery'],
    excludes: ['仅展示结论', '无决策权限', '不需要审批', 'display-only', 'without approval', 'without a decision']
  },
  slots: ['执行结论', '验证边界', '已验证证据', '独立验收决定'],
  variants: ['宽栏区分结论和决定', '窄栏按阅读顺序堆叠，决定前可访问证据'],
  states: ['execution-failed', 'awaiting-review', 'accepted', 'changes-requested'],
  rules: [
    '分开呈现执行状态与验收决定；答复送达不等于完成，执行成功不自动通过，执行失败不可通过。',
    '展示验证范围与未验证边界；要求补充时保留草稿，不冒充已验证或新增决策权限。',
    '决定操作用明确名称，键盘顺序先看结论和证据，再操作；阻止通过时给出可读原因。'
  ],
  checks: ['decision-separation', 'failure-blocks-approval', 'draft-preservation'],
  assistantIds: ['run-evidence'],
  reference: { source: 'affectUI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
