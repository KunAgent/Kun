import type { PatternCard } from '../types'

export const sourceQuota: PatternCard = {
  id: 'source-quota',
  revision: 1,
  name: '来源选择与额度',
  example: '重设计模型来源选择器，刷新失败时可查看业务允许展示的旧值和刷新时间。',
  counterexample: '只读额度统计图不提供来源切换；刷新超时不能显示成 0%。',
  matches: {
    object: ['模型来源', '模型选择器', '模型供应商', '供应商', '提供方', 'model source', 'model picker', 'model selector', 'provider'],
    intent: ['选择', '切换', '选项', 'select', 'switch', 'picker', 'dropdown', 'selector'],
    qualifier: ['额度', '配额', '余额', '余量', 'quota', 'balance', 'allowance', 'credit limit'],
    excludes: ['只读统计图', '只读额度报表', '只读额度统计', '无需切换', '不支持切换', 'read-only report', 'read-only chart', 'without switching']
  },
  slots: ['来源与身份', '数值与原单位', '可信度与时间', '详情与独立恢复操作'],
  variants: ['宽栏紧凑单行', '窄栏两行，数值和操作均保留'],
  states: ['initial', 'refreshing', 'fresh', 'stale', 'unknown', 'exhausted', 'disconnected'],
  rules: [
    '区分首查、刷新中、实时、旧值、未知、耗尽及断开；查询失败不是耗尽，不显示伪造的零，金额保留币种。',
    '只有业务允许且未过期才展示带时间的旧值；无明确有效期时标注未确认，不虚构阈值。切换身份或凭据失效立即清除旧值。',
    '逐行重试与选择是独立控件；重试不切换、不关菜单、不清空输入草稿，Esc 焦点回到触发项。'
  ],
  checks: ['value-integrity', 'retry-isolation', 'focus-return'],
  reference: { source: 'shadcn/ui', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
