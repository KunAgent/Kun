import type { PatternCard } from '../types'

export const directionComparison: PatternCard = {
  id: 'direction-comparison',
  revision: 1,
  name: '同题设计方向比较',
  example: '比较同一首页的两个设计方向，按同一标准解释差异和取舍。',
  counterexample: '不能给只要求一个方案的任务擅加另一张稿，也不把不同题目当作可直接比较。',
  matches: {
    object: ['设计方向', '设计方案', '同题方案', '设计变体', 'design directions', 'design concepts', 'design variants', 'competing designs'],
    intent: ['比较', '对比', '并排', 'compare', 'comparison', 'side by side'],
    qualifier: ['同一', '同题', '标准', '差异', '取舍', 'same brief', 'same task', 'criteria', 'trade-off', 'tradeoff'],
    excludes: ['只要一个方案', '不用比较', '不做对比', 'one direction only', 'single concept only', 'without comparison']
  },
  slots: ['共同题目与约束', '一致比较维度', '有证据的差异与取舍'],
  variants: ['宽栏并排对照', '窄栏保持同一维度顺序并避免横向溢出'],
  states: ['comparable', 'comparison-incomplete'],
  rules: [
    '使用相同题目、内容基线和比较维度，说明取舍而不是捏造分数；未经验证的维度明确标记。',
    '只比较用户要求的方向数；键盘阅读顺序按统一维度，不强制横向滚动或增加画板。'
  ],
  checks: ['comparison-parity', 'tradeoffs-visible'],
  reference: { source: '21st Dev', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
