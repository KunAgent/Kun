import type { PatternCard } from '../types'

export const breakdownCompositionChart: PatternCard = {
  id: 'breakdown-composition-chart',
  revision: 1,
  name: '构成拆解与堆叠图表卡',
  example: '设计支出构成拆解图表卡，顶部列出分类色块与金额汇总，分段条或堆叠柱支持聚焦单个分类并联动明细。',
  counterexample: '只有单一总量且无分类维度时不强行分段；不能仅靠色块而不标分类名称与占比。',
  matches: {
    object: [
      '构成图', '占比图', '分布图', '堆叠柱状图', '堆叠柱图', '堆叠条图', '分段进度条', '分类拆解', '支出拆解', '资产配置', '收入构成',
      'breakdown chart', 'category breakdown', 'stacked bar chart', 'stacked bar', 'stacked progress', 'composition chart', 'allocation chart', 'donut chart'
    ],
    intent: [
      '拆解', '分类', '分布', '构成', '聚焦', '筛选分类', '下钻', '汇总',
      'breakdown', 'split', 'composition', 'allocate', 'allocation', 'focus', 'segment', 'segments'
    ],
    qualifier: [
      '占比', '份额', '多系列', '图例', '明细', '分类金额', '堆叠', '分段', '总计',
      'share', 'percentage', 'legend', 'categories', 'stacked', 'segments', 'swatch', 'total'
    ],
    excludes: [
      '不分分类', '不要拆解', '不要堆叠', '仅看总量',
      'total only', 'no breakdown', 'without categories', 'single metric only'
    ]
  },
  slots: ['总览指标与周期', '带文字和数值的分类图例摘要', '分段条或堆叠内联 SVG 绘图区', '单项聚焦与明细分栏'],
  variants: ['宽栏横向展示分类摘要与堆叠绘图区', '窄栏折行展示图例与明细分栏，保持数值对齐'],
  states: ['overview', 'category-focused', 'loading', 'empty', 'error'],
  rules: [
    '用等宽数字展示总计、各分类金额与百分比份额，且分项汇总与总量一致；分类图例必须同时给出名称、色块与数值，不能只靠颜色区分。',
    '悬停、点击或键盘聚焦某一分类时高亮该项并弱化其余分段，同步展示对应明细；再次触发可恢复总览，不丢失其他上下文。',
    '采用自包含内联 SVG 或语义分段结构随画框缩放，窄栏不裁切长分类名或金额；空数据与查询失败分别给出业务说明，尊重减少动态，不引入外部运行时。'
  ],
  checks: ['chart-accessible-context', 'chart-text-legend', 'selected-semantics', 'chart-keyboard-focus', 'reduced-motion-fallback', 'breakdown-sum-integrity'],
  reference: { source: 'mebius.design Charts', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
