import type { PatternCard } from '../types'

export const runEvidence: PatternCard = {
  id: 'run-evidence',
  revision: 1,
  name: '运行证据与过程',
  example: '给检索结果设计证据收起和展开状态，部分结果被截断时保留醒目标记。',
  counterexample: '不可把证据不完整写成检索失败，也不能在没有重试能力时展示重试。',
  matches: {
    object: ['检索', '运行结果', '执行结果', '运行记录', '诊断结果', '工具调用', 'search results', 'retrieval', 'tool run', 'run results', 'execution results'],
    intent: ['展示', '显示', '展开', '收起', '设计', 'show', 'display', 'expand', 'collapse', 'design', 'redesign'],
    qualifier: ['证据', '截断', '过程', '证据链', 'evidence', 'truncation', 'truncated', 'trace'],
    excludes: ['不展示证据', '无需证据', 'hide all evidence', 'without evidence']
  },
  slots: ['结果摘要', '证据清单', '独立过程入口'],
  variants: ['紧凑摘要保留局限提示', '展开后展示可定位的证据'],
  states: ['complete', 'partial', 'failed', 'recovering'],
  rules: [
    '成功、证据部分可用和失败各自表达；结果被截断或仅部分可用时，收起状态也要说明。',
    '失败可查原因；仅在已有能力时展示重试。不伪造证据、来源或运行状态。',
    '窄栏让证据换行；过程入口独立可聚焦，展开和收起通过键盘可达。'
  ],
  checks: ['partial-evidence-visible', 'failure-cause', 'retry-available'],
  assistantNote: '作为辅助，只在主模式已有的证据区使用以下规则；不再增加摘要、过程入口或操作组。',
  reference: { source: 'affectUI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
