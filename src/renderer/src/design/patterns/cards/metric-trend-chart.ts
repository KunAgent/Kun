import type { PatternCard } from '../types'

export const metricTrendChart: PatternCard = {
  id: 'metric-trend-chart',
  revision: 1,
  name: '趋势与区间对比图表卡',
  example: '设计现金流趋势面积图卡，支持切换周/月/年与区间刷选，悬停或聚焦数据点时显示与上期的差值。',
  counterexample: '纯数字 KPI 卡片不应强加装饰折线；数据查询失败时不能伪造归零曲线。',
  matches: {
    object: [
      '趋势图', '面积图', '折线图', '柱状图', '现金流图', '收入趋势', '数据趋势',
      'trend chart', 'area chart', 'line chart', 'bar chart', 'cash flow chart'
    ],
    intent: [
      '对比', '刷选', '切换周期', '交互', '探针', '分析', '查看趋势', '时间窗',
      'compare', 'comparison', 'brush', 'timeframe', 'period switch', 'inspect', 'tooltip', 'trend'
    ],
    qualifier: [
      '差值', '同比', '环比', '区间', '基准线', '上期', '涨跌', '时间范围', '周期', '悬停',
      'delta', 'range', 'baseline', 'period', 'previous period', 'hover', 'crosshair', 'variance'
    ],
    excludes: [
      '纯数字卡片', '不要图表', '不要趋势图', '不加交互', '无交互',
      'kpi only', 'no chart', 'without chart', 'non-interactive chart'
    ]
  },
  slots: ['业务标题与周期切换', '主指标与涨跌基准', '带网格与参考线的内联 SVG 绘图区', '对比探针或区间刷选控件'],
  variants: ['宽栏展示完整坐标轴、区间刷选与浮层对比探针', '窄栏精简刻度，探针改为卡内摘要不裁切'],
  states: ['default', 'inspecting', 'range-selected', 'loading', 'empty', 'error'],
  rules: [
    '顶部提供具名业务标题、等宽大号主指标与对比周期或涨跌徽章，禁止使用 Chart/Data/Series 1 等泛化标签；加载失败或无数据时明确说明，不伪造归零曲线。',
    '采用自包含内联 SVG 随画框自适应；非焦点柱或背景序列降噪为中性浅灰，仅高亮悬停或刷选区间；多系列对比同时用线型或文字标注，不只靠颜色。',
    '周期切换、区间刷选与数据点探针支持键盘访问和可读选中态，悬停或聚焦时同步参考线并展示差值；尊重减少动态并关闭入场动画，不引入外部图表或动画运行时。'
  ],
  checks: ['chart-accessible-context', 'selected-semantics', 'chart-keyboard-focus', 'reduced-motion-fallback', 'tooltip-delta-accuracy'],
  reference: { source: 'mebius.design Charts', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
