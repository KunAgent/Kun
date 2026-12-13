import type { PatternCard } from '../types'

export const localHero: PatternCard = {
  id: 'local-hero',
  revision: 1,
  name: '局部主视觉',
  example: '为发布落地页只设计首屏主视觉，保留标题和行动入口，并提供静态替代。',
  counterexample: '不在无装饰需求的数据页加入主视觉，不以全页面动画替代可读内容。',
  matches: {
    object: ['落地页', '发布页', '首屏', '页头', 'landing page', 'launch page', 'hero section', 'page header'],
    intent: ['主视觉', '视觉焦点', 'hero visual', 'visual focal point', 'hero treatment'],
    qualifier: ['局部', '首屏', '静态替代', '装饰', 'local', 'hero section', 'above the fold', 'static fallback', 'decorative'],
    excludes: ['不要装饰', '不用主视觉', '全页面动效', 'no decoration', 'without a hero', 'full-page animation']
  },
  slots: ['可读标题', '已存在的行动入口', '局部装饰及静态替代'],
  variants: ['宽栏装饰与内容错开', '窄栏保留标题和操作，装饰可降级'],
  states: ['static', 'motion-enabled'],
  rules: [
    '装饰只限指定区域，不遮挡标题、行动入口和键盘焦点；不能抢占指针事件或朗读顺序。',
    '保留清晰层级和文字对比度，无动效或资源失败时仍有可用静态稿；尊重减少动态，不引入外部运行时。'
  ],
  checks: ['local-visual-scope', 'hero-static-fallback', 'content-unobstructed'],
  reference: { source: 'React Bits', usage: 'pattern-only', license: '仅归因；不复制外站素材或源码' },
  maintainer: 'Kun Design'
}
