import type { PatternCard } from '../types'

export const featureHierarchy: PatternCard = {
  id: 'feature-hierarchy',
  revision: 1,
  name: '主次展示布局',
  example: '用主次布局展示首页功能卡，优先突出一个主功能，窄栏依阅读顺序堆叠。',
  counterexample: '等权统计或要求等权的入口不能因版式变化被擅自降级或隐藏。',
  matches: {
    object: ['功能卡', '功能展示', '展示网格', '主页模块', 'feature cards', 'feature grid', 'feature showcase', 'showcase grid'],
    intent: ['主次', '突出', '视觉层级', 'prioritize', 'highlight', 'hierarchy', 'primary and secondary'],
    qualifier: ['布局', '网格', '首页', '排版', 'layout', 'grid', 'homepage', 'bento'],
    excludes: ['等权', '不强调主次', 'equal weight', 'equal priority', 'without hierarchy']
  },
  slots: ['明确主展示位', '次展示位', '功能标签和真实入口'],
  variants: ['宽栏以大小和位置区分', '窄栏按语义顺序堆叠'],
  states: ['wide', 'stacked'],
  rules: [
    '依据任务优先级安排主次，不隐藏次要信息，不虚构功能；优先级用标签和顺序表达，不只靠大小或颜色。',
    '窄栏不裁切文本或操作，阅读与键盘顺序一致；项目现有主题优先。'
  ],
  checks: ['priority-readable', 'responsive-order'],
  reference: { source: 'Magic UI', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
