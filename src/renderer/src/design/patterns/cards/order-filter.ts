import type { PatternCard } from '../types'

export const orderFilter: PatternCard = {
  id: 'order-filter',
  revision: 1,
  name: '订单筛选与结果恢复',
  example: '为电商订单列表设计状态和日期筛选，筛无结果可以清除条件但不丢其他输入。',
  counterexample: '静态订单详情和只读销量报表不应获得筛选工具。',
  matches: {
    object: ['订单列表', '订单管理', '订单中心', 'orders list', 'order list', 'orders table', 'order table', 'order history', 'orders dashboard'],
    intent: ['筛选', '过滤', 'filter', 'filters', 'filtering'],
    qualifier: ['状态', '日期', '时间', '条件', '无结果', 'status', 'date', 'range', 'empty', 'no results', 'reset'],
    excludes: ['只读报表', '不要筛选', '不加筛选', 'no filters', 'without filters', 'read-only report']
  },
  slots: ['条件及当前选中值', '结果计数', '独立清除和恢复操作'],
  variants: ['宽栏内联条件', '窄栏折叠条件，保留已应用摘要'],
  states: ['unfiltered', 'loading', 'filtered', 'no-results', 'filter-error'],
  rules: [
    '区分无历史订单、筛选无结果和加载失败；无结果时允许移除条件，失败时保留条件并明确错误。',
    '显示实际应用的条件；若需确认，草稿和已应用分开；清除只影响筛选，不清空订单或无关输入。',
    '窄栏可折叠条件，保留已应用摘要；键盘可编辑条件、提交及清除，焦点返回触发控件。'
  ],
  checks: ['empty-cause', 'applied-filter-summary', 'filter-recovery'],
  reference: { source: 'Kun Design 原创订单筛选场景', usage: 'original', license: '无外部素材依赖' },
  maintainer: 'Kun Design'
}
