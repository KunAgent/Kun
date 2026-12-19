import type { PatternCard } from '../types'

export const targetProgressChart: PatternCard = {
  id: 'target-progress-chart',
  revision: 1,
  name: '目标达成与预算进度卡',
  example: '设计季度销售目标与预算健康进度卡，展示当前值、目标值、差额和阈值刻度，区分正常、预警与超支状态。',
  counterexample: '未设置目标或数据加载失败时不能显示 0% 达成；超支状态不能仅用颜色变化而缺少文字说明。',
  matches: {
    object: [
      '目标进度', '销售目标', '预算健康', '预算进度', '储蓄进度', '目标达成', '目标卡', '进度图',
      'sales target', 'budget health', 'saving progress', 'target chart', 'goal progress', 'progress chart', 'target progress'
    ],
    intent: [
      '追踪', '达成', '监控', '评估', '对比目标', '进度展示', '设计', '重设计',
      'track', 'measure', 'monitor', 'attainment', 'pacing', 'design', 'redesign'
    ],
    qualifier: [
      '目标值', '阈值', '超支', '预警', '剩余', '差额', '达标率', '里程碑', '预算上限',
      'threshold', 'over-budget', 'overrun', 'remaining', 'milestone', 'pacing', 'attainment', 'variance', 'cap'
    ],
    excludes: [
      '无目标值', '不要进度条', '不设目标',
      'no target', 'without progress bar', 'without goal'
    ]
  },
  slots: ['业务目标与周期说明', '当前值、目标值与剩余差额', '带阈值刻度的语义进度或内联 SVG 图形', '状态徽标与恢复说明'],
  variants: ['宽栏并排展示目标数值与分段刻度条', '窄栏上下堆叠指标、差额与刻度，标签不重叠'],
  states: ['on-track', 'warning', 'achieved', 'exceeded', 'target-unset', 'error'],
  rules: [
    '同时呈现当前值、目标值、达成率与剩余或超出差额，保留原始币种或单位并使用等宽数字；区分正常、预警、已达标、超支、未设目标和加载失败，失败不伪造 0%。',
    '使用语义进度元素或具名内联 SVG 表达进度与阈值基准线，超支与预警必须用文字徽标加视觉标记共同表达，不只靠颜色。',
    '窄栏自动换行且不截断数值与阈值标签；尊重减少动态并直接展示静态刻度，不引入外部图表或动画库。'
  ],
  checks: ['target-progress-semantics', 'status-text', 'reduced-motion-fallback', 'target-threshold-states'],
  reference: { source: 'mebius.design Charts', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
